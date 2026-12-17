package protobuf

import (
	"encoding/base64"
	"strings"
	"testing"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/proto"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protodesc"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/descriptorpb"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/dynamicpb"
)

func requestDescriptor(t *testing.T, params ...contract.Value) protoreflect.MessageDescriptor {
	t.Helper()
	schema, err := Schema([]contract.Signature{{Params: params, Result: params[0]}})
	if err != nil {
		t.Fatal(err)
	}
	data, err := base64.StdEncoding.DecodeString(schema)
	if err != nil {
		t.Fatal(err)
	}
	var descriptor descriptorpb.FileDescriptorProto
	if err := proto.Unmarshal(data, &descriptor); err != nil {
		t.Fatal(err)
	}
	file, err := protodesc.NewFile(&descriptor, nil)
	if err != nil {
		t.Fatal(err)
	}
	return file.Services().Get(0).Methods().Get(0).Input()
}

func TestUnknownScalar(t *testing.T) {
	slice := contract.Value{Kind: "slice", Element: &contract.Value{Kind: "unknown"}}
	_, err := Schema([]contract.Signature{{Result: slice}})
	if err == nil || !strings.Contains(err.Error(), "missing scalar mapping for \"unknown\"") {
		t.Fatalf("unexpected error: %v", err)
	}
}

func TestCollectionDescriptors(t *testing.T) {
	integer := contract.Value{Kind: "int32"}
	pointer := contract.Value{Kind: "pointer", Element: &integer}
	record := contract.Value{Kind: "struct", StructID: 1, Fields: []contract.Field{{Value: pointer}}}
	size := int64(2)
	msg := requestDescriptor(t,
		contract.Value{Kind: "array", Element: &integer, Length: &size},
		contract.Value{Kind: "slice", Element: &pointer},
		contract.Value{Kind: "map", Key: &contract.Value{Kind: "string"}, Element: &pointer},
		record, record,
	)
	fields := msg.Fields()
	if fields.Get(3).Message() != fields.Get(4).Message() {
		t.Fatal("repeated structs should share a descriptor")
	}
	array := fields.Get(0).Message().Fields().Get(0)
	if !array.IsList() || !array.IsPacked() || array.Kind() != protoreflect.Int32Kind {
		t.Fatal("fixed array encoding")
	}
	for _, i := range []int{1, 2} {
		entries := fields.Get(i).Message().Fields().Get(0)
		if !entries.IsList() || entries.Message() == nil {
			t.Fatal("missing entry wrapper")
		}
		members := entries.Message().Fields()
		if i == 2 && members.Get(1).Kind() != protoreflect.StringKind {
			t.Fatal("expected string key")
		}
		value := members.Get(0)
		entry := dynamicpb.NewMessage(entries.Message())
		if entry.Has(value) {
			t.Fatal("nil element was present")
		}
		entry.Set(value, protoreflect.ValueOfInt32(0))
		if !entry.Has(value) {
			t.Fatal("zero element was absent")
		}
	}
}

func TestMissingElement(t *testing.T) {
	for _, kind := range []string{"pointer", "array", "slice", "map"} {
		if _, err := Schema([]contract.Signature{{Result: contract.Value{Kind: kind}}}); err == nil {
			t.Fatal(kind)
		}
	}
}

func TestInvalidMapKey(t *testing.T) {
	for _, key := range []*contract.Value{nil, {Kind: "float32"}, {Kind: "text"}, {Kind: "pointer"}} {
		typ := contract.Value{Kind: "map", Key: key, Element: &contract.Value{Kind: "bool"}}
		if _, err := Schema([]contract.Signature{{Result: typ}}); err == nil {
			t.Fatalf("accepted key %v", key)
		}
	}
}

func TestReverseDescriptors(t *testing.T) {
	record := contract.Value{Kind: "struct", StructID: 1, Fields: []contract.Field{{Value: contract.Value{Kind: "int32"}}}}
	pair := contract.Value{Kind: "tuple", Fields: []contract.Field{{Value: record}, {Value: contract.Value{Kind: "string"}}}}
	msg := requestDescriptor(t, record,
		contract.Value{Kind: "iterator", Element: &record},
		contract.Value{Kind: "callback", Element: &pair},
		contract.Value{Kind: "callback"},
	)
	targets := msg.Fields().ByName("targets")
	if msg.Fields().Len() != 2 || !targets.IsList() || targets.Kind() != protoreflect.Uint64Kind || targets.Number() != 5 {
		t.Fatalf("unexpected request fields: %v", msg.Fields())
	}
	row := msg.Fields().Get(0).Message()
	item := msg.Messages().ByName("Reply1")
	values := msg.Messages().ByName("Reply2")
	if item.Fields().Len() != 1 || item.Fields().Get(0).Message() != row || values.Fields().Len() != 2 || values.Fields().Get(0).Message() != row || values.Fields().Get(1).Kind() != protoreflect.StringKind {
		t.Fatalf("unexpected reverse payloads: %v", msg.Messages())
	}
	outputs := msg.ParentFile().Services().Get(0).Methods().Get(0).Output()
	if outputs.Fields().Len() != 1 || outputs.Oneofs().Len() != 0 || outputs.Messages().ByName("Output3").Fields().Len() != 0 {
		t.Fatalf("unexpected callback request descriptors: %v", outputs)
	}
	if msg.Messages().ByName("Reply3") != nil {
		t.Fatal("void callback needs no reply descriptor")
	}
}
