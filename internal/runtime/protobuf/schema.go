package protobuf

import (
	"encoding/base64"
	"fmt"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/proto"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protodesc"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoregistry"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/descriptorpb"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/known/structpb"
)

// Schema builds the descriptor consumed by the TypeScript client and Go worker.
// Proto2 optional fields retain zero-value presence. The slice wrapper retains nil.
func Schema(functions []contract.Signature) (string, error) {
	file := &descriptorpb.FileDescriptorProto{
		Name:    proto.String("go_mapper.proto"),
		Package: proto.String("gomapper"),
		Syntax:  proto.String("proto2"),
	}
	service := &descriptorpb.ServiceDescriptorProto{Name: proto.String("Worker")}
	file.Service = []*descriptorpb.ServiceDescriptorProto{service}
	messages := structMessages{shared: make(map[int]string), active: make(map[int]string)}
	for i, fn := range functions {
		method := fmt.Sprintf("Call%d", i)
		request := &descriptorpb.DescriptorProto{Name: proto.String(method + "Request")}
		response := &descriptorpb.DescriptorProto{Name: proto.String(method + "Response")}
		// Target IDs select operations. Their parameter positions also identify
		// the argument and reply descriptors, including for zero-argument calls.
		for index, value := range fn.Params {
			if value.Kind == "callback" || value.Kind == "iterator" {
				if value.Kind == "callback" {
					if err := messages.payload(file, response, "Output", index, value.Fields); err != nil {
						return "", err
					}
				}
				if value.Element != nil {
					fields := []contract.Field{{Value: *value.Element}}
					if value.Element.Kind == "tuple" {
						fields = value.Element.Fields
					}
					if err := messages.payload(file, request, "Reply", index, fields); err != nil {
						return "", err
					}
				}
				continue
			}
			arg, err := messages.field(file, fmt.Sprintf("arg%d", index), int32(index+1), value)
			if err != nil {
				return "", err
			}
			request.Field = append(request.Field, arg)
		}
		if fn.Iterator != nil {
			if err := messages.payload(file, response, "Output", len(fn.Params), []contract.Field{{Value: *fn.Iterator}}); err != nil {
				return "", err
			}
		}
		if len(request.NestedType)+len(response.NestedType) > 0 {
			request.Field = append(request.Field, &descriptorpb.FieldDescriptorProto{
				Name: proto.String("targets"), Number: proto.Int32(int32(len(fn.Params) + 1)),
				Type:  descriptorpb.FieldDescriptorProto_TYPE_UINT64.Enum(),
				Label: descriptorpb.FieldDescriptorProto_LABEL_REPEATED.Enum(),
			})
		}
		if fn.Result.Kind != "void" {
			value := fn.Result
			if value.Kind == "tuple" {
				// Keep one response field, with presence tracked separately for each slot.
				value.Kind = "struct"
			}
			result, err := messages.field(file, "value", 1, value)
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

// Service links the serialized descriptor once when the worker starts.
func Service(schema string) (protoreflect.ServiceDescriptor, error) {
	wire, err := base64.StdEncoding.DecodeString(schema)
	if err != nil {
		return nil, err
	}
	var descriptor descriptorpb.FileDescriptorProto
	if err := proto.Unmarshal(wire, &descriptor); err != nil {
		return nil, err
	}
	// Only resolve the data types used in dynamic fields. Packages linked by
	// the user's Go program must not change which imports the worker accepts.
	var imports protoregistry.Files
	if len(descriptor.Dependency) != 0 {
		if err := imports.RegisterFile(structpb.File_google_protobuf_struct_proto); err != nil {
			return nil, err
		}
	}
	file, err := protodesc.NewFile(&descriptor, &imports)
	if err != nil {
		return nil, err
	}
	if file.Services().Len() != 1 {
		return nil, fmt.Errorf("expected one worker service")
	}
	return file.Services().Get(0), nil
}

// OptionalOnly reports whether every reachable message has no required fields.
// google.protobuf.Value and its children are proto3 messages.
func OptionalOnly(file protoreflect.FileDescriptor) bool {
	for i := range file.Imports().Len() {
		if file.Imports().Get(i).FileDescriptor != structpb.File_google_protobuf_struct_proto {
			return false
		}
	}
	return optionalMessages(file.Messages())
}

func optionalMessages(messages protoreflect.MessageDescriptors) bool {
	for i := range messages.Len() {
		m := messages.Get(i)
		if m.RequiredNumbers().Len() != 0 || m.ExtensionRanges().Len() != 0 || !optionalMessages(m.Messages()) {
			return false
		}
	}
	return true
}

type structMessages struct {
	shared map[int]string
	active map[int]string
}

func (messages structMessages) field(file *descriptorpb.FileDescriptorProto, name string, number int32, value contract.Value) (*descriptorpb.FieldDescriptorProto, error) {
	result := &descriptorpb.FieldDescriptorProto{
		Name: proto.String(name), Number: proto.Int32(number),
		Label: descriptorpb.FieldDescriptorProto_LABEL_OPTIONAL.Enum(),
	}
	switch value.Kind {
	case "ref":
		target := messages.active[value.Ref]
		if target == "" {
			return nil, fmt.Errorf("unknown struct reference %d", value.Ref)
		}
		result.Type = descriptorpb.FieldDescriptorProto_TYPE_MESSAGE.Enum()
		result.TypeName = proto.String(target)
		return result, nil
	case "dynamic":
		if len(file.Dependency) == 0 {
			file.Dependency = []string{structpb.File_google_protobuf_struct_proto.Path()}
		}
		result.Type = descriptorpb.FieldDescriptorProto_TYPE_MESSAGE.Enum()
		result.TypeName = proto.String(".google.protobuf.Value")
		return result, nil
	case "pointer", "map", "slice", "array":
		if value.Element == nil {
			return nil, fmt.Errorf("missing %s element", value.Kind)
		}
	}
	if value.Kind == "pointer" {
		return messages.field(file, name, number, *value.Element)
	}
	if value.Kind != "slice" && value.Kind != "array" && value.Kind != "map" && value.Kind != "struct" {
		kind, ok := ScalarKind(value.Kind)
		if !ok {
			return nil, fmt.Errorf("missing scalar mapping for %q", value.Kind)
		}
		result.Type = descriptorpb.FieldDescriptorProto_Type(kind).Enum()
		return result, nil
	}
	result.Type = descriptorpb.FieldDescriptorProto_TYPE_MESSAGE.Enum()
	if existing := messages.shared[value.StructID]; existing != "" {
		result.TypeName = proto.String(existing)
		return result, nil
	}
	message := &descriptorpb.DescriptorProto{Name: proto.String(fmt.Sprintf("Value%d", len(file.MessageType)))}
	file.MessageType = append(file.MessageType, message)
	result.TypeName = proto.String(".gomapper." + message.GetName())
	if value.Kind == "struct" && value.Ref != 0 {
		messages.active[value.Ref] = result.GetTypeName()
		defer delete(messages.active, value.Ref)
	}
	if value.StructID != 0 {
		messages.shared[value.StructID] = result.GetTypeName()
	}
	if value.Kind == "map" || ((value.Kind == "array" || value.Kind == "slice") && value.Element.Nullable()) {
		// Repeated protobuf fields cannot contain null. An entry message preserves presence.
		fields := []contract.Field{{Name: "value", Value: *value.Element}}
		if value.Kind == "map" {
			if !value.Key.IsMapKey() {
				return nil, fmt.Errorf("missing or unsupported map key")
			}
			fields = append(fields, contract.Field{Name: "key", Value: *value.Key})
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
		if kind, ok := ScalarKind(value.Element.Kind); ok && kind != protoreflect.StringKind && kind != protoreflect.BytesKind {
			list.Options = &descriptorpb.FieldOptions{Packed: proto.Bool(true)}
		}
		message.Field = []*descriptorpb.FieldDescriptorProto{list}
	}
	return result, messages.addFields(file, message, value.Fields)
}

func (messages structMessages) payload(file *descriptorpb.FileDescriptorProto, parent *descriptorpb.DescriptorProto, prefix string, index int, fields []contract.Field) error {
	payload := &descriptorpb.DescriptorProto{Name: proto.String(fmt.Sprintf("%s%d", prefix, index))}
	parent.NestedType = append(parent.NestedType, payload)
	return messages.addFields(file, payload, fields)
}

func (messages structMessages) addFields(file *descriptorpb.FileDescriptorProto, message *descriptorpb.DescriptorProto, fields []contract.Field) error {
	for index, member := range fields {
		child, err := messages.field(file, fmt.Sprintf("field%d", index), int32(index+1), member.Value)
		if err != nil {
			return err
		}
		message.Field = append(message.Field, child)
	}
	return nil
}
