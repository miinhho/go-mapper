package analyzer

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"slices"

	"github.com/fsnotify/fsnotify"
)

type watchRequest struct {
	ID           int          `json:"id"`
	File         string       `json:"file"`
	Dependencies Dependencies `json:"dependencies"`
	Stamp        string       `json:"stamp"`
}

type watchNotice struct {
	ID    int    `json:"id"`
	Ready bool   `json:"ready,omitempty"`
	Error string `json:"error,omitempty"`
}

type subscription struct {
	watchRequest
	inputs Revision
	dirs   map[string]struct{}
}

// A directory can serve multiple imports, including transitive dependencies.
// The last subscription releases the underlying OS watch.
type sourceWatcher struct {
	watcher *fsnotify.Watcher
	batches <-chan watchBatch
	output  *json.Encoder
	active  map[int]*subscription
	byDir   map[string]map[int]*subscription
}

func (s *sourceWatcher) remove(id int) {
	sub := s.active[id]
	if sub == nil {
		return
	}
	delete(s.active, id)
	for dir := range sub.dirs {
		if s.byDir[dir] == nil {
			continue
		}
		delete(s.byDir[dir], id)
		if len(s.byDir[dir]) == 0 {
			delete(s.byDir, dir)
			// Removing or renaming the directory may already have dropped it.
			_ = s.watcher.Remove(dir)
		}
	}
}

func (s *sourceWatcher) invalidate(id int) error {
	s.remove(id)
	return s.output.Encode(watchNotice{ID: id})
}

func (s *sourceWatcher) register(req watchRequest, acknowledge bool) error {
	s.remove(req.ID)
	if req.File == "" {
		return nil
	}

	stale, err := s.install(req)
	if err != nil {
		s.remove(req.ID)
		return s.output.Encode(watchNotice{ID: req.ID, Error: err.Error()})
	}
	if stale {
		return s.invalidate(req.ID)
	}
	if acknowledge {
		return s.output.Encode(watchNotice{ID: req.ID, Ready: true})
	}
	return nil
}

// install reports whether the source revision changed during registration.
// A failed subscription must not interrupt other users of the same watcher.
func (s *sourceWatcher) install(req watchRequest) (bool, error) {
	inputs, err := revisionInputs(req.File, req.Dependencies)
	if err != nil {
		return false, fmt.Errorf("inspect watch inputs for %s: %w", req.File, err)
	}
	sub := &subscription{watchRequest: req, inputs: inputs, dirs: make(map[string]struct{})}
	s.active[req.ID] = sub

	// Watch parent directories, so an editor's atomic replacement does not
	// leave us watching an unlinked file.
	for _, dir := range inputs.WatchDirs {
		if inputs.aliases[dir] == "" {
			sub.dirs[dir] = struct{}{}
		}
	}
	for _, file := range inputs.WatchFiles {
		if dir := filepath.Dir(file); inputs.aliases[dir] == "" {
			sub.dirs[dir] = struct{}{}
		}
	}
	for dir := range sub.dirs {
		if s.byDir[dir] == nil {
			if err := s.watcher.Add(dir); err != nil {
				// A backend may also report a missing child while adding an
				// existing directory. Only a missing input is a stale revision.
				if errors.Is(err, fs.ErrNotExist) {
					if _, statErr := os.Stat(dir); errors.Is(statErr, fs.ErrNotExist) {
						return true, nil
					}
				}
				return false, fmt.Errorf("watch directory %s: %w", dir, err)
			}
			s.byDir[dir] = make(map[int]*subscription)
		}
		s.byDir[dir][req.ID] = sub
	}

	// Install all watches before comparing with the analyzer's snapshot.
	// Writes during registration are either visible here or queued as events.
	return sub.stale()
}

func (sub *subscription) stale() (bool, error) {
	current, err := Snapshot(sub.File, sub.Dependencies)
	if err != nil {
		return false, fmt.Errorf("check watched sources for %s: %w", sub.File, err)
	}
	return current.Stamp != sub.Stamp ||
		!slices.Equal(current.WatchFiles, sub.inputs.WatchFiles) || !slices.Equal(current.WatchDirs, sub.inputs.WatchDirs), nil
}

func (s *sourceWatcher) change(event fsnotify.Event) error {
	if event.Has(fsnotify.Remove) || event.Has(fsnotify.Rename) {
		// A recreated directory can have identical contents but a new inode.
		for id := range s.byDir[event.Name] {
			if err := s.invalidate(id); err != nil {
				return err
			}
		}
	}

	dir := filepath.Dir(event.Name)
	for id, sub := range s.byDir[dir] {
		if _, found := slices.BinarySearch(sub.inputs.WatchFiles, event.Name); !found {
			if _, watched := slices.BinarySearch(sub.inputs.WatchDirs, dir); !watched {
				continue
			}
			if !sourceName(filepath.Base(event.Name)) && len(sub.Dependencies.EmbedPatterns) == 0 {
				continue
			}
		}
		// A failed rescan invalidates only this worker. A new registration
		// will report the underlying error if the input is still unreadable.
		if stale, err := sub.stale(); err != nil || stale {
			if err := s.invalidate(id); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *sourceWatcher) apply(batch watchBatch) error {
	if errors.Is(batch.err, fsnotify.ErrEventOverflow) {
		return s.reset()
	}
	if batch.err != nil {
		return batch.err
	}
	for path, op := range batch.paths {
		if err := s.change(fsnotify.Event{Name: path, Op: op}); err != nil {
			return err
		}
	}
	return nil
}

func (s *sourceWatcher) close() {
	_ = s.watcher.Close()
	// Join the event reader before switching to a new backend.
	for range s.batches {
	}
}

// Overflow may have lost a rename, including the removal of an OS watch.
// Install a fresh set and compare every active revision again.
func (s *sourceWatcher) reset() error {
	watcher, err := fsnotify.NewWatcher()
	if err != nil {
		return err
	}
	if s.watcher != nil {
		s.close()
	}
	previous := s.active
	s.watcher = watcher
	s.batches = watchEvents(watcher.Events, watcher.Errors)
	s.active = make(map[int]*subscription)
	s.byDir = make(map[string]map[int]*subscription)
	for _, sub := range previous {
		if err := s.register(sub.watchRequest, false); err != nil {
			return err
		}
	}
	return nil
}

// ServeWatch acknowledges each registration and emits a single invalidation
// per stale revision. Sending just the id cancels a subscription.
func ServeWatch(input io.Reader, output io.Writer) error {
	s := sourceWatcher{output: json.NewEncoder(output)}
	if err := s.reset(); err != nil {
		return err
	}
	defer s.close()

	done := make(chan struct{})
	defer close(done)
	requests := make(chan watchRequest)
	readErr := make(chan error, 1)
	go func() {
		decoder := json.NewDecoder(input)
		for {
			var req watchRequest
			if err := decoder.Decode(&req); err != nil {
				readErr <- err
				return
			}
			select {
			case requests <- req:
			case <-done:
				return
			}
		}
	}()

	for {
		select {
		case err := <-readErr:
			if errors.Is(err, io.EOF) {
				return nil
			}
			return fmt.Errorf("decode watch request: %w", err)
		case req := <-requests:
			if err := s.register(req, true); err != nil {
				return err
			}
		case batch, ok := <-s.batches:
			if !ok {
				return io.ErrUnexpectedEOF
			}
			if err := s.apply(batch); err != nil {
				return err
			}
		}
	}
}
