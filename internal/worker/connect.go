package worker

import (
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"reflect"
	"time"
	"unicode/utf8"

	"connectrpc.com/connect/v2"
	"connectrpc.com/connect/v2/connecthttp"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protodesc"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/descriptorpb"
	"google.golang.org/protobuf/types/dynamicpb"

	"github.com/miinhho/go-mapper/internal/contract"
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
	if fn.Result.Kind == "void" {
		return stream.Send(output)
	}
	field := method.Output().Fields().Get(0)
	wire, err := encodeProto(fn.Result, reflect.ValueOf(value), field)
	if err != nil {
		return connect.NewError(connect.CodeInternal, "Go result: "+err.Error())
	}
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

func decodeProto(typ contract.Value, input protoreflect.Value, out reflect.Value) error {
	if !input.IsValid() {
		if typ.Nullable() {
			return nil
		}
		return fmt.Errorf("missing %s", typ.Kind)
	}
	switch typ.Kind {
	case "time":
		t, err := parseTime(input.String())
		if err != nil {
			return err
		}
		out.Set(reflect.ValueOf(t))
	case "int", "int8", "int16", "int32", "int64", "duration":
		return setInteger(out, input.Int())
	case "uint", "uint8", "uint16", "uint32", "uint64":
		if out.OverflowUint(input.Uint()) {
			return fmt.Errorf("%d is outside the range of %s", input.Uint(), out.Type())
		}
		out.SetUint(input.Uint())
	case "float32", "float64":
		out.SetFloat(input.Float())
	case "bool":
		out.SetBool(input.Bool())
	case "string":
		out.SetString(input.String())
	case "pointer":
		ptr := reflect.New(out.Type().Elem())
		if err := decodeProto(*typ.Element, input, ptr.Elem()); err != nil {
			return err
		}
		out.Set(ptr)
	case "bytes":
		out.SetBytes(append([]byte{}, input.Bytes()...))
	case "map", "slice", "array":
		return decodeCollection(typ, input.Message(), out)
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

func encodeProto(typ contract.Value, value reflect.Value, field protoreflect.FieldDescriptor) (protoreflect.Value, error) {
	if typ.Nullable() && value.IsNil() {
		return protoreflect.Value{}, nil
	}
	switch typ.Kind {
	case "pointer":
		return encodeProto(*typ.Element, value.Elem(), field)
	case "bytes":
		return protoreflect.ValueOfBytes(value.Bytes()), nil
	case "uint8", "uint16", "uint32":
		return protoreflect.ValueOfUint32(uint32(value.Uint())), nil
	case "uint", "uint64":
		return protoreflect.ValueOfUint64(value.Uint()), nil
	case "float32":
		return protoreflect.ValueOfFloat32(float32(value.Float())), nil
	case "float64":
		return protoreflect.ValueOfFloat64(value.Float()), nil
	case "int8", "int16", "int32":
		return protoreflect.ValueOfInt32(int32(value.Int())), nil
	case "time":
		return encodeTime(value.Interface().(time.Time))
	case "int", "int64", "duration":
		return protoreflect.ValueOfInt64(value.Int()), nil
	case "bool":
		return protoreflect.ValueOfBool(value.Bool()), nil
	case "string":
		text := value.String()
		if !utf8.ValidString(text) {
			return protoreflect.Value{}, fmt.Errorf("invalid UTF-8 string")
		}
		return protoreflect.ValueOfString(text), nil
	case "slice", "array", "map":
		return encodeCollection(typ, value, field)
	case "struct":
		message := dynamicpb.NewMessage(field.Message())
		fields := message.Descriptor().Fields()
		for i, member := range typ.Fields {
			field := fields.Get(i)
			wire, err := encodeProto(member.Value, value.FieldByName(member.GoName), field)
			if err != nil {
				return protoreflect.Value{}, fmt.Errorf("field %q: %w", member.Name, err)
			}
			if wire.IsValid() {
				message.Set(field, wire)
			}
		}
		return protoreflect.ValueOfMessage(message), nil
	default:
		panic("unknown wire type " + typ.Kind)
	}
}
