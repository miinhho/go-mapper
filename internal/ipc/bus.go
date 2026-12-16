package ipc

/*
#include <stdlib.h>
#include <go_mapper/ipc.h>
*/
import "C"

import (
	"container/list"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"sync"
	"unsafe"
)

// The worker owns one pair of point-to-point topics. IDs never repeat
// during a worker session, even after the parent request has been reused.
type Bus struct {
	mu      sync.Mutex
	report  sync.Mutex
	handle  *C.gm_bus
	next    uint64
	pending map[uint64]chan reply
	queue   list.List
	server  *Server
	slots   chan struct{}
	failure error
}

type reply struct {
	code byte
	data []byte
	err  error
}

func OpenBus(name string, server *Server) (*Bus, error) {
	key := C.CString(name)
	defer C.free(unsafe.Pointer(key))
	b := &Bus{pending: make(map[uint64]chan reply), server: server, slots: make(chan struct{}, 4*server.Limit())}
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
		ch <- reply{err: err}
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
		if len(frame) < 8 {
			C.gm_bus_release(b.handle)
			b.fail(errors.New("invalid callback reply"))
			return
		}
		code := frame[7]
		id := binary.LittleEndian.Uint64(frame) & ((1 << 53) - 1)
		if ch := b.pending[id]; ch != nil {
			delete(b.pending, id)
			ch <- reply{code: code, data: append([]byte(nil), frame[8:]...)}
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
			b.pending[op.id] <- reply{err: fmt.Errorf("publish callback: %d", status)}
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
func (b *Bus) Exchange(ctx context.Context, kind byte, target, ref uint64, encode func(header int) ([]byte, error)) (byte, []byte, error) {
	if err := ctx.Err(); err != nil {
		return 0, nil, err
	}
	// Bound frame allocations as well as published operations. Reentrant
	// calls must fail promptly when this worker's reverse window is full.
	select {
	case b.slots <- struct{}{}:
		defer func() { <-b.slots }()
	default:
		return 0, nil, errors.New("worker busy: callback limit reached")
	}
	return b.exchange(ctx, kind, target, ref, encode)
}

// Report serializes terminal notices independently of user work. A decoder
// can fail after another callback has taken the last ordinary slot. The
// receiver acknowledges notices without invoking user code.
func (b *Bus) Report(ctx context.Context, kind byte, target uint64, encode func(int) ([]byte, error)) (byte, []byte, error) {
	b.report.Lock()
	defer b.report.Unlock()
	return b.exchange(ctx, kind, target, 0, encode)
}

func (b *Bus) exchange(ctx context.Context, kind byte, target, ref uint64, encode func(int) ([]byte, error)) (byte, []byte, error) {
	const header = 24
	var frame []byte
	if encode == nil {
		frame = make([]byte, header)
	} else {
		var err error
		frame, err = encode(header)
		if err != nil {
			return 0, nil, err
		}
		if len(frame) < header || len(frame) > MaxPayload {
			return 0, nil, errors.New("invalid callback frame size")
		}
	}
	b.mu.Lock()
	if err := ctx.Err(); err != nil {
		b.mu.Unlock()
		return 0, nil, err
	}
	if b.failure != nil {
		err := b.failure
		b.mu.Unlock()
		return 0, nil, err
	}
	if b.next >= (1<<53)-1 {
		b.mu.Unlock()
		return 0, nil, errors.New("callback operation ID exhausted")
	}
	b.next++
	id := b.next
	done := make(chan reply, 1)
	b.pending[id] = done

	binary.LittleEndian.PutUint64(frame, id|uint64(kind)<<56)
	binary.LittleEndian.PutUint64(frame[8:], target)
	binary.LittleEndian.PutUint64(frame[16:], ref)

	queued := b.queue.PushBack(operation{id, frame, ctx})
	b.mu.Unlock()
	b.server.Wake()
	select {
	case r := <-done:
		return r.code, r.data, r.err
	case <-ctx.Done():
		b.mu.Lock()
		if b.failure == nil {
			b.queue.Remove(queued)
		}
		delete(b.pending, id)
		b.mu.Unlock()
		return 0, nil, ctx.Err()
	}
}
