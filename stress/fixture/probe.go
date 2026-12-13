// Package probe exercises the actual worker process and protobuf data path.
package probe

import (
	"os"
	"runtime"
	"sync/atomic"
	"time"
)

func PID() int32 { return int32(os.Getpid()) }

func Echo(data []byte) []byte { return data }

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

func Hold() {
	blocked.Add(1)
	defer blocked.Add(-1)
	time.Sleep(15 * time.Second)
}

func Blocked() int32 { return blocked.Load() }

func Crash() { os.Exit(17) }

// Trigger the crash from inside the worker when no slot remains for another RPC.
func CrashWhenBlocked(count int32) {
	go func() {
		for blocked.Load() < count {
			time.Sleep(time.Millisecond)
		}
		Crash()
	}()
}
