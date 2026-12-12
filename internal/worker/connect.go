package worker

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"reflect"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protodesc"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/descriptorpb"
	"google.golang.org/protobuf/types/dynamicpb"

	"github.com/miinhho/go-mapper/internal/codec"
)

func mountConnect(router *http.ServeMux, functions []Function, schema string) error {
	wire, err := base64.StdEncoding.DecodeString(schema)
	if err != nil {
		return err
	}
	var descriptor descriptorpb.FileDescriptorProto
	if err := proto.Unmarshal(wire, &descriptor); err != nil {
		return err
	}
	file, err := protodesc.NewFile(&descriptor, nil)
	if err != nil {
		return err
	}
	if file.Services().Len() != 1 || file.Services().Get(0).Methods().Len() != len(functions) {
		return fmt.Errorf("inconsistent worker service")
	}
	service := file.Services().Get(0)
	server := connect.NewServer()
	for i, fn := range functions {
		method := service.Methods().Get(i)
		compiled, err := compileMethod(fn, method)
		if err != nil {
			return fmt.Errorf("%s: %w", fn.Name, err)
		}
		server.Register(connect.Method{
			Spec: connect.Spec{
				Procedure: "/" + string(service.FullName()) + "/" + string(method.Name()),
				Schema:    method,
			},
			Handler: func(_ context.Context, _ connect.Spec, stream connect.ServerStream) error {
				return serveConnect(fn, method, compiled, stream)
			},
		})
	}
	connecthttp.Mount(router, server, connecthttp.WithCompressors(), connecthttp.WithReadMaxBytes(maxPayload))
	return nil
}

type methodCodecs struct {
	params []codec.Codec
	result *codec.Codec
}

func compileMethod(fn Function, method protoreflect.MethodDescriptor) (methodCodecs, error) {
	input := method.Input().Fields()
	output := method.Output().Fields()
	if input.Len() != len(fn.Params) || input.Len() != len(fn.params) {
		return methodCodecs{}, fmt.Errorf("inconsistent parameter count")
	}
	compiled := methodCodecs{params: make([]codec.Codec, input.Len())}
	for i, param := range fn.Params {
		c, err := codec.Compile(param, fn.params[i], input.Get(i))
		if err != nil {
			return methodCodecs{}, fmt.Errorf("parameter %d: %w", i+1, err)
		}
		compiled.params[i] = c
	}
	if fn.Result.Kind != "void" {
		if output.Len() != 1 || fn.target.Type().NumOut() == 0 {
			return methodCodecs{}, fmt.Errorf("missing result")
		}
		result, err := codec.Compile(fn.Result, fn.target.Type().Out(0), output.Get(0))
		if err != nil {
			return methodCodecs{}, fmt.Errorf("result: %w", err)
		}
		compiled.result = &result
	}
	return compiled, nil
}

func serveConnect(fn Function, method protoreflect.MethodDescriptor, compiled methodCodecs, stream connect.ServerStream) error {
	input := dynamicpb.NewMessage(method.Input())
	if err := stream.Receive(input); err != nil {
		return err
	}
	args := make([]reflect.Value, len(compiled.params))
	for i, param := range compiled.params {
		value, err := param.Decode(input)
		if err != nil {
			return connect.NewError(connect.CodeInvalidArgument, fmt.Sprintf("argument %d: %s", i+1, err))
		}
		args[i] = value
	}
	value, err := fn.call(args)
	if err != nil {
		return connect.NewError(connect.CodeFailedPrecondition, err.Error())
	}
	output := dynamicpb.NewMessage(method.Output())
	if compiled.result != nil {
		if err := compiled.result.Encode(output, reflect.ValueOf(value)); err != nil {
			return connect.NewError(connect.CodeInternal, "Go result: "+err.Error())
		}
	}
	return stream.Send(output)
}
