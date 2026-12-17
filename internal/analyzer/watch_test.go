package analyzer

import (
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/fsnotify/fsnotify"
)

func serveWatch(t *testing.T) (func(watchRequest), func(watchNotice)) {
	t.Helper()
	input, requests := io.Pipe()
	notices, output := io.Pipe()
	done := make(chan error, 1)
	go func() {
		done <- ServeWatch(input, output)
		_ = input.Close()
		_ = output.Close()
	}()
	t.Cleanup(func() {
		_ = requests.Close()
		_ = notices.Close()
		if err := <-done; err != nil {
			t.Error(err)
		}
	})

	encoder := json.NewEncoder(requests)
	decoder := json.NewDecoder(notices)
	send := func(req watchRequest) {
		t.Helper()
		if err := encoder.Encode(req); err != nil {
			t.Fatal(err)
		}
	}
	expect := func(want watchNotice) {
		t.Helper()
		var got watchNotice
		timer := time.AfterFunc(5*time.Second, func() { _ = notices.Close() })
		defer timer.Stop()
		if err := decoder.Decode(&got); err != nil {
			t.Fatalf("waiting for %+v: %v", want, err)
		}
		if got != want {
			t.Fatalf("got %+v, want %+v", got, want)
		}
	}

	return send, expect
}

func newTestWatcher(t *testing.T) (*sourceWatcher, *bytes.Buffer) {
	t.Helper()
	var output bytes.Buffer
	watches := &sourceWatcher{output: json.NewEncoder(&output)}
	if err := watches.reset(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(watches.close)
	return watches, &output
}

func TestWatchRegistrationErrorIsLocal(t *testing.T) {
	file := writeInput(t, t.TempDir(), "api.go", "package api")
	watches, output := newTestWatcher(t)

	valid := watchRequest{ID: 1, File: file, Stamp: snapshot(t, file, Dependencies{}).Stamp}
	if err := watches.register(valid, false); err != nil {
		t.Fatal(err)
	}
	invalid := watchRequest{ID: 2, File: filepath.Join(filepath.Dir(file), "invalid\x00", "api.go")}
	if err := watches.register(invalid, true); err != nil {
		t.Fatal(err)
	}
	var notice watchNotice
	if err := json.Unmarshal(output.Bytes(), &notice); err != nil || notice.ID != 2 || notice.Ready || notice.Error == "" {
		t.Fatalf("expected registration error, got %q: %v", output.String(), err)
	}
	if watches.active[1] == nil || watches.active[2] != nil {
		t.Fatal("registration error should remove only the failed subscription")
	}
}

func TestWatchRescanErrorIsLocal(t *testing.T) {
	// The backend reports events under the physical path it watches.
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	file := writeInput(t, root, "api.go", "package api")
	watches, output := newTestWatcher(t)

	stamp := snapshot(t, file, Dependencies{}).Stamp
	for _, id := range []int{1, 2} {
		if err := watches.register(watchRequest{ID: id, File: file, Stamp: stamp}, false); err != nil {
			t.Fatal(err)
		}
	}

	// Simulate a dependency directory replaced by a regular file.
	watches.active[1].Dependencies.Directories = []string{file}
	if err := watches.change(fsnotify.Event{Name: file, Op: fsnotify.Write}); err != nil {
		t.Fatal(err)
	}
	var notice watchNotice
	if err := json.Unmarshal(output.Bytes(), &notice); err != nil || notice != (watchNotice{ID: 1}) || watches.active[2] == nil {
		t.Fatalf("expected only the unreadable subscription to be invalidated, got %q: %v", output.String(), err)
	}
}

func TestServeWatch(t *testing.T) {
	t.Setenv("GOWORK", "off")
	root := t.TempDir()
	file := writeInput(t, root, "api.go", "package api")
	dep := writeInput(t, root, "lib/dep.go", "package lib")
	deps := Dependencies{Directories: []string{filepath.Dir(dep)}, Files: []string{dep}}

	send, expect := serveWatch(t)
	first := watchRequest{ID: 1, File: file, Dependencies: deps, Stamp: snapshot(t, file, deps).Stamp}
	send(first)
	expect(watchNotice{ID: 1, Ready: true})
	// Cancel a subscription sharing both directories before editing.
	second := first
	second.ID = 2
	send(second)
	expect(watchNotice{ID: 2, Ready: true})
	send(watchRequest{ID: 2})

	// A registration ordered after cancellation also watches only the root.
	rootOnly := watchRequest{ID: 3, File: file, Stamp: snapshot(t, file, Dependencies{}).Stamp}
	send(rootOnly)
	expect(watchNotice{ID: 3, Ready: true})
	writeInput(t, root, "lib/added.go", "package lib")
	expect(watchNotice{ID: 1})

	// Reusing a stale snapshot must skip the readiness acknowledgement.
	send(second)
	expect(watchNotice{ID: 2})
	if err := os.Remove(file); err != nil {
		t.Fatal(err)
	}
	expect(watchNotice{ID: 3})
}

func TestWatchSymlinkTargets(t *testing.T) {
	t.Setenv("GOWORK", "off")
	for _, linkDir := range []bool{false, true} {
		name := "file"
		if linkDir {
			name = "directory"
		}
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			file := writeInput(t, root, "app/api.go", "package api")
			target := writeInput(t, root, "shared/helper.go", "package api")
			link := filepath.Join(root, "app", "helper.go")
			var deps Dependencies
			if linkDir {
				link = filepath.Join(root, "lib")
				target = filepath.Dir(target)
				deps.Directories = []string{link}
			}
			if err := os.Symlink(target, link); err != nil {
				t.Skipf("cannot create symlink: %v", err)
			}

			revision := snapshot(t, file, deps)
			real, err := filepath.EvalSymlinks(filepath.Join(root, "shared/helper.go"))
			if err != nil {
				t.Fatal(err)
			}
			if !slices.Contains(revision.WatchFiles, real) {
				t.Fatalf("missing resolved input %q in %v", real, revision.WatchFiles)
			}

			send, expect := serveWatch(t)
			send(watchRequest{ID: 1, File: file, Dependencies: deps, Stamp: revision.Stamp})
			expect(watchNotice{ID: 1, Ready: true})
			writeInput(t, root, "shared/helper.go", "package api\nconst Value = 2")
			expect(watchNotice{ID: 1})
		})
	}
}

func TestOverflowRescansAndRestoresUnchangedSubscriptions(t *testing.T) {
	t.Setenv("GOWORK", "off")
	root := t.TempDir()
	watches, output := newTestWatcher(t)

	for i, name := range []string{"first/api.go", "second/api.go"} {
		file := writeInput(t, root, name, "package api")
		req := watchRequest{ID: i + 1, File: file, Stamp: snapshot(t, file, Dependencies{}).Stamp}
		if err := watches.register(req, false); err != nil {
			t.Fatal(err)
		}
	}

	// Drop pending events exactly as the overflow recovery path does.
	writeInput(t, root, "first/api.go", "package changed")
	if err := watches.apply(watchBatch{err: fsnotify.ErrEventOverflow}); err != nil {
		t.Fatal(err)
	}
	var notice watchNotice
	if err := json.Unmarshal(output.Bytes(), &notice); err != nil || notice != (watchNotice{ID: 1}) {
		t.Fatalf("unexpected overflow notifications %q: %v", output.String(), err)
	}

	output.Reset()
	writeInput(t, root, "second/added.go", "package api")
	timeout := time.After(5 * time.Second)
	for output.Len() == 0 {
		select {
		case batch, ok := <-watches.batches:
			if !ok {
				t.Fatal("watcher closed unexpectedly")
			}
			if err := watches.apply(batch); err != nil {
				t.Fatal(err)
			}
		case <-timeout:
			t.Fatal("unchanged subscription stopped receiving events after overflow")
		}
	}
	if err := json.Unmarshal(output.Bytes(), &notice); err != nil || notice != (watchNotice{ID: 2}) {
		t.Fatalf("unexpected notifications after overflow %q: %v", output.String(), err)
	}
}
