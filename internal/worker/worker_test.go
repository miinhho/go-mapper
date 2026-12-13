package worker

import (
	"context"
	"crypto/rand"
	"runtime"
	"sync"
	"testing"

	"github.com/miinhho/go-mapper/internal/ipc"
)

func TestShutdownWhileCompletionsWakeDispatcher(t *testing.T) {
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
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
