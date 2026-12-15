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

// Package keeps each descriptor in its own namespace. The position in the
// concatenated function table is the only identifier sent over IPC.
type Package struct {
	Path      string
	Functions []binding.Function
	Schema    string
}

func compile(packages ...Package) (*dispatcher, error) {
	d := &dispatcher{}
	optional := true
	for _, pkg := range packages {
		service, err := protobuf.Service(pkg.Schema)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", pkg.Path, err)
		}
		if service.Methods().Len() != len(pkg.Functions) {
			return nil, fmt.Errorf("%s: inconsistent worker service", pkg.Path)
		}
		optional = optional && protobuf.OptionalOnly(service.ParentFile())
		for i, fn := range pkg.Functions {
			method, err := fn.Compile(service.Methods().Get(i))
			if err != nil {
				return nil, fmt.Errorf("%s.%s: %w", pkg.Path, fn.Name, err)
			}
			d.methods = append(d.methods, method)
		}
	}
	// Only skip required-field scans if every registered schema permits it.
	d.decode.AllowPartial = optional
	d.encode.AllowPartial = optional
	return d, nil
}

type call struct {
	method *binding.Binding
	input  *dynamicpb.Message
	emit   func(*dynamicpb.Message) error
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
	return call{method: method, input: input}, nil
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
	var output *dynamicpb.Message
	var err error
	if c.method.Streaming() {
		output, err = c.method.InvokeStream(ctx, c.input, c.emit)
	} else {
		output, err = c.method.Invoke(ctx, c.input)
	}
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

// A failed loan or encoding may have already sent a terminal error. In
// either case the producer must stop even when the send itself succeeded.
func (r response) sendFrame(req responder, options proto.MarshalOptions, code uint32) (bool, error) {
	if r.output == nil {
		return false, req.Respond(1, []byte(r.reason))
	}
	dst, connected, err := req.Loan(r.size)
	if err != nil || !connected {
		return false, err
	}
	if err := r.marshal(options, dst); err != nil {
		return false, req.Respond(1, []byte(err.Error()))
	}
	err = req.Commit(code)
	return err == nil, err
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
