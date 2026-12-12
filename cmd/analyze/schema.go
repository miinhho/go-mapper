package main

import (
	"encoding/base64"
	"fmt"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/descriptorpb"

	"github.com/miinhho/go-mapper/internal/contract"
)

type scalarRule struct {
	protobuf descriptorpb.FieldDescriptorProto_Type
	packed   bool
}

func scalar(kind string) (scalarRule, bool) {
	s, ok := contract.Lookup(kind)
	if !ok {
		return scalarRule{}, false
	}
	switch s.Family {
	case "boolean":
		return scalarRule{descriptorpb.FieldDescriptorProto_TYPE_BOOL, true}, true
	case "string":
		return scalarRule{descriptorpb.FieldDescriptorProto_TYPE_STRING, false}, true
	case "integer":
		if s.Unsigned {
			if s.Bits == 64 {
				return scalarRule{descriptorpb.FieldDescriptorProto_TYPE_UINT64, true}, true
			}
			return scalarRule{descriptorpb.FieldDescriptorProto_TYPE_UINT32, true}, true
		}
		if s.Bits == 64 {
			return scalarRule{descriptorpb.FieldDescriptorProto_TYPE_INT64, true}, true
		}
		return scalarRule{descriptorpb.FieldDescriptorProto_TYPE_INT32, true}, true
	case "float":
		if s.Bits == 64 {
			return scalarRule{descriptorpb.FieldDescriptorProto_TYPE_DOUBLE, true}, true
		}
		return scalarRule{descriptorpb.FieldDescriptorProto_TYPE_FLOAT, true}, true
	default:
		return scalarRule{}, false
	}
}

// makeSchema builds the descriptor consumed by both Connect implementations.
// Proto2 optional fields retain zero-value presence. The slice wrapper retains nil.
func makeSchema(functions []contract.Signature) (string, error) {
	file := &descriptorpb.FileDescriptorProto{
		Name:    proto.String("go_mapper.proto"),
		Package: proto.String("gomapper"),
		Syntax:  proto.String("proto2"),
	}
	service := &descriptorpb.ServiceDescriptorProto{Name: proto.String("Worker")}
	file.Service = []*descriptorpb.ServiceDescriptorProto{service}
	messages := make(structMessages)
	for i, fn := range functions {
		method := fmt.Sprintf("Call%d", i)
		request := &descriptorpb.DescriptorProto{Name: proto.String(method + "Request")}
		for index, value := range fn.Params {
			arg, err := messages.field(file, fmt.Sprintf("arg%d", index), int32(index+1), value)
			if err != nil {
				return "", err
			}
			request.Field = append(request.Field, arg)
		}
		response := &descriptorpb.DescriptorProto{Name: proto.String(method + "Response")}
		if fn.Result.Kind != "void" {
			result, err := messages.field(file, "value", 1, fn.Result)
			if err != nil {
				return "", err
			}
			response.Field = []*descriptorpb.FieldDescriptorProto{result}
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

type structMessages map[int]string

func (messages structMessages) field(file *descriptorpb.FileDescriptorProto, name string, number int32, value contract.Value) (*descriptorpb.FieldDescriptorProto, error) {
	result := &descriptorpb.FieldDescriptorProto{
		Name: proto.String(name), Number: proto.Int32(number),
		Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
	}
	if value.Kind == "pointer" {
		return messages.field(file, name, number, *value.Element)
	}
	if value.Kind == "bytes" {
		result.Type = descriptorpb.FieldDescriptorProto_TYPE_BYTES.Enum()
		return result, nil
	}
	if value.Kind != "slice" && value.Kind != "array" && value.Kind != "map" && value.Kind != "struct" {
		rule, ok := scalar(value.Kind)
		if !ok {
			return nil, fmt.Errorf("missing scalar mapping for %q", value.Kind)
		}
		result.Type = rule.protobuf.Enum()
		return result, nil
	}
	result.Type = descriptorpb.FieldDescriptorProto_TYPE_MESSAGE.Enum()
	if existing := messages[value.StructID]; existing != "" {
		result.TypeName = proto.String(existing)
		return result, nil
	}
	message := &descriptorpb.DescriptorProto{Name: proto.String(fmt.Sprintf("Value%d", len(file.MessageType)))}
	file.MessageType = append(file.MessageType, message)
	result.TypeName = proto.String(".gomapper." + message.GetName())
	if value.StructID != 0 {
		messages[value.StructID] = result.GetTypeName()
	}
	if value.Kind == "map" || ((value.Kind == "array" || value.Kind == "slice") && value.Element.Nullable()) {
		// Repeated protobuf fields cannot contain null. An entry message preserves presence.
		fields := []contract.Field{{Name: "value", Value: *value.Element}}
		if value.Kind == "map" {
			fields = append(fields, contract.Field{Name: "key", Value: contract.Value{Kind: "string"}})
		}
		entry, err := messages.field(file, "values", 1, contract.Value{Kind: "struct", Fields: fields})
		if err != nil {
			return nil, err
		}
		entry.Label = descriptorpb.FieldDescriptorProto_LABEL_REPEATED.Enum()
		message.Field = []*descriptorpb.FieldDescriptorProto{entry}
		return result, nil
	}
	if value.Kind == "slice" || value.Kind == "array" {
		list, err := messages.field(file, "values", 1, *value.Element)
		if err != nil {
			return nil, err
		}
		list.Label = descriptorpb.FieldDescriptorProto_LABEL_REPEATED.Enum()
		if rule, ok := scalar(value.Element.Kind); ok && rule.packed {
			list.Options = &descriptorpb.FieldOptions{Packed: proto.Bool(true)}
		}
		message.Field = []*descriptorpb.FieldDescriptorProto{list}
	}
	for index, member := range value.Fields {
		child, err := messages.field(file, fmt.Sprintf("field%d", index), int32(index+1), member.Value)
		if err != nil {
			return nil, err
		}
		message.Field = append(message.Field, child)
	}
	return result, nil
}
