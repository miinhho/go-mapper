// Package protocol defines reverse operations shared by Go bindings and IPC.
// The TypeScript router uses the same little-endian wire layout.
package protocol

import (
	"context"
	"encoding/binary"
	"errors"

	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/proto"
)

type Kind byte

const (
	Invoke                Kind = 1
	Next                  Kind = 2
	CloseIterator         Kind = 3
	YieldItem             Kind = 4
	InvokeWithError       Kind = 5
	NextWithError         Kind = 6
	InvalidListenerResult Kind = 7
)

type Status byte

const (
	OK         Status = 0
	UserError  Status = 1
	End        Status = 2
	FatalError Status = 3
)

// IDs must round-trip through JavaScript numbers. The high safe bit in a
// target separates listener registrations from call-scoped callbacks.
type Target uint64

const (
	maxID              = 1<<53 - 1
	ListenerBit Target = 1 << 52
)

func (t Target) Listener() bool { return t&ListenerBit != 0 }

func (t Target) Valid(kind Kind) bool {
	if t == 0 || t > maxID {
		return false
	}
	switch kind {
	case Invoke, InvokeWithError:
		return true
	case Next, NextWithError, CloseIterator, YieldItem:
		return !t.Listener()
	case InvalidListenerResult:
		return t.Listener()
	default:
		return false
	}
}

type Operation struct {
	Kind      Kind
	Target    Target
	Iteration uint64
	Payload   proto.Message
}

type Reply struct {
	Status Status
	Data   []byte
}

type Exchange func(context.Context, Operation) (Reply, error)

// Encode reserves the header and marshals into the same allocation. The
// caller must first obtain capacity for the pending operation.
func (op Operation) Encode(id uint64, limit int) ([]byte, error) {
	const header = 24
	if id == 0 || id > maxID || !op.Target.Valid(op.Kind) || op.Iteration > maxID {
		return nil, errors.New("invalid callback operation")
	}
	size := proto.Size(op.Payload)
	if size > limit-header {
		return nil, errors.New("callback payload too large")
	}
	frame := make([]byte, header, header+size)
	binary.LittleEndian.PutUint64(frame, id|uint64(op.Kind)<<56)
	binary.LittleEndian.PutUint64(frame[8:], uint64(op.Target))
	binary.LittleEndian.PutUint64(frame[16:], op.Iteration)
	if op.Payload == nil {
		return frame, nil
	}
	return (proto.MarshalOptions{UseCachedSize: true}).MarshalAppend(frame, op.Payload)
}

// DecodeReply borrows the frame. Copy Data before releasing the native loan
// if the operation is still pending.
func DecodeReply(frame []byte) (uint64, Reply, error) {
	if len(frame) < 8 {
		return 0, Reply{}, errors.New("short callback reply")
	}
	id := binary.LittleEndian.Uint64(frame) & (1<<56 - 1)
	status := Status(frame[7])
	if id == 0 || id > maxID || status > FatalError {
		return 0, Reply{}, errors.New("invalid callback reply")
	}
	return id, Reply{Status: status, Data: frame[8:]}, nil
}
