//go:build !gomapperbench

package worker

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestProductionBuildIgnoresTraceDirectory(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("GO_MAPPER_BENCH_TRACE", dir)
	log := newTraceLog()
	log.record(completion{}, traceNow(), traceNow())
	if err := log.flush(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "go.txt")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("unexpected trace output: %v", err)
	}
}
