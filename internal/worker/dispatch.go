package worker

import (
	"context"
	"errors"
	"fmt"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/dynamicpb"

	"github.com/miinhho/go-mapper/internal/binding"
	"github.com/miinhho/go-mapper/internal/ipc"
	"github.com/miinhho/go-mapper/internal/protobuf"
)

type dispatcher struct {
	exchange binding.Exchange
	pump     func()
	methods  []*binding.Binding
	decode   proto.UnmarshalOptions
	encode   proto.MarshalOptions
}

// The bus admits work before payload allocation. Leave room for its header
// so the serialized payload can be published without another full copy.
func reverseExchange(bus *ipc.Bus) binding.Exchange {
	return func(ctx context.Context, kind byte, target, ref uint64, msg proto.Message) (byte, []byte, error) {
		if msg == nil {
			return bus.Exchange(ctx, kind, target, ref, nil)
		}
		encode := func(header int) ([]byte, error) {
			size := proto.Size(msg)
			if size > ipc.MaxPayload-header {
				return nil, errors.New("callback payload too large")
			}
			return (proto.MarshalOptions{UseCachedSize: true}).MarshalAppend(make([]byte, header, header+size), msg)
		}
		if kind == binding.InvalidListenerResult {
			return bus.Report(ctx, kind, target, encode)
		}
		return bus.Exchange(ctx, kind, target, ref, encode)
	}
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
	output, err := c.method.Invoke(ctx, c.input, d.exchange)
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

func (r response) sendFrame(req responder, options proto.MarshalOptions) (bool, error) {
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
	err = req.Commit(0)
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
