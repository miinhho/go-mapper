// Package probe exercises the actual worker process and protobuf data path.
package probe

import (
	"context"
	"os"
	"runtime"
	"sync/atomic"
	"time"
)

func PID() int32 { return int32(os.Getpid()) }

func Echo(data []byte) []byte { return data }

func LargeReply() []byte { return make([]byte, 65<<20) }

type Stats struct {
	HeapBytes   uint64
	HeapObjects uint64
	Goroutines  int32
}

func Collect() Stats {
	runtime.GC()
	var stats runtime.MemStats
	runtime.ReadMemStats(&stats)
	return Stats{stats.HeapAlloc, stats.HeapObjects, int32(runtime.NumGoroutine())}
}

var blocked atomic.Int32

func Hold(ctx context.Context) {
	blocked.Add(1)
	defer blocked.Add(-1)
	select {
	case <-ctx.Done():
	case <-time.After(15 * time.Second):
	}
}

func Blocked() int32 { return blocked.Load() }
