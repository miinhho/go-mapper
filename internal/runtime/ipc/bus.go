package ipc

/*
#include <stdlib.h>
#include <go_mapper/ipc.h>
*/
import "C"

import (
	"container/list"
	"context"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"unsafe"

	"github.com/miinhho/go-mapper/internal/runtime/protocol"
)

// The worker owns one pair of point-to-point topics. IDs never repeat
// during a worker session, even after the parent request has been reused.
type Bus struct {
	mu      sync.Mutex
	report  sync.Mutex
	handle  *C.gm_bus
	next    atomic.Uint64
	pending map[uint64]chan delivery
	queue   list.List
	server  *Server
	slots   chan struct{}
	failure error
}

type delivery struct {
	protocol.Reply
	err error
}

func OpenBus(name string, server *Server) (*Bus, error) {
	key := C.CString(name)
	defer C.free(unsafe.Pointer(key))
	b := &Bus{pending: make(map[uint64]chan delivery), server: server, slots: make(chan struct{}, 4*server.Limit())}
	if status := C.gm_bus_open(key, 1, &b.handle); status != C.GM_OK {
		return nil, fmt.Errorf("open callback channels: %d", status)
	}
	return b, nil
}

func (b *Bus) Close() {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.fail(ErrDisconnected)
	C.gm_bus_close(b.handle)
	b.handle = nil
}

func (b *Bus) fail(err error) {
	b.failure = err
	b.queue.Init()
	for id, ch := range b.pending {
		ch <- delivery{err: err}
		delete(b.pending, id)
	}
}

func (b *Bus) drain() (released bool) {
	// Bound one turn to one subscriber queue, including stale replies.
	for range C.GM_BUS_CAPACITY {
		var data *C.uint8_t
		var size C.size_t
		status := C.gm_bus_receive(b.handle, &data, &size)
		if status == C.GM_AGAIN {
			return
		}
		if status != C.GM_OK {
			b.fail(ErrDisconnected)
			return
		}
		frame := unsafe.Slice((*byte)(unsafe.Pointer(data)), int(size))
		id, reply, err := protocol.DecodeReply(frame)
		if err != nil {
			C.gm_bus_release(b.handle)
			b.fail(err)
			return
		}
		if ch := b.pending[id]; ch != nil {
			delete(b.pending, id)
			reply.Data = append([]byte(nil), reply.Data...)
			ch <- delivery{Reply: reply}
		}
		C.gm_bus_release(b.handle)
		released = true
	}
	return released
}

type operation struct {
	id    uint64
	frame []byte
	ctx   context.Context
}

// Pump is called by the dispatcher. Publishing and receiving share its
// wakeup with forward calls, so slow handlers require no polling goroutines.
func (b *Bus) Pump() {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.failure != nil {
		return
	}
	notify := b.drain()
	for b.failure == nil && b.queue.Len() > 0 {
		front := b.queue.Front()
		op := front.Value.(operation)
		if op.ctx.Err() != nil || b.pending[op.id] == nil {
			b.queue.Remove(front)
			continue
		}
		status := C.gm_bus_publish(b.handle, (*C.uint8_t)(unsafe.Pointer(&op.frame[0])), C.size_t(len(op.frame)))
		if status == C.GM_AGAIN {
			break
		}
		b.queue.Remove(front)
		// The cancel path keeps a reference to this element until Exchange returns.
		front.Value = nil
		if status != C.GM_OK {
			b.pending[op.id] <- delivery{err: fmt.Errorf("publish callback: %d", status)}
			delete(b.pending, op.id)
			continue
		}
		notify = true
	}
	if notify {
		C.gm_server_notify(b.server.handle)
	}
}

// Exchange transfers a private snapshot. A stalled JS handler retains no loan.
func (b *Bus) Exchange(ctx context.Context, op protocol.Operation) (protocol.Reply, error) {
	if err := ctx.Err(); err != nil {
		return protocol.Reply{}, err
	}
	if op.Kind == protocol.InvalidListenerResult {
		// A listener's decoder can fail after another callback has taken the
		// last slot. The peer acknowledges these notices without running user code.
		b.report.Lock()
		defer b.report.Unlock()
	} else {
		// Bound allocation and fail promptly on reentrant overload.
		select {
		case b.slots <- struct{}{}:
			defer func() { <-b.slots }()
		default:
			return protocol.Reply{}, errors.New("worker busy: callback limit reached")
		}
	}
	id := b.next.Add(1)
	frame, err := op.Encode(id, MaxPayload)
	if err != nil {
		return protocol.Reply{}, err
	}
	b.mu.Lock()
	if err := ctx.Err(); err != nil {
		b.mu.Unlock()
		return protocol.Reply{}, err
	}
	if b.failure != nil {
		err := b.failure
		b.mu.Unlock()
		return protocol.Reply{}, err
	}
	done := make(chan delivery, 1)
	b.pending[id] = done

	queued := b.queue.PushBack(operation{id, frame, ctx})
	b.mu.Unlock()
	b.server.Wake()
	select {
	case r := <-done:
		return r.Reply, r.err
	case <-ctx.Done():
		b.mu.Lock()
		if b.failure == nil {
			b.queue.Remove(queued)
		}
		delete(b.pending, id)
		b.mu.Unlock()
		return protocol.Reply{}, ctx.Err()
	}
}
