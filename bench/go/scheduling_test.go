//go:build ipcbench

package bench

import (
	"context"
	"crypto/rand"
	"runtime"
	"sync/atomic"
	"testing"
	"time"

	"github.com/miinhho/go-mapper/internal/runtime/ipc"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/proto"
)

// The scheduling suite selects the packaged runtime with its native IPC library.
//
// A predecoded Add request isolates the completion handoff. An empty
// Receive reproduces the dispatcher's last check before it would park.
func BenchmarkScheduling(b *testing.B) {
	for _, variant := range []struct {
		name  string
		pin   bool
		yield bool
	}{
		{name: "Pinned", pin: true},
		{name: "PinnedYield", pin: true, yield: true},
		{name: "Movable"},
		{name: "MovableYield", yield: true},
	} {
		b.Run(variant.name, func(b *testing.B) {
			if variant.pin {
				runtime.LockOSThread()
				defer runtime.UnlockOSThread()
			}
			server, err := ipc.Open("gomapper-"+rand.Text(), 16)
			if err != nil {
				b.Fatal(err)
			}
			defer server.Close()
			p := wireCases()[0]
			method := p.method(b)
			binding, err := p.fn.Compile(method)
			if err != nil {
				b.Fatal(err)
			}
			request := p.request(b, method.Input())
			done := make(chan int, 1)
			var waiting atomic.Bool
			run := func(ctx context.Context) {
				output, err := binding.Invoke(ctx, request, nil)
				if err != nil {
					b.Error(err)
					done <- 0
				} else {
					done <- proto.Size(output)
				}
				if waiting.CompareAndSwap(true, false) {
					server.Wake()
				}
			}
			waits := 0
			// Add has no context parameter. Match the worker's plain-call path.
			ctx := b.Context()
			b.ReportAllocs()
			for b.Loop() {
				go run(ctx)
				if _, err := server.Receive(); err != nil {
					b.Fatal(err)
				}
				if variant.yield && len(done) == 0 {
					runtime.Gosched()
				}
				for len(done) == 0 {
					waiting.Store(true)
					if len(done) == 0 {
						waits++
						if err := server.Wait(10 * time.Millisecond); err != nil {
							b.Fatal(err)
						}
					}
					waiting.Store(false)
				}
				if <-done <= 0 {
					b.Fatal("empty Add response")
				}
			}
			b.ReportMetric(float64(waits)/float64(b.N), "waits/op")
		})
	}
}
