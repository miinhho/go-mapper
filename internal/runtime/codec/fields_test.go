package codec

import (
	"reflect"
	"strings"
	"testing"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/dynamicpb"
)

func TestPromotedFields(t *testing.T) {
	type left struct {
		ID int32 `json:"leftID"`
	}
	type right struct {
		ID int32 `json:"rightID"`
	}
	type pair struct {
		left
		right
	}
	type record struct{ pair }

	number := contract.Value{Kind: "int32"}
	typ := contract.Value{Kind: "struct", Fields: []contract.Field{
		{GoName: "ID", Name: "leftID", Index: []int{0, 0, 0}, Value: number},
		{GoName: "ID", Name: "rightID", Index: []int{0, 1, 0}, Value: number},
	}}
	field := fieldFor(t, typ)
	c, err := Compile(typ, reflect.TypeFor[record](), field)
	if err != nil {
		t.Fatal(err)
	}

	// Compiled field paths must not alias mutable analysis data.
	typ.Fields[0].Index[1] = 1
	want := record{pair{left{7}, right{42}}}
	msg := dynamicpb.NewMessage(field.ContainingMessage())
	if err := c.Encode(msg, reflect.ValueOf(want)); err != nil {
		t.Fatal(err)
	}
	got, err := c.Decode(msg)
	if err != nil || got.Interface() != want {
		t.Fatalf("round trip = %v, %v", got, err)
	}
}

func TestRejectMissingDirectFieldPath(t *testing.T) {
	type record struct{ ID int32 }
	typ := contract.Value{Kind: "struct", Fields: []contract.Field{
		{GoName: "ID", Name: "ID", Value: contract.Value{Kind: "int32"}},
	}}
	_, err := Compile(typ, reflect.TypeFor[record](), fieldFor(t, typ))
	if err == nil || !strings.Contains(err.Error(), `missing index path for field "ID"`) {
		t.Fatalf("expected a missing index path diagnostic, got %v", err)
	}
}

func TestRejectInvalidFieldPaths(t *testing.T) {
	type child struct{ ID int32 }
	type record struct {
		*child
		Other child
		Name  string
	}
	typ := contract.Value{Kind: "struct", Fields: []contract.Field{
		{GoName: "ID", Name: "id", Value: contract.Value{Kind: "int32"}},
	}}
	field := fieldFor(t, typ)
	for _, index := range [][]int{nil, {-1}, {3}, {0, 0}, {1, 0}, {2}, {2, 0}} {
		typ.Fields[0].Index = index
		if _, err := Compile(typ, reflect.TypeFor[record](), field); err == nil {
			t.Fatalf("accepted invalid path %v", index)
		}
	}
}

func TestRejectMalformedMapKeys(t *testing.T) {
	type key string
	typ := contract.Value{Kind: "map", Key: &contract.Value{Kind: "string"}, Element: &contract.Value{Kind: "string"}}
	field := fieldFor(t, typ)
	c, err := Compile(typ, reflect.TypeFor[map[key]string](), field)
	if err != nil {
		t.Fatal(err)
	}

	msg := dynamicpb.NewMessage(field.ContainingMessage())
	if err := c.Encode(msg, reflect.ValueOf(map[key]string{"": "first"})); err != nil {
		t.Fatal(err)
	}
	items := field.Message().Fields().Get(0)
	list := msg.Mutable(field).Message().Mutable(items).List()
	entry := list.Get(0)
	keyField := items.Message().Fields().Get(1)
	entry.Message().Set(keyField, protoreflect.ValueOfString("\xff"))
	if _, err := c.Decode(msg); err == nil || !strings.Contains(err.Error(), "map key at 0: invalid UTF-8") {
		t.Fatalf("invalid key: %v", err)
	}

	entry.Message().Set(keyField, protoreflect.ValueOfString(""))
	list.Append(entry)
	if _, err := c.Decode(msg); err == nil || !strings.Contains(err.Error(), "duplicate map key") {
		t.Fatalf("duplicate key: %v", err)
	}
}

func TestIntegerMapKeys(t *testing.T) {
	type key int8
	typ := contract.Value{Kind: "map", Key: &contract.Value{Kind: "int8"}, Element: &contract.Value{Kind: "bool"}}
	field := fieldFor(t, typ)
	c, err := Compile(typ, reflect.TypeFor[map[key]bool](), field)
	if err != nil {
		t.Fatal(err)
	}
	msg := dynamicpb.NewMessage(field.ContainingMessage())
	input := map[key]bool{-128: false, 0: true, 127: true}
	if err := c.Encode(msg, reflect.ValueOf(input)); err != nil {
		t.Fatal(err)
	}
	got, err := c.Decode(msg)
	if err != nil || !reflect.DeepEqual(got.Interface(), input) {
		t.Fatalf("round trip = %v, %v", got, err)
	}

	items := field.Message().Fields().Get(0)
	entry := msg.Mutable(field).Message().Mutable(items).List().Get(0).Message()
	keyField := items.Message().Fields().Get(1)
	entry.Set(keyField, protoreflect.ValueOfInt32(128))
	if _, err := c.Decode(msg); err == nil || !strings.Contains(err.Error(), "outside the range") {
		t.Fatalf("overflow: %v", err)
	}
	entry.Clear(keyField)
	if _, err := c.Decode(msg); err == nil || !strings.Contains(err.Error(), "missing int8") {
		t.Fatalf("missing key: %v", err)
	}
}
