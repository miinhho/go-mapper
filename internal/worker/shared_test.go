package worker

import (
	"bytes"
	"context"

	"errors"
	"io"
	"net"
	"testing"
	"time"

	"github.com/miinhho/go-mapper/internal/binding"
	"github.com/miinhho/go-mapper/internal/contract"
	"github.com/miinhho/go-mapper/internal/protobuf"
)

func sharedFixture(t *testing.T, fn func(context.Context, []byte) []byte) *sharedService {
	t.Helper()
	data := contract.Value{Kind: "bytes"}
	sig := contract.Signature{Name: "Echo", Params: []contract.Value{data}, Result: data, Context: true}
	schema, err := protobuf.Schema([]contract.Signature{sig})
	if err != nil {
		t.Fatal(err)
	}
	s, err := compileShared([]binding.Function{{Signature: sig, Target: fn}}, schema)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func request(id uint32, arg byte) message {
	return message{id, 0, []byte{0x0a, 1, arg}}
}

func TestSharedOwnershipAndFailureIsolation(t *testing.T) {
	var retained []byte
	service := sharedFixture(t, func(_ context.Context, arg []byte) []byte {
		switch arg[0] {
		case 1:
			panic("internal")
		case 2:
			return make([]byte, maxPayload)
		}
		retained = arg
		return arg
	})
	input := request(123, 42)
	response := service.respond(t.Context(), input)
	if response.id != 123 || response.code != 0 || !bytes.Equal(response.data, input.data) {
		t.Fatal("wrong response")
	}
	clear(input.data)
	for _, in := range []message{
		request(123, 1), request(123, 2),
		{123, 1, nil}, {123, 0, make([]byte, maxPayload+1)}, {123, 0, []byte{0x0a, 10}},
	} {
		response := service.respond(t.Context(), in)
		if response.id != 123 || response.code != 1 || len(response.data) == 0 {
			t.Fatal("missing per-call error")
		}
	}
	if !bytes.Equal(retained, []byte{42}) {
		t.Fatal("retained argument changed after request reuse")
	}
}

type mockQueue struct {
	requests  []message
	responses chan message
}

func (q *mockQueue) receive() (message, error) {
	if len(q.requests) == 0 {
		return message{}, errors.New("queue empty")
	}
	m := q.requests[0]
	q.requests = q.requests[1:]
	return m, nil
}

func (q *mockQueue) send(m message) error {
	q.responses <- m
	return nil
}

func (q *mockQueue) close() {}

func TestSharedNotificationCancellationAndOutOfOrderReplies(t *testing.T) {
	service := sharedFixture(t, func(ctx context.Context, arg []byte) []byte {
		if arg[0] == 1 {
			<-ctx.Done()
		}
		return arg
	})
	queue := &mockQueue{requests: []message{request(7, 1), request(9, 2)}, responses: make(chan message, 2)}
	parent, child := net.Pipe()
	defer func() { _ = parent.Close() }()
	if err := parent.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() {
		err := service.run(child, queue)
		_ = child.Close()
		done <- err
	}()
	// Ignore a cancellation for an unknown ID.
	if _, err := parent.Write([]byte{0, cancelEvent, 6, 0, 0, 0, 0}); err != nil {
		t.Fatal(err)
	}
	expect := func(id uint32) {
		t.Helper()
		var event [1]byte
		if _, err := io.ReadFull(parent, event[:]); err != nil || event[0] != 0 {
			t.Fatalf("call %d: got %v, %v", id, event, err)
		}
		if response := <-queue.responses; response.id != id || response.code != 0 {
			t.Fatalf("expected %d, got %+v", id, response)
		}
	}
	expect(9)
	for _, fragment := range [][]byte{{cancelEvent, 7}, {0, 0, 0}} {
		if _, err := parent.Write(fragment); err != nil {
			t.Fatal(err)
		}
	}
	expect(7)
	_ = parent.Close()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
}

func TestSharedRejectsDuplicateActiveIDs(t *testing.T) {
	service := sharedFixture(t, func(ctx context.Context, arg []byte) []byte {
		<-ctx.Done()
		return arg
	})
	queue := &mockQueue{requests: []message{request(7, 1), request(7, 2)}}
	parent, child := net.Pipe()
	defer func() { _ = parent.Close(); _ = child.Close() }()
	go func() { _, _ = parent.Write([]byte{0, 0}); _ = parent.Close() }()
	if err := service.run(child, queue); err == nil {
		t.Fatal("accepted overlapping request IDs")
	}
}
