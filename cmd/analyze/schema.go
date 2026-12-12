package main

import (
	"encoding/base64"
	"fmt"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/descriptorpb"

	"github.com/miinhho/go-mapper/internal/bridge"
)

// makeSchema builds the descriptor consumed by both Connect implementations.
// Proto2 optional fields retain zero-value presence. The slice wrapper retains nil.
func makeSchema(functions []bridge.Signature) (string, error) {
	file := &descriptorpb.FileDescriptorProto{
		Name:    proto.String("go_mapper.proto"),
		Package: proto.String("gomapper"),
		Syntax:  proto.String("proto2"),
	}
	service := &descriptorpb.ServiceDescriptorProto{Name: proto.String("Worker")}
	file.Service = []*descriptorpb.ServiceDescriptorProto{service}
	for i, fn := range functions {
		method := fmt.Sprintf("Call%d", i)
		request := &descriptorpb.DescriptorProto{Name: proto.String(method + "Request")}
		for index, value := range fn.Params {
			request.Field = append(request.Field, field(file, fmt.Sprintf("arg%d", index), int32(index+1), value))
		}
		response := &descriptorpb.DescriptorProto{
			Name: proto.String(method + "Response"), Field: []*descriptorpb.FieldDescriptorProto{field(file, "value", 1, fn.Result)},
		}
		file.MessageType = append(file.MessageType, request, response)
		service.Method = append(service.Method, &descriptorpb.MethodDescriptorProto{
			Name:       proto.String(method),
			InputType:  proto.String(".gomapper." + request.GetName()),
			OutputType: proto.String(".gomapper." + response.GetName()),
		})
	}
	wire, err := proto.Marshal(file)
	return base64.StdEncoding.EncodeToString(wire), err
}

func field(file *descriptorpb.FileDescriptorProto, name string, number int32, value bridge.Value) *descriptorpb.FieldDescriptorProto {
	kinds := map[string]descriptorpb.FieldDescriptorProto_Type{
		"bool":   descriptorpb.FieldDescriptorProto_TYPE_BOOL,
		"int":    descriptorpb.FieldDescriptorProto_TYPE_INT64,
		"int32":  descriptorpb.FieldDescriptorProto_TYPE_INT32,
		"int64":  descriptorpb.FieldDescriptorProto_TYPE_INT64,
		"string": descriptorpb.FieldDescriptorProto_TYPE_STRING,
		"slice":  descriptorpb.FieldDescriptorProto_TYPE_MESSAGE,
		"struct": descriptorpb.FieldDescriptorProto_TYPE_MESSAGE,
	}
	result := &descriptorpb.FieldDescriptorProto{
		Name: proto.String(name), Number: proto.Int32(number),
		Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(), Type: kinds[value.Kind].Enum(),
	}
	if value.Kind != "slice" && value.Kind != "struct" {
		return result
	}
	message := &descriptorpb.DescriptorProto{Name: proto.String(fmt.Sprintf("Value%d", len(file.MessageType)))}
	file.MessageType = append(file.MessageType, message)
	result.TypeName = proto.String(".gomapper." + message.GetName())
	if value.Kind == "slice" {
		list := field(file, "values", 1, *value.Element)
		list.Label = descriptorpb.FieldDescriptorProto_LABEL_REPEATED.Enum()
		switch value.Element.Kind {
		case "int", "int32", "int64", "bool":
			list.Options = &descriptorpb.FieldOptions{Packed: proto.Bool(true)}
		}
		message.Field = []*descriptorpb.FieldDescriptorProto{list}
	}
	for index, member := range value.Fields {
		message.Field = append(message.Field, field(file, fmt.Sprintf("field%d", index), int32(index+1), member.Value))
	}
	return result
}
