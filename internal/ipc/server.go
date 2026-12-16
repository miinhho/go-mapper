// Package ipc binds the worker to the native shared-memory server.
// One dispatcher owns the server and its requests. Release every request
// before closing the server, including calls abandoned by the client.
package ipc

/*
#include <stdlib.h>
#include <go_mapper/ipc.h>
*/
import "C"

import (
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
	"unsafe"
)

const (
	ConcurrencyLimit = C.GM_CONCURRENCY_LIMIT
	// MaxPayload is the protobuf wire limit, independent of shared-memory capacity.
	MaxPayload = C.GM_MAX_PAYLOAD
)

type Server struct {
	limit  int
	handle *C.gm_server
	wakeMu sync.Mutex
}

var ErrSharedMemoryFull = errors.New("open worker service: insufficient space on /dev/shm")

// ErrBackpressure consumes the current loan. Retry with a fresh loan after Wait.
var ErrBackpressure = errors.New("worker response queue full")

// ErrDisconnected means the client abandoned a response before publication.
var ErrDisconnected = errors.New("worker request disconnected")

func (s *Server) Limit() int { return s.limit }

func Open(name string, limit int) (*Server, error) {
	if name == "" || strings.IndexByte(name, 0) >= 0 {
		return nil, errors.New("invalid worker service name")
	}
	key := C.CString(name)
	defer C.free(unsafe.Pointer(key))

	var handle *C.gm_server
	switch status := C.gm_server_open_limit(key, &handle, C.size_t(limit)); status {
	case C.GM_OK:
		return &Server{handle: handle, limit: limit}, nil
	case C.GM_SHM_FULL:
		return nil, ErrSharedMemoryFull
	default:
		return nil, fmt.Errorf("open worker service: IPC status %d", status)
	}
}

func (s *Server) Close() {
	s.wakeMu.Lock()
	defer s.wakeMu.Unlock()
	C.gm_server_close(s.handle)
	s.handle = nil
}

// Wake is the only cross-thread operation. A user goroutine may finish
// after shutdown or race Close, but must never notify a released handle.
func (s *Server) Wake() {
	s.wakeMu.Lock()
	defer s.wakeMu.Unlock()
	if s.handle != nil {
		C.gm_server_wake(s.handle)
	}
}

// Wait returns on a notification or timeout. Either way the dispatcher
// rechecks both queues, since notifications may be coalesced.
func (s *Server) Wait(timeout time.Duration) error {
	switch status := C.gm_server_wait(s.handle, C.uint32_t(timeout/time.Millisecond)); status {
	case C.GM_OK, C.GM_AGAIN:
		return nil
	default:
		return fmt.Errorf("wait for worker request: IPC status %d", status)
	}
}

type Request struct {
	handle *C.gm_request
	Method uint32
	// Data is read-only and valid only until Close.
	Data []byte
}

// Receive returns (nil, nil) when no request is currently available.
func (s *Server) Receive() (*Request, error) {
	var handle *C.gm_request
	var method C.uint32_t
	var data *C.uint8_t
	var size C.size_t
	switch status := C.gm_server_receive(s.handle, &handle, &method, &data, &size); status {
	case C.GM_AGAIN:
		return nil, nil
	case C.GM_OK:
		if size > MaxPayload || (data == nil && size > 0) {
			C.gm_request_close(handle)
			return nil, errors.New("invalid worker request payload")
		}
		return &Request{
			handle: handle,
			Method: uint32(method),
			Data:   unsafe.Slice((*byte)(data), size),
		}, nil
	default:
		return nil, fmt.Errorf("receive worker request: IPC status %d", status)
	}
}

func (r *Request) Connected() (bool, error) {
	switch status := C.gm_request_status(r.handle); status {
	case C.GM_OK:
		return true, nil
	case C.GM_DISCONNECTED:
		return false, nil
	default:
		return false, fmt.Errorf("check worker request: IPC status %d", status)
	}
}

// Loan returns exactly size writable bytes until Commit, Respond or Close.
// The second result is false if the caller disconnected or we already sent
// a header-only rejection for insufficient shared memory.
func (r *Request) Loan(size int) ([]byte, bool, error) {
	if size < 0 || size > MaxPayload {
		return nil, false, errors.New("invalid worker response size")
	}
	var data *C.uint8_t
	switch status := C.gm_request_loan(r.handle, C.size_t(size), &data); status {
	case C.GM_AGAIN:
		return nil, false, ErrBackpressure
	case C.GM_OK:
		if data == nil && size != 0 {
			return nil, false, errors.New("missing worker response buffer")
		}
		return unsafe.Slice((*byte)(data), size), true, nil
	case C.GM_DISCONNECTED:
		return nil, false, nil
	case C.GM_SHM_FULL:
		return nil, false, r.rejectLoan()
	default:
		return nil, false, fmt.Errorf("loan worker response: IPC status %d", status)
	}
}

func (r *Request) Commit(code uint32) error {
	return responseStatus(C.gm_request_commit(r.handle, C.uint32_t(code)))
}

func (r *Request) Respond(code uint32, data []byte) error {
	status := C.gm_request_respond(r.handle, C.uint32_t(code), (*C.uint8_t)(unsafe.SliceData(data)), C.size_t(len(data)))
	if status == C.GM_SHM_FULL {
		return r.rejectLoan()
	}
	return responseStatus(status)
}

// A header-only rejection leaves the worker available for unrelated calls.
func (r *Request) rejectLoan() error {
	return responseStatus(C.gm_request_respond(r.handle, C.GM_REPLY_SHM_FULL, nil, 0))
}

func responseStatus(status C.int) error {
	if status == C.GM_AGAIN {
		return ErrBackpressure
	}
	if status == C.GM_DISCONNECTED {
		return ErrDisconnected
	}
	if status == C.GM_OK {
		return nil
	}
	return fmt.Errorf("send worker response: IPC status %d", status)
}

func (r *Request) Close() {
	C.gm_request_close(r.handle)
	r.handle = nil
	r.Data = nil
}
