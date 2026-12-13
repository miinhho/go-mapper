package worker

import (
	"context"
	"fmt"
	"net/http"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	"connectrpc.com/connect/v2/connectproto"

	"github.com/miinhho/go-mapper/internal/binding"
	"github.com/miinhho/go-mapper/internal/protobuf"
)

// MountConnect registers the compiled worker methods on router.
func MountConnect(router *http.ServeMux, functions []binding.Function, schema string) error {
	service, err := protobuf.Service(schema)
	if err != nil {
		return err
	}
	if service.Methods().Len() != len(functions) {
		return fmt.Errorf("inconsistent worker service")
	}
	server := connect.NewServer()
	for i, fn := range functions {
		method := service.Methods().Get(i)
		compiled, err := fn.Compile(method)
		if err != nil {
			return fmt.Errorf("%s: %w", fn.Name, err)
		}
		server.Register(connect.Method{
			Spec: connect.Spec{
				Procedure: "/" + string(service.FullName()) + "/" + string(method.Name()),
				Schema:    method,
			},
			Handler: func(ctx context.Context, _ connect.Spec, stream connect.ServerStream) error {
				return serveConnect(ctx, compiled, stream)
			},
		})
	}
	connecthttp.Mount(router, server,
		connecthttp.WithCodecs(binaryCodec(protobuf.OptionalOnly(service.ParentFile())), connectproto.NewJSONCodec()),
		connecthttp.WithCompressors(), connecthttp.WithReadMaxBytes(maxPayload))
	return nil
}

// Generated workers use optional and repeated fields. Prove this once at
// mount time to avoid recursively checking every request and response for
// required fields. Binding still checks Go argument presence and types.
func binaryCodec(optionalOnly bool) *connectproto.BinaryCodec {
	c := connectproto.NewBinaryCodec()
	if optionalOnly {
		c.UnmarshalOptions.AllowPartial = true
		c.MarshalOptions.AllowPartial = true
	}
	return c
}

func serveConnect(ctx context.Context, fn *binding.Binding, stream connect.ServerStream) (err error) {
	input := fn.NewRequest()
	if err := stream.Receive(input); err != nil {
		return err
	}
	// Isolate a panic to this call. A dropped HTTP connection would make
	// the client discard the worker and interrupt unrelated requests.
	defer func() {
		if recover() != nil {
			err = connect.NewError(connect.CodeInternal, "Go function panicked")
		}
	}()

	output, err := fn.Invoke(ctx, input)
	if err != nil {
		code := connect.CodeFailedPrecondition
		switch err.(type) {
		case binding.ArgumentError:
			code = connect.CodeInvalidArgument
		case binding.ResultError:
			code = connect.CodeInternal
		}
		return connect.NewError(code, err.Error())
	}
	return stream.Send(output)
}
