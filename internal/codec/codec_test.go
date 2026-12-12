package codec

import (
	"encoding/base64"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protodesc"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/descriptorpb"
	"google.golang.org/protobuf/types/dynamicpb"

	"github.com/miinhho/go-mapper/internal/contract"
	"github.com/miinhho/go-mapper/internal/protobuf"
)

func fieldFor(t *testing.T, typ contract.Value) protoreflect.FieldDescriptor {
	t.Helper()
	schema, err := protobuf.Schema([]contract.Signature{{Params: []contract.Value{typ}, Result: contract.Value{Kind: "void"}}})
	if err != nil {
		t.Fatal(err)
	}
	bytes, err := base64.StdEncoding.DecodeString(schema)
	if err != nil {
		t.Fatal(err)
	}
	var file descriptorpb.FileDescriptorProto
	if err := proto.Unmarshal(bytes, &file); err != nil {
		t.Fatal(err)
	}
	desc, err := protodesc.NewFile(&file, nil)
	if err != nil {
		t.Fatal(err)
	}
	return desc.Services().Get(0).Methods().Get(0).Input().Fields().Get(0)
}

func TestSharedCodec(t *testing.T) {
	type count uint8
	type record struct {
		_    bool
		Rows map[string][]*count
		Data [2][]byte
	}
	pointer := contract.Value{Kind: "pointer", Element: &contract.Value{Kind: "uint8"}}
	rows := contract.Value{Kind: "slice", Element: &pointer}
	typ := contract.Value{Kind: "struct", Fields: []contract.Field{
		{Name: "rows", GoName: "Rows", Value: contract.Value{Kind: "map", Element: &rows}},
		{Name: "data", GoName: "Data", Value: contract.Value{Kind: "array", Element: &contract.Value{Kind: "bytes"}}},
	}}
	field := fieldFor(t, typ)
	c, err := Compile(typ, reflect.TypeFor[record](), field)
	if err != nil {
		t.Fatal(err)
	}
	// Compiled codecs never re-read the contract or look up Go fields at call time.
	typ.Fields[0].GoName = "removed"
	typ.Fields[1].Value.Element.Kind = "invalid"
	for i := range 16 {
		t.Run(fmt.Sprint(i), func(t *testing.T) {
			t.Parallel()
			n := count(i)
			expected := record{
				Rows: map[string][]*count{
					"":          {nil, &n},
					"empty":     {},
					"__proto__": nil,
				},
				Data: [2][]byte{nil, {}},
			}
			request := dynamicpb.NewMessage(field.ContainingMessage())
			if err := c.Encode(request, reflect.ValueOf(expected)); err != nil {
				t.Fatal(err)
			}
			data, err := proto.Marshal(request)
			if err != nil {
				t.Fatal(err)
			}
			received := dynamicpb.NewMessage(field.ContainingMessage())
			if err := proto.Unmarshal(data, received); err != nil {
				t.Fatal(err)
			}
			actual, err := c.Decode(received)
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(actual.Interface(), expected) {
				t.Fatalf("got %#v, want %#v", actual.Interface(), expected)
			}
		})
	}
}

func TestRejectMismatchedContract(t *testing.T) {
	type input struct{ Count int32 }
	scalar := contract.Value{Kind: "int32"}
	record := contract.Value{Kind: "struct", Fields: []contract.Field{{Name: "count", GoName: "Count", Value: scalar}}}
	plain := fieldFor(t, scalar)
	wrapped := fieldFor(t, record)
	for _, tc := range []struct {
		name   string
		typ    contract.Value
		target reflect.Type
		field  protoreflect.FieldDescriptor
	}{
		{"wrong scalar", scalar, reflect.TypeFor[uint32](), plain},
		{"wrong wire kind", scalar, reflect.TypeFor[int32](), wrapped},
		{"missing descriptor", scalar, reflect.TypeFor[int32](), nil},
		{"missing child", contract.Value{Kind: "pointer"}, reflect.TypeFor[*int32](), plain},
		{"nullable pointer target", contract.Value{Kind: "pointer", Element: &contract.Value{Kind: "bytes"}}, reflect.TypeFor[*[]byte](), plain},
		{"incompatible wrapper", contract.Value{Kind: "slice", Element: &scalar}, reflect.TypeFor[[]int32](), wrapped},
		{"unmapped field", record, reflect.TypeFor[struct{ Other int32 }](), wrapped},
		{"wrong field count", contract.Value{Kind: "struct"}, reflect.TypeFor[input](), wrapped},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := Compile(tc.typ, tc.target, tc.field); err == nil {
				t.Fatal("expected a bind error")
			}
		})
	}
}

func TestRejectInvalidInput(t *testing.T) {
	for _, tc := range []struct {
		kind   string
		target reflect.Type
		value  protoreflect.Value
	}{
		{"uint8", reflect.TypeFor[uint8](), protoreflect.ValueOfUint32(256)},
		{"int16", reflect.TypeFor[int16](), protoreflect.ValueOfInt32(-32769)},
	} {
		typ := contract.Value{Kind: tc.kind}
		field := fieldFor(t, typ)
		c, err := Compile(typ, tc.target, field)
		if err != nil {
			t.Fatal(err)
		}
		request := dynamicpb.NewMessage(field.ContainingMessage())
		if _, err := c.Decode(request); err == nil || !strings.Contains(err.Error(), "missing") {
			t.Fatalf("missing %s: %v", tc.kind, err)
		}
		request.Set(field, tc.value)
		if _, err := c.Decode(request); err == nil || !strings.Contains(err.Error(), "outside the range") {
			t.Fatalf("overflow %s: %v", tc.kind, err)
		}
	}
}

func TestFixedLength(t *testing.T) {
	typ := contract.Value{Kind: "array", Element: &contract.Value{Kind: "int32"}}
	field := fieldFor(t, typ)
	c, err := Compile(typ, reflect.TypeFor[[2]int32](), field)
	if err != nil {
		t.Fatal(err)
	}
	request := dynamicpb.NewMessage(field.ContainingMessage())
	request.Mutable(field)
	if _, err := c.Decode(request); err == nil || !strings.Contains(err.Error(), "expected array length 2") {
		t.Fatalf("unexpected length error: %v", err)
	}
}
