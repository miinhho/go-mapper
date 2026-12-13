package worker

import (
	"context"
	"errors"
	"fmt"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/dynamicpb"

	"github.com/miinhho/go-mapper/internal/binding"
	"github.com/miinhho/go-mapper/internal/protobuf"
)

type dispatcher struct {
	methods []*binding.Binding
	decode  proto.UnmarshalOptions
	encode  proto.MarshalOptions
}

func compile(functions []binding.Function, schema string) (*dispatcher, error) {
	service, err := protobuf.Service(schema)
	if err != nil {
		return nil, err
	}
	if service.Methods().Len() != len(functions) {
		return nil, errors.New("inconsistent worker service")
	}

	// Generated schemas use optional fields. Binding still validates presence
	// and Go argument types after decoding each request.
	optional := protobuf.OptionalOnly(service.ParentFile())
	d := &dispatcher{
		decode: proto.UnmarshalOptions{AllowPartial: optional},
		encode: proto.MarshalOptions{AllowPartial: optional},
	}
	for i, fn := range functions {
		method, err := fn.Compile(service.Methods().Get(i))
		if err != nil {
			return nil, fmt.Errorf("%s: %w", fn.Name, err)
		}
		d.methods = append(d.methods, method)
	}
	return d, nil
}

type call struct {
	method *binding.Binding
	input  *dynamicpb.Message
}

// Decode synchronously while the dispatcher still owns the native loan.
// dynamicpb copies byte fields, so user code can retain them after shutdown.
func (d *dispatcher) prepare(index uint32, data []byte) (call, error) {
	if uint64(index) >= uint64(len(d.methods)) {
		return call{}, errors.New("unknown worker method")
	}
	method := d.methods[index]
	input := method.NewRequest()
	if err := d.decode.Unmarshal(data, input); err != nil {
		return call{}, err
	}
	return call{method, input}, nil
}

type response struct {
	output *dynamicpb.Message
	size   int
	reason string
}

func failure(reason string, limit int) response {
	if len(reason) > limit {
		reason = "Go worker error exceeds payload limit"
	}
	return response{reason: reason}
}

func (d *dispatcher) invoke(ctx context.Context, c call, limit int) (reply response) {
	defer func() {
		if recover() != nil {
			reply = failure("Go function panicked", limit)
		}
	}()
	output, err := c.method.Invoke(ctx, c.input)
	if err != nil {
		return failure(err.Error(), limit)
	}

	size := d.encode.Size(output)
	if size > limit {
		return failure("response exceeds protobuf size limit", limit)
	}
	return response{output: output, size: size}
}

type responder interface {
	Loan(int) ([]byte, bool, error)
	Commit(uint32) error
	Respond(uint32, []byte) error
}

// Only the dispatcher borrows writable IPC memory. A failed marshal must
// discard its unfinished loan rather than publishing uninitialized bytes.
func (r response) send(req responder, options proto.MarshalOptions) error {
	if r.output == nil {
		return req.Respond(1, []byte(r.reason))
	}
	dst, connected, err := req.Loan(r.size)
	if err != nil || !connected {
		return err
	}
	if err := r.marshal(options, dst); err != nil {
		return req.Respond(1, []byte(err.Error()))
	}
	return req.Commit(0)
}

func (r response) marshal(options proto.MarshalOptions, dst []byte) (err error) {
	defer func() {
		if recover() != nil {
			err = errors.New("response encoding panicked")
		}
	}()
	if len(dst) != r.size {
		return errors.New("invalid response loan size")
	}
	options.UseCachedSize = true
	data, err := options.MarshalAppend(dst[:0:r.size], r.output)
	if err != nil {
		return err
	}
	if len(data) != r.size || (r.size > 0 && &data[0] != &dst[0]) {
		return errors.New("response changed size or escaped its loan")
	}
	return nil
}
