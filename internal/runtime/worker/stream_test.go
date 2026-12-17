package worker

import (
	"bytes"
	"context"
	"iter"
	"testing"
	"time"

	"github.com/miinhho/go-mapper/internal/runtime/binding"
	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/ipc"
	"github.com/miinhho/go-mapper/internal/runtime/protobuf"
	"github.com/miinhho/go-mapper/internal/runtime/protocol"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/proto"
)

type streamRequest struct {
	testRequest
	code uint32
}

func (r *streamRequest) Commit(code uint32) error {
	r.code = code
	return r.commitErr
}

func startStream(t *testing.T, sig contract.Signature, target any, exchange protocol.Exchange) (*calls, *ipc.Request) {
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
	d.exchange = exchange
	// Each test parameter is a callback, followed by the optional iterator target.
	var data []byte
	for i := range len(sig.Params) + 1 {
		id := byte(i + 1)
		if i == len(sig.Params) && sig.Iterator == nil {
			id = 0
		}
		data = append(data, byte((len(sig.Params)+1)<<3), id)
	}
	req := &ipc.Request{Data: data}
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

func TestStreamSnapshotsReusedBufferAndRetriesFinalResult(t *testing.T) {
	sig := contract.Signature{Name: "Read", Result: contract.Value{Kind: "void"}, Iterator: &contract.Value{Kind: "bytes"}}
	var items [][]byte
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
	}, func(_ context.Context, op protocol.Operation) (protocol.Reply, error) {
		payload, err := proto.Marshal(op.Payload)
		if err != nil {
			return protocol.Reply{}, err
		}
		items = append(items, payload)
		return protocol.Reply{}, nil
	})
	last := nextFrame(t, c)
	if last.output == nil || len(items) != 64 {
		t.Fatalf("expected completion, got %+v", last)
	}
	for i, item := range items {
		if len(item) == 0 || item[len(item)-1] != byte(i+1) {
			t.Fatalf("item %d was overwritten: %x", i, item)
		}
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
	started := make(chan struct{})
	stopped := make(chan bool, 1)
	c, req := startStream(t, sig, func(ctx context.Context) iter.Seq[int32] {
		return func(yield func(int32) bool) {
			stopped <- !yield(1) && ctx.Err() != nil
		}
	}, func(ctx context.Context, _ protocol.Operation) (protocol.Reply, error) {
		close(started)
		<-ctx.Done()
		return protocol.Reply{}, ctx.Err()
	})
	<-started
	c.release(req)
	if err := c.finish(nextFrame(t, c)); err != nil {
		t.Fatal(err)
	}
	if c.running != 0 || len(c.blocked) != 0 || len(stopped) != 1 || !<-stopped {
		t.Fatal("abandoning a blocked stream must cancel the call and stop iteration")
	}
}

func TestProgressAndResultUseSeparateFrames(t *testing.T) {
	kind := contract.Value{Kind: "int32"}
	progress := contract.Value{Kind: "callback", Fields: []contract.Field{{Value: kind}}}
	sig := contract.Signature{Name: "Work", Result: kind, Params: []contract.Value{{Kind: "callback"}, progress}}
	var frames [][]byte
	c, _ := startStream(t, sig, func(start func(), report func(int32)) int32 {
		start()
		report(7)
		return 8
	}, func(_ context.Context, op protocol.Operation) (protocol.Reply, error) {
		payload, err := proto.Marshal(op.Payload)
		if err != nil {
			return protocol.Reply{}, err
		}
		frames = append(frames, payload)
		return protocol.Reply{}, nil
	})
	out := new(streamRequest)
	if err := c.send(nextFrame(t, c), out); err != nil || out.code != 0 || !bytes.Equal(out.loan, []byte{8, 8}) || len(frames) != 2 || !bytes.Equal(frames[0], nil) || !bytes.Equal(frames[1], []byte{8, 7}) {
		t.Fatalf("callbacks %x, result %x, error %v", frames, out.loan, err)
	}
}
