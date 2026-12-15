package codec

import (
	"errors"
	"reflect"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/dynamicpb"

	"github.com/miinhho/go-mapper/internal/contract"
	"github.com/miinhho/go-mapper/internal/protobuf"
)

func TestRecursiveCodec(t *testing.T) {
	type node struct{ Children []*node }
	link := contract.Value{Kind: "ref", Ref: 1}
	ptr := contract.Value{Kind: "pointer", Element: &link}
	typ := contract.Value{Kind: "struct", Ref: 1, Fields: []contract.Field{
		{GoName: "Children", Name: "Children", Index: []int{0}, Value: contract.Value{Kind: "slice", Element: &ptr}},
	}}
	field := fieldFor(t, typ)
	c, err := Compile(typ, reflect.TypeFor[node](), field)
	if err != nil {
		t.Fatal(err)
	}
	msg := dynamicpb.NewMessage(field.ContainingMessage())

	loop := &node{}
	loop.Children = []*node{loop}
	if err := c.Encode(msg, reflect.ValueOf(*loop)); err == nil || !strings.Contains(err.Error(), "levels of nesting") {
		t.Fatalf("expected bounded recursion, got %v", err)
	}

	leaf := &node{Children: []*node{}}
	shared := node{Children: []*node{leaf, leaf}}
	used := contract.MaxRecursiveRecords - 3
	if _, err := c.slot(reflect.ValueOf(shared), encodePath{records: &used}); err != nil {
		t.Fatal(err)
	}
	used = contract.MaxRecursiveRecords - 2
	if _, err := c.slot(reflect.ValueOf(shared), encodePath{records: &used}); !errors.Is(err, errExpansion) {
		t.Fatalf("shared children should consume separate records, got %v", err)
	}
	want := node{Children: []*node{nil, {}, {Children: []*node{leaf, leaf}}}}
	if err := c.Encode(msg, reflect.ValueOf(want)); err != nil {
		t.Fatal(err)
	}
	data, err := proto.Marshal(msg)
	if err != nil {
		t.Fatal(err)
	}
	decoded := dynamicpb.NewMessage(field.ContainingMessage())
	if err := proto.Unmarshal(data, decoded); err != nil {
		t.Fatal(err)
	}
	got, err := c.Decode(decoded)
	if err != nil || !reflect.DeepEqual(got.Interface(), want) {
		t.Fatalf("round trip = %#v, %v", got, err)
	}

	link.Ref++
	if _, err := Compile(typ, reflect.TypeFor[node](), field); err == nil {
		t.Fatal("unbound reference compiled")
	}
	if _, err := protobuf.Schema([]contract.Signature{{Result: typ}}); err == nil {
		t.Fatal("unbound reference in service")
	}
}
