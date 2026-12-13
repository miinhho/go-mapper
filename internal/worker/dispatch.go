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
	code uint32
	data []byte
}

func failure(reason string, limit int) response {
	if len(reason) > limit {
		reason = "Go worker error exceeds payload limit"
	}
	return response{1, []byte(reason)}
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

	options := d.encode
	if options.Size(output) > limit {
		return failure("response exceeds protobuf size limit", limit)
	}
	options.UseCachedSize = true
	data, err := options.Marshal(output)
	if err != nil {
		return failure(err.Error(), limit)
	}
	return response{data: data}
}
