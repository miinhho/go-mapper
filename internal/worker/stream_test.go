package worker

import (
	"bytes"
	"context"
	"iter"
	"testing"
	"time"

	"github.com/miinhho/go-mapper/internal/binding"
	"github.com/miinhho/go-mapper/internal/contract"
	"github.com/miinhho/go-mapper/internal/ipc"
	"github.com/miinhho/go-mapper/internal/protobuf"
)

type streamRequest struct {
	testRequest
	code uint32
}

func (r *streamRequest) Commit(code uint32) error {
	r.code = code
	return r.commitErr
}

func startStream(t *testing.T, sig contract.Signature, target any) (*calls, *ipc.Request) {
	t.Helper()
	schema, err := protobuf.Schema([]contract.Signature{sig})
	if err != nil {
		t.Fatal(err)
	}
	d, err := compile(Package{Schema: schema, Functions: []binding.Function{{Signature: sig, Target: target}}})
	if err != nil {
		t.Fatal(err)
	}
	c := &calls{
		dispatcher: d,
		active:     make(map[*ipc.Request]context.CancelFunc),
		done:       make(chan completion, 2),
	}
	req := new(ipc.Request)
	if err := c.start(t.Context(), req); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if _, ok := c.active[req]; ok {
			c.release(req)
		}
	})
	return c, req
}

func nextFrame(t *testing.T, c *calls) completion {
	t.Helper()
	select {
	case frame := <-c.done:
		return frame
	case <-time.After(5 * time.Second):
		t.Fatal("producer did not publish a frame")
		return completion{}
	}
}

func TestStreamRetriesBeforeReusingItemBuffer(t *testing.T) {
	sig := contract.Signature{Name: "Read", Result: contract.Value{Kind: "void"}, Iterator: &contract.Value{Kind: "bytes"}}
	c, req := startStream(t, sig, func() iter.Seq[[]byte] {
		return func(yield func([]byte) bool) {
			buf := []byte{1}
			for range 64 {
				if !yield(buf) {
					return
				}
				buf[0]++
			}
		}
	})
	for i := range 64 {
		frame := nextFrame(t, c)
		if frame.resume == nil {
			t.Fatalf("unexpected terminal frame %q", frame.reason)
		}
		out := new(streamRequest)
		out.commitErr = ipc.ErrBackpressure
		if err := c.send(frame, out); err != nil {
			t.Fatal(err)
		}
		if c.blocked[req].resume != frame.resume || len(frame.resume) != 0 || len(c.done) != 0 {
			t.Fatal("producer resumed with an undelivered item")
		}
		before := out.loan
		out.commitErr = nil
		if err := c.send(c.blocked[req], out); err != nil {
			t.Fatal(err)
		}
		if len(c.blocked) != 0 || out.code != ipc.ReplyItem || !bytes.Equal(before, out.loan) || len(before) == 0 || before[len(before)-1] != byte(i+1) {
			t.Fatalf("item %d: first %x, retry %x, code %d", i, before, out.loan, out.code)
		}
	}
	last := nextFrame(t, c)
	if last.resume != nil || last.output == nil {
		t.Fatalf("expected completion, got %+v", last)
	}
	out := new(streamRequest)
	out.commitErr = ipc.ErrBackpressure
	if err := c.send(last, out); err != nil || len(c.blocked) != 1 {
		t.Fatalf("terminal frame was lost: %v", err)
	}
	out.commitErr = nil
	if err := c.send(c.blocked[req], out); err != nil || len(c.active) != 0 || len(c.blocked) != 0 || out.code != 0 {
		t.Fatalf("terminal retry failed: %v", err)
	}
}

func TestDisconnectDuringYield(t *testing.T) {
	sig := contract.Signature{Name: "Watch", Context: true, Result: contract.Value{Kind: "void"}, Iterator: &contract.Value{Kind: "int32"}}
	stopped := make(chan bool, 1)
	c, req := startStream(t, sig, func(ctx context.Context) iter.Seq[int32] {
		return func(yield func(int32) bool) {
			stopped <- !yield(1) && ctx.Err() != nil
		}
	})
	item := nextFrame(t, c)
	out := new(streamRequest)
	out.commitErr = ipc.ErrBackpressure
	if err := c.send(item, out); err != nil {
		t.Fatal(err)
	}
	c.release(req)
	if err := c.finish(nextFrame(t, c)); err != nil {
		t.Fatal(err)
	}
	if c.running != 0 || len(c.blocked) != 0 || len(stopped) != 1 || !<-stopped {
		t.Fatal("abandoning a blocked stream must cancel the call and stop iteration")
	}
}

func TestDisconnectBetweenLoanAndCommit(t *testing.T) {
	sig := contract.Signature{Name: "Watch", Result: contract.Value{Kind: "void"}, Iterator: &contract.Value{Kind: "int32"}}
	stopped := make(chan bool, 1)
	c, req := startStream(t, sig, func() iter.Seq[int32] {
		return func(yield func(int32) bool) {
			stopped <- !yield(1)
		}
	})
	item := nextFrame(t, c)
	out := new(streamRequest)
	out.commitErr = ipc.ErrDisconnected
	if err := c.send(item, out); err != nil {
		t.Fatal(err)
	}
	if _, active := c.active[req]; active || out.code != ipc.ReplyItem {
		t.Fatal("disconnect at commit must retire the stream")
	}
	if err := c.finish(nextFrame(t, c)); err != nil {
		t.Fatal(err)
	}
	if c.running != 0 || len(stopped) != 1 || !<-stopped {
		t.Fatal("abandoned item resumed the iterator")
	}
}

func TestProgressAndResultUseSeparateFrames(t *testing.T) {
	kind := contract.Value{Kind: "int32"}
	progress := contract.Value{Kind: "callback", Fields: []contract.Field{{Value: kind}}}
	sig := contract.Signature{Name: "Work", Result: kind, Params: []contract.Value{{Kind: "callback"}, progress}}
	c, _ := startStream(t, sig, func(start func(), report func(int32)) int32 {
		start()
		report(7)
		return 8
	})
	// Empty callback, scalar callback, then the final return value.
	frames := [][]byte{{0x12, 0}, {0x18, 7}, {0x08, 8}}
	for i, code := range []uint32{ipc.ReplyItem, ipc.ReplyItem, 0} {
		out := new(streamRequest)
		if err := c.send(nextFrame(t, c), out); err != nil || out.code != code || !bytes.Equal(out.loan, frames[i]) {
			t.Fatalf("frame %d: code %d, data %x, error %v", i, out.code, out.loan, err)
		}
	}
}
