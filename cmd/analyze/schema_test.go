package main

import (
	"encoding/base64"
	"go/types"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protodesc"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/descriptorpb"
	"google.golang.org/protobuf/types/dynamicpb"

	"github.com/miinhho/go-mapper/internal/bridge"
)

func TestScalarContract(t *testing.T) {
	tests := []struct {
		kind   types.BasicKind
		ts     string
		wire   protoreflect.Kind
		packed bool
	}{
		{types.Bool, "boolean", protoreflect.BoolKind, true},
		{types.Int8, "number", protoreflect.Int32Kind, true},
		{types.Int16, "number", protoreflect.Int32Kind, true},
		{types.Int32, "number", protoreflect.Int32Kind, true},
		{types.Int64, "bigint", protoreflect.Int64Kind, true},
		{types.Int, "bigint", protoreflect.Int64Kind, true},
		{types.Uint8, "number", protoreflect.Uint32Kind, true},
		{types.Uint16, "number", protoreflect.Uint32Kind, true},
		{types.Uint32, "number", protoreflect.Uint32Kind, true},
		{types.Uint64, "bigint", protoreflect.Uint64Kind, true},
		{types.Uint, "bigint", protoreflect.Uint64Kind, true},
		{types.Float32, "number", protoreflect.FloatKind, true},
		{types.Float64, "number", protoreflect.DoubleKind, true},
		{types.String, "string", protoreflect.StringKind, false},
	}
	if len(tests) != len(scalars) {
		t.Fatal("update contract cases for supported scalars")
	}
	for _, test := range tests {
		typ := types.Typ[test.kind]
		t.Run(typ.Name(), func(t *testing.T) {
			var elem types.Type = typ
			if typ.Kind() == types.Uint8 {
				// []byte uses the bytes codec. A distinct element type keeps a numeric list.
				elem = types.NewNamed(types.NewTypeName(0, nil, "octet", nil), typ, nil)
			}
			slice := types.NewSlice(elem)
			value, err := valueType(slice, nil, make(map[types.Type]bool))
			if err != nil {
				t.Fatal(err)
			}
			var writer moduleWriter
			writer.writeType(slice, value)
			if got, want := writer.String(), "globalThis.Array<"+test.ts+"> | null"; got != want {
				t.Fatalf("TypeScript = %q, want %q", got, want)
			}
			input := requestDescriptor(t, *value.Element, value, value)
			scalarField, absent, empty := input.Fields().Get(0), input.Fields().Get(1), input.Fields().Get(2)
			items := empty.Message().Fields().Get(0)
			if scalarField.Kind() != test.wire || items.Kind() != test.wire || !items.IsList() || items.IsPacked() != test.packed {
				t.Fatalf("unexpected scalar or slice descriptor: %v, %v", scalarField, items)
			}

			message := dynamicpb.NewMessage(input)
			message.Set(scalarField, scalarField.Default())
			message.Mutable(empty)
			data, err := proto.Marshal(message)
			if err != nil {
				t.Fatal(err)
			}
			got := dynamicpb.NewMessage(input)
			if err := proto.Unmarshal(data, got); err != nil {
				t.Fatal(err)
			}
			if !got.Has(scalarField) || !got.Get(scalarField).Equal(scalarField.Default()) {
				t.Error("lost explicit zero")
			}
			if got.Has(absent) || !got.Has(empty) || got.Get(empty).Message().Get(items).List().Len() != 0 {
				t.Error("lost nil or empty slice")
			}
		})
	}
}

func requestDescriptor(t *testing.T, params ...bridge.Value) protoreflect.MessageDescriptor {
	t.Helper()
	schema, err := makeSchema([]bridge.Signature{{Params: params, Result: params[0]}})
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
	slice := bridge.Value{Kind: "slice", Element: &bridge.Value{Kind: "unknown"}}
	_, err := makeSchema([]bridge.Signature{{Result: slice}})
	if err == nil || !strings.Contains(err.Error(), "missing scalar mapping for \"unknown\"") {
		t.Fatalf("unexpected error: %v", err)
	}
}
