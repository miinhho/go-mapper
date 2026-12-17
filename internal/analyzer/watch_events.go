package analyzer

import (
	"errors"

	"github.com/fsnotify/fsnotify"
)

// Bound the number of paths retained while the subscriber is busy. Beyond
// this point the same rescan as an OS queue overflow recovers all watches.
const maxPendingPaths = 1024

type watchBatch struct {
	paths map[string]fsnotify.Op
	err   error
}

// On Windows the same fsnotify goroutine delivers events and answers Add
// and Remove requests. Always drain both channels, even while the subscription
// owner is waiting for one of those requests or hashing source files.
func watchEvents(events <-chan fsnotify.Event, failures <-chan error) <-chan watchBatch {
	batches := make(chan watchBatch)
	go func() {
		defer close(batches)
		var batch watchBatch
		var send chan watchBatch
		for {
			select {
			case event, ok := <-events:
				if !ok {
					return
				}
				if batch.err != nil {
					continue
				}
				if batch.paths == nil {
					batch.paths = make(map[string]fsnotify.Op)
				}
				batch.paths[event.Name] |= event.Op
				if len(batch.paths) > maxPendingPaths {
					batch = watchBatch{err: fsnotify.ErrEventOverflow}
				}
				send = batches
			case err, ok := <-failures:
				if !ok {
					return
				}
				if batch.err == nil || errors.Is(batch.err, fsnotify.ErrEventOverflow) {
					batch = watchBatch{err: err}
				}
				send = batches
			case send <- batch:
				batch = watchBatch{}
				send = nil
			}
		}
	}()
	return batches
}
