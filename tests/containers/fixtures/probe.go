// Package probe exercises the actual worker process and protobuf data path.
package probe

import (
	"context"
	"errors"
	"iter"
	"os"
	"runtime"
	"sync"
	"sync/atomic"
	"syscall"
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

func Blocked() int32 { return blocked.Load() }

func init() {
	if os.Getenv("TEST_FILL_SHM") == "1" {
		err := os.WriteFile("/dev/shm/pressure", make([]byte, 64<<20), 0600)
		if !errors.Is(err, syscall.ENOSPC) {
			panic("expected shared memory exhaustion")
		}
	}
}

func Transform(rows iter.Seq[int32], transform func(int32) int32) iter.Seq[int32] {
	return func(yield func(int32) bool) {
		for row := range rows {
			if !yield(transform(row)) {
				return
			}
		}
	}
}

func Send(size int32, consume func([]byte)) { consume(make([]byte, size)) }
func ReceiveLarge(read func() []byte) int32 { return int32(len(read())) }
func Read(rows iter.Seq[[]byte]) int32 {
	for row := range rows {
		return int32(len(row))
	}
	return 0
}

var listener struct {
	sync.Mutex
	fn func(int32) int32
}

func Register(fn func(int32) int32) {
	listener.Lock()
	listener.fn = fn
	listener.Unlock()
}

func Unregister() {
	Register(nil)
}

func Fire(value int32) int32 {
	listener.Lock()
	fn := listener.fn
	listener.Unlock()
	return fn(value)
}

func Pause(ctx context.Context, started func()) {
	blocked.Add(1)
	defer blocked.Add(-1)
	started()
	<-ctx.Done()
}

var increments atomic.Int32

func Increment()   { increments.Add(1) }
func Count() int32 { return increments.Load() }
