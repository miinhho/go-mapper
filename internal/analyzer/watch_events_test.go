package analyzer

import (
	"errors"
	"strconv"
	"testing"
	"testing/synctest"

	"github.com/fsnotify/fsnotify"
)

func TestWatchEventsDrainWhileOwnerIsBusy(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		events := make(chan fsnotify.Event)
		failures := make(chan error)
		batches := watchEvents(events, failures)
		defer close(events)

		// A Windows backend must be able to deliver all pending events
		// before it replies to the owner's synchronous Remove call.
		events <- fsnotify.Event{Name: "pkg", Op: fsnotify.Rename}
		events <- fsnotify.Event{Name: "pkg", Op: fsnotify.Remove}
		for range maxPendingPaths + 1 {
			events <- fsnotify.Event{Name: "pkg", Op: fsnotify.Create}
		}
		batch := <-batches
		if batch.err != nil || len(batch.paths) != 1 || batch.paths["pkg"] != fsnotify.Rename|fsnotify.Remove|fsnotify.Create {
			t.Fatalf("lost events for a replaced directory: %+v", batch)
		}

		events <- fsnotify.Event{Name: "api.go", Op: fsnotify.Write}
		failures <- fsnotify.ErrEventOverflow
		fatal := errors.New("backend failure")
		failures <- fatal
		events <- fsnotify.Event{Name: "api.go", Op: fsnotify.Write}
		if batch := <-batches; !errors.Is(batch.err, fatal) || len(batch.paths) != 0 {
			t.Fatalf("pending backend failure lost: %+v", batch)
		}
	})
}

func TestWatchEventsBoundPendingPaths(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		events := make(chan fsnotify.Event)
		batches := watchEvents(events, nil)
		for i := range maxPendingPaths + 1 {
			events <- fsnotify.Event{Name: strconv.Itoa(i), Op: fsnotify.Write}
		}
		if batch := <-batches; !errors.Is(batch.err, fsnotify.ErrEventOverflow) || len(batch.paths) != 0 {
			t.Errorf("expected a rescan, got %d paths and %v", len(batch.paths), batch.err)
		}

		// Closing the backend must stop the reader even with a pending batch.
		events <- fsnotify.Event{Name: "pending", Op: fsnotify.Write}
		close(events)
		synctest.Wait()
		if _, ok := <-batches; ok {
			t.Error("batch reader survived backend shutdown")
		}
	})
}
