package worker

import (
	"context"
	"crypto/rand"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/miinhho/go-mapper/internal/binding"
	"github.com/miinhho/go-mapper/internal/contract"
	"github.com/miinhho/go-mapper/internal/ipc"
	"github.com/miinhho/go-mapper/internal/protobuf"
)

const maxRunning = 32

func TestServiceLimit(t *testing.T) {
	for prefix, want := range map[string]int{"00": 0, "01": 1, "10": 16, "80": 128, "81": 0, "ff": 0, "zz": 0} {
		n, err := serviceLimit("gomapper-" + prefix + strings.Repeat("a", 46))
		if n != want || (err != nil) != (want == 0) {
			t.Errorf("limit %q: %d, %v", prefix, n, err)
		}
	}
}

func TestAbandonMixedCallsBeforeCompletion(t *testing.T) {
	void := contract.Value{Kind: "void"}
	plain := contract.Signature{Name: "Plain", Result: void}
	aware := contract.Signature{Name: "Aware", Context: true, Result: void}
	schema, err := protobuf.Schema([]contract.Signature{plain, aware})
	if err != nil {
		t.Fatal(err)
	}

	resume := make(chan struct{})
	canceled := make(chan struct{})
	d, err := compile(Package{Schema: schema, Functions: []binding.Function{
		{Signature: plain, Target: func() { <-resume }},
		{Signature: aware, Target: func(ctx context.Context) {
			<-ctx.Done()
			close(canceled)
		}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	c := calls{
		dispatcher: d,
		active:     make(map[*ipc.Request]context.CancelFunc),
		done:       make(chan completion, maxRunning),
	}
	// Empty requests have no native loan. Release them while both calls
	// are outstanding, just as the dispatcher does after a disconnect.
	for i, wantCancel := range []bool{false, true} {
		req := &ipc.Request{Method: uint32(i)}
		if err := c.start(t.Context(), req); err != nil {
			t.Fatal(err)
		}
		cancel, tracked := c.active[req]
		if !tracked || (cancel != nil) != wantCancel {
			t.Errorf("method %d: tracked=%v, cancellable=%v", i, tracked, cancel != nil)
		}
		c.release(req)
	}
	close(resume)
	select {
	case <-canceled:
	case <-time.After(5 * time.Second):
		t.Fatal("abandonment did not cancel the user context")
	}

	// Stage both late results before a single dispatcher turn.
	first, second := <-c.done, <-c.done
	c.done <- first
	c.done <- second
	if err := c.finishReady(); err != nil {
		t.Fatal(err)
	}
	if c.running != 0 || len(c.done) != 0 || len(c.active) != 0 {
		t.Fatalf("running=%d ready=%d active=%d", c.running, len(c.done), len(c.active))
	}
}

func TestDispatcherCanResumeOnAnotherThread(t *testing.T) {
	// Keep the opening thread occupied so the wait must run on another.
	// The channel transfers exclusive ownership back before close.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	server, err := ipc.Open("gomapper-"+rand.Text(), 2)
	if err != nil {
		t.Fatal(err)
	}
	defer server.Close()
	server.Wake()
	done := make(chan error)
	go func() {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		if err := server.Wait(10 * time.Millisecond); err != nil {
			done <- err
			return
		}
		_, err := server.Receive()
		done <- err
	}()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestShutdownWhileCompletionsWakeDispatcher(t *testing.T) {
	server, err := ipc.Open("gomapper-"+rand.Text(), 2)
	if err != nil {
		t.Fatal(err)
	}

	// Calls can finish on arbitrary threads while the dispatcher owns the
	// server, races to close it, or has already returned.
	ctx, cancel := context.WithCancel(t.Context())
	var producers sync.WaitGroup
	for range maxRunning {
		producers.Go(func() {
			server.Wake()
			<-ctx.Done()
			server.Wake()
		})
	}
	producers.Go(cancel)
	err = (&dispatcher{}).run(ctx, server)
	server.Close()
	producers.Wait()
	server.Wake()
	if err != nil {
		t.Fatal(err)
	}
}
