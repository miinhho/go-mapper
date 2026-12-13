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
	"unsafe"
)

const (
	MaxActive = C.GM_MAX_ACTIVE
	// MaxPayload is the protobuf wire limit, independent of shared-memory capacity.
	MaxPayload = C.GM_MAX_PAYLOAD
)

type Server struct {
	handle *C.gm_server
}

func Open(name string) (*Server, error) {
	if name == "" || strings.IndexByte(name, 0) >= 0 {
		return nil, errors.New("invalid worker service name")
	}
	key := C.CString(name)
	defer C.free(unsafe.Pointer(key))

	var handle *C.gm_server
	if status := C.gm_server_open(key, &handle); status != C.GM_OK {
		return nil, fmt.Errorf("open worker service: IPC status %d", status)
	}
	return &Server{handle}, nil
}

func (s *Server) Close() {
	C.gm_server_close(s.handle)
	s.handle = nil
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

func (r *Request) Respond(code uint32, data []byte) error {
	status := C.gm_request_respond(r.handle, C.uint32_t(code), (*C.uint8_t)(unsafe.SliceData(data)), C.size_t(len(data)))
	// A caller can abandon the request while its Go function is running.
	if status == C.GM_OK || status == C.GM_DISCONNECTED {
		return nil
	}
	return fmt.Errorf("send worker response: IPC status %d", status)
}

func (r *Request) Close() {
	C.gm_request_close(r.handle)
	r.handle = nil
	r.Data = nil
}
