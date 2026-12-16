package protocol

import (
	"bytes"
	"testing"
)

func TestOperationWireLayout(t *testing.T) {
	op := Operation{Kind: NextWithError, Target: 0x1234, Iteration: 0x5678}
	frame, err := op.Encode(1<<53-1, 24)
	want := []byte{255, 255, 255, 255, 255, 255, 31, 6, 0x34, 0x12, 0, 0, 0, 0, 0, 0, 0x78, 0x56, 0, 0, 0, 0, 0, 0}
	if err != nil || !bytes.Equal(frame, want) {
		t.Fatalf("operation %x, %v", frame, err)
	}
	for i, k := range []Kind{Invoke, Next, CloseIterator, YieldItem, InvokeWithError, NextWithError, InvalidListenerResult} {
		if int(k) != i+1 {
			t.Fatalf("wire kind %d = %d", i+1, k)
		}
	}
}

func TestOperationBoundaries(t *testing.T) {
	op := Operation{Kind: InvalidListenerResult, Target: ListenerBit + 1}
	frame, err := op.Encode(1, 24)
	if err != nil || frame[14] != 16 || frame[8] != 1 {
		t.Fatalf("listener %x, %v", frame, err)
	}
	if _, err := op.Encode(1, 23); err == nil {
		t.Error("accepted undersized buffer")
	}
	if _, err := op.Encode(1<<53, 24); err == nil {
		t.Error("accepted unsafe operation ID")
	}
	if op.Target.Valid(Next) || op.Target.Valid(YieldItem) || Target(1).Valid(InvalidListenerResult) || Target(1<<53).Valid(Invoke) || Target(0).Valid(Invoke) {
		t.Fatal("accepted invalid target")
	}
}

func TestReplyWireLayout(t *testing.T) {
	for code, status := range []Status{OK, UserError, End, FatalError} {
		frame := []byte{0x34, 0x12, 0, 0, 0, 0, 0x10, byte(code), 0x08, 7}
		id, r, err := DecodeReply(frame)
		if err != nil || id != 1<<52+0x1234 || r.Status != status || !bytes.Equal(r.Data, []byte{8, 7}) {
			t.Fatalf("reply %d: %x %v %v", code, id, r, err)
		}
	}
	for _, frame := range [][]byte{{1}, make([]byte, 8), {1, 0, 0, 0, 0, 0, 32, 0}, {1, 0, 0, 0, 0, 0, 0, 4}} {
		if _, _, err := DecodeReply(frame); err == nil {
			t.Fatalf("accepted invalid reply %x", frame)
		}
	}
}

func TestSafeIntegerBoundaries(t *testing.T) {
	const max = 1<<53 - 1
	for _, op := range []Operation{
		{Kind: Invoke, Target: max},
		{Kind: Next, Target: 1, Iteration: max},
	} {
		if _, err := op.Encode(1, 24); err != nil {
			t.Fatalf("rejected maximum safe ID in %+v: %v", op, err)
		}
	}
	if _, err := (Operation{Kind: Next, Target: 1, Iteration: max + 1}).Encode(1, 24); err == nil {
		t.Error("accepted unsafe iteration ID")
	}

	id, reply, err := DecodeReply([]byte{255, 255, 255, 255, 255, 255, 31, 0})
	if err != nil || id != max || reply.Status != OK || len(reply.Data) != 0 {
		t.Fatalf("empty reply at maximum ID: %d, %v, %v", id, reply, err)
	}
}
