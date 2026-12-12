//go:build gomapper_connect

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

	"github.com/miinhho/go-mapper/internal/bridge"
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
	service := file.Services().Get(0)
	server := connect.NewServer()
	for i, fn := range functions {
		method := service.Methods().Get(i)
		server.Register(connect.Method{
			Spec: connect.Spec{
				Procedure: "/" + string(service.FullName()) + "/" + string(method.Name()),
				Schema:    method,
			},
			Handler: func(_ context.Context, _ connect.Spec, stream connect.ServerStream) error {
				return serveConnect(fn, method, stream)
			},
		})
	}
	connecthttp.Mount(router, server, connecthttp.WithCompressors(), connecthttp.WithReadMaxBytes(maxPayload))
	return nil
}

func serveConnect(fn Function, method protoreflect.MethodDescriptor, stream connect.ServerStream) error {
	input := dynamicpb.NewMessage(method.Input())
	if err := stream.Receive(input); err != nil {
		return err
	}
	fields := method.Input().Fields()
	args := make([]reflect.Value, len(fn.Params))
	for i, typ := range fn.Params {
		args[i] = reflect.New(fn.params[i]).Elem()
		if err := decodeProto(typ, protoField(input, fields.Get(i)), args[i]); err != nil {
			return connect.NewError(connect.CodeInvalidArgument, fmt.Sprintf("argument %d: %s", i+1, err))
		}
	}
	value, err := fn.call(args)
	if err != nil {
		return connect.NewError(connect.CodeFailedPrecondition, err.Error())
	}
	output := dynamicpb.NewMessage(method.Output())
	field := method.Output().Fields().Get(0)
	wire := encodeProto(fn.Result, reflect.ValueOf(value), field)
	if wire.IsValid() {
		output.Set(field, wire)
	}
	return stream.Send(output)
}

func protoField(message protoreflect.Message, field protoreflect.FieldDescriptor) protoreflect.Value {
	if !message.Has(field) {
		return protoreflect.Value{}
	}
	return message.Get(field)
}

func decodeProto(typ bridge.Value, input protoreflect.Value, out reflect.Value) error {
	if !input.IsValid() {
		if typ.Kind == "slice" {
			return nil
		}
		return fmt.Errorf("missing %s", typ.Kind)
	}
	switch typ.Kind {
	case "int", "int32", "int64":
		return setInteger(out, input.Int())
	case "bool":
		out.SetBool(input.Bool())
	case "string":
		out.SetString(input.String())
	case "slice":
		wrapper := input.Message()
		list := wrapper.Get(wrapper.Descriptor().Fields().Get(0)).List()
		out.Set(reflect.MakeSlice(out.Type(), list.Len(), list.Len()))
		for i := range list.Len() {
			if err := decodeProto(*typ.Element, list.Get(i), out.Index(i)); err != nil {
				return fmt.Errorf("slice element %d: %w", i, err)
			}
		}
	case "struct":
		object := input.Message()
		fields := object.Descriptor().Fields()
		for i, field := range typ.Fields {
			if err := decodeProto(field.Value, protoField(object, fields.Get(i)), out.FieldByName(field.GoName)); err != nil {
				return fmt.Errorf("field %q: %w", field.Name, err)
			}
		}
	default:
		return fmt.Errorf("unknown wire type %s", typ.Kind)
	}
	return nil
}

func encodeProto(typ bridge.Value, value reflect.Value, field protoreflect.FieldDescriptor) protoreflect.Value {
	switch typ.Kind {
	case "int32":
		return protoreflect.ValueOfInt32(int32(value.Int()))
	case "int", "int64":
		return protoreflect.ValueOfInt64(value.Int())
	case "bool":
		return protoreflect.ValueOfBool(value.Bool())
	case "string":
		return protoreflect.ValueOfString(value.String())
	case "slice":
		if value.IsNil() {
			return protoreflect.Value{}
		}
		wrapper := dynamicpb.NewMessage(field.Message())
		items := wrapper.Descriptor().Fields().Get(0)
		list := wrapper.Mutable(items).List()
		for i := range value.Len() {
			list.Append(encodeProto(*typ.Element, value.Index(i), items))
		}
		return protoreflect.ValueOfMessage(wrapper)
	case "struct":
		message := dynamicpb.NewMessage(field.Message())
		fields := message.Descriptor().Fields()
		for i, member := range typ.Fields {
			field := fields.Get(i)
			wire := encodeProto(member.Value, value.FieldByName(member.GoName), field)
			if wire.IsValid() {
				message.Set(field, wire)
			}
		}
		return protoreflect.ValueOfMessage(message)
	default:
		panic("unknown wire type " + typ.Kind)
	}
}
