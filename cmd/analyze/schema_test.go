package main

import (
	"encoding/base64"
	"go/token"
	"go/types"
	"strings"
	"testing"

	"golang.org/x/tools/go/packages"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protodesc"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/descriptorpb"
	"google.golang.org/protobuf/types/dynamicpb"

	"github.com/miinhho/go-mapper/internal/analyzer"
	"github.com/miinhho/go-mapper/internal/contract"
	"github.com/miinhho/go-mapper/internal/typescript"
)

func TestScalarContract(t *testing.T) {
	clock := types.NewPackage("time", "time")
	instant := types.NewNamed(types.NewTypeName(0, clock, "Time", nil), types.NewStruct(nil, nil), nil)
	duration := types.NewNamed(types.NewTypeName(0, clock, "Duration", nil), types.Typ[types.Int64], nil)
	tests := []struct {
		typ    types.Type
		ts     string
		wire   protoreflect.Kind
		packed bool
	}{
		{types.Typ[types.Bool], "boolean", protoreflect.BoolKind, true},
		{types.Typ[types.Int8], "number", protoreflect.Int32Kind, true},
		{types.Typ[types.Int16], "number", protoreflect.Int32Kind, true},
		{types.Typ[types.Int32], "number", protoreflect.Int32Kind, true},
		{types.Typ[types.Int64], "bigint", protoreflect.Int64Kind, true},
		{types.Typ[types.Int], "bigint", protoreflect.Int64Kind, true},
		{types.Typ[types.Uint8], "number", protoreflect.Uint32Kind, true},
		{types.Typ[types.Uint16], "number", protoreflect.Uint32Kind, true},
		{types.Typ[types.Uint32], "number", protoreflect.Uint32Kind, true},
		{types.Typ[types.Uint64], "bigint", protoreflect.Uint64Kind, true},
		{types.Typ[types.Uint], "bigint", protoreflect.Uint64Kind, true},
		{types.Typ[types.Float32], "number", protoreflect.FloatKind, true},
		{types.Typ[types.Float64], "number", protoreflect.DoubleKind, true},
		{types.Typ[types.String], "string", protoreflect.StringKind, false},
		{instant, "string", protoreflect.StringKind, false},
		{duration, "bigint", protoreflect.Int64Kind, true},
	}
	for _, test := range tests {
		t.Run(test.typ.String(), func(t *testing.T) {
			elem := test.typ
			if elem == types.Typ[types.Uint8] {
				// []byte uses the bytes codec. A distinct element type keeps a numeric list.
				elem = types.NewNamed(types.NewTypeName(0, nil, "octet", nil), elem, nil)
			}
			slice := types.NewSlice(elem)
			pkg := analyzer.New(&packages.Package{Types: types.NewPackage("example.org/app", "app"), Fset: token.NewFileSet()})
			value, err := pkg.Value(slice)
			if err != nil {
				t.Fatal(err)
			}
			param := types.NewParam(0, pkg.Types, "items", slice)
			signature := types.NewSignatureType(nil, nil, nil, types.NewTuple(param), nil, false)
			fn := analyzer.Function{Object: types.NewFunc(0, pkg.Types, "Accept", signature), Signature: contract.Signature{
				Name: "Accept", Params: []contract.Value{value}, Result: contract.Value{Kind: "void"},
			}}
			result := typescript.Render(analyzer.File{Types: pkg.Types, Fset: pkg.Fset, Functions: []analyzer.Function{fn}})
			if want := "Accept(items: globalThis.Array<" + test.ts + "> | null)"; !strings.Contains(result.Text, want) {
				t.Fatalf("TypeScript = %q, want %q", result.Text, want)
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

func requestDescriptor(t *testing.T, params ...contract.Value) protoreflect.MessageDescriptor {
	t.Helper()
	schema, err := makeSchema([]contract.Signature{{Params: params, Result: params[0]}})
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
	_, err := makeSchema([]contract.Signature{{Result: slice}})
	if err == nil || !strings.Contains(err.Error(), "missing scalar mapping for \"unknown\"") {
		t.Fatalf("unexpected error: %v", err)
	}
}
