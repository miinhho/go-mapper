package ipc

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"

	"github.com/miinhho/go-mapper/internal/runtime/protocol"
)

func TestReverseWindowCancellationAndShutdown(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		// Keep the dispatcher suspended so the first request remains queued.
		b := &Bus{pending: make(map[uint64]chan delivery), server: &Server{}, slots: make(chan struct{}, 1)}
		start := func(ctx context.Context) <-chan error {
			result := make(chan error, 1)
			go func() {
				_, err := b.Exchange(ctx, protocol.Operation{Kind: protocol.Next, Target: 42, Iteration: 3})
				result <- err
			}()
			synctest.Wait()
			return result
		}
		ctx, cancel := context.WithCancel(t.Context())
		first := start(ctx)
		if b.queue.Len() != 1 || len(b.pending) != 1 {
			t.Fatal("first operation not queued")
		}
		if err := <-start(t.Context()); err == nil {
			t.Fatal("accepted work beyond the reverse limit")
		}
		notice := make(chan error, 1)
		go func() {
			_, err := b.Exchange(t.Context(), protocol.Operation{Kind: protocol.InvalidListenerResult, Target: protocol.ListenerBit + 42})
			notice <- err
		}()
		synctest.Wait()
		if b.queue.Len() != 2 || len(b.pending) != 2 {
			t.Fatal("terminal notice blocked by a full callback window")
		}
		b.pending[2] <- delivery{}
		delete(b.pending, 2)
		b.queue.Remove(b.queue.Back())
		if err := <-notice; err != nil {
			t.Fatal(err)
		}
		cancel()
		if err := <-first; !errors.Is(err, context.Canceled) || b.queue.Len() != 0 || len(b.pending) != 0 {
			t.Fatalf("cancel did not release operation: %v", err)
		}
		second := start(t.Context())
		if b.queue.Len() != 1 || b.next.Load() != 3 {
			t.Fatal("capacity not returned or operation ID reused")
		}
		b.mu.Lock()
		b.fail(ErrDisconnected)
		b.mu.Unlock()
		if err := <-second; !errors.Is(err, ErrDisconnected) || b.queue.Len() != 0 || len(b.pending) != 0 {
			t.Fatalf("shutdown did not release operation: %v", err)
		}
		if _, err := b.Exchange(t.Context(), protocol.Operation{Kind: protocol.Next, Target: 42, Iteration: 3}); !errors.Is(err, ErrDisconnected) {
			t.Fatalf("accepted work after shutdown: %v", err)
		}
	})
}
