//go:build gomapperbench

package worker

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/miinhho/go-mapper/internal/runtime/ipc"
)

func TestTraceFlushesDurationsInCompletionOrder(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("GO_MAPPER_BENCH_TRACE", dir)
	path := filepath.Join(dir, "go.txt")
	log := newTraceLog()
	log.record(completion{started: 10, prepared: 11, invoked: 13, returned: 16}, 20, 25)
	log.record(completion{started: 26, prepared: 31, invoked: 35, returned: 38}, 40, 41)
	if _, err := os.Stat(path); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("trace written before shutdown: %v", err)
	}
	if err := log.flush(); err != nil {
		t.Fatal(err)
	}
	if err := log.flush(); !errors.Is(err, os.ErrExist) {
		t.Fatalf("existing trace was not protected: %v", err)
	}
	data, err := os.ReadFile(path)
	if err != nil || string(data) != "1 2 3 4 5\n5 4 3 2 1\n" {
		t.Fatalf("unexpected trace %q: %v", data, err)
	}
}

func TestTraceIgnoresLateCompletionAndGoexit(t *testing.T) {
	t.Setenv("GO_MAPPER_BENCH_TRACE", t.TempDir())
	d := fixture(t, func(ctx context.Context, data []byte) ([]byte, error) {
		<-ctx.Done()
		if data[0] == 1 {
			runtime.Goexit()
		}
		return data, nil
	})
	c := calls{
		trace:      newTraceLog(),
		dispatcher: d,
		active:     make(map[*ipc.Request]context.CancelFunc),
		done:       make(chan completion, maxRunning),
	}
	for i := range maxRunning {
		req := &ipc.Request{Data: []byte{0x0a, 1, byte(i % 2)}}
		if err := c.start(t.Context(), req); err != nil {
			t.Fatal(err)
		}
		c.active[req]()
		delete(c.active, req)
	}
	if err := c.trace.flush(); err != nil {
		t.Fatal(err)
	}
	for range maxRunning {
		if err := c.finish(<-c.done); err != nil {
			t.Fatal(err)
		}
	}
	if len(c.trace.rows) != 0 || c.running != 0 {
		t.Fatal("abandoned calls were recorded or not released")
	}
}
