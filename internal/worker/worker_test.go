package worker

import (
	"context"
	"crypto/rand"
	"runtime"
	"sync"
	"testing"
	"time"

	"github.com/miinhho/go-mapper/internal/ipc"
)

func TestDispatcherCanResumeOnAnotherThread(t *testing.T) {
	// Keep the opening thread occupied so the wait must run on another.
	// The channel transfers exclusive ownership back before close.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	server, err := ipc.Open("gomapper-" + rand.Text())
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
	server, err := ipc.Open("gomapper-" + rand.Text())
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
