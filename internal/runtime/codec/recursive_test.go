package codec

import (
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/protobuf"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/proto"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/dynamicpb"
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
	if _, err := c.slot(reflect.ValueOf(shared), encodePath{budget: &expansion{records: used}}); err != nil {
		t.Fatal(err)
	}
	used = contract.MaxRecursiveRecords - 2
	if _, err := c.slot(reflect.ValueOf(shared), encodePath{budget: &expansion{records: used}}); !errors.Is(err, errExpansion) {
		t.Fatalf("shared children should consume separate records, got %v", err)
	}
	wide := &node{Children: make([]*node, 4096)}
	for range 2 {
		wide = &node{Children: []*node{wide, wide}}
	}
	remaining := &expansion{slots: contract.MaxRecursiveSlots - 8192}
	if _, err := c.slot(reflect.ValueOf(*wide), encodePath{budget: remaining}); !errors.Is(err, errSlots) {
		t.Fatalf("shared nil slots should count before wrapping them, got %v", err)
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

func TestRecursiveDataBudget(t *testing.T) {
	type node struct {
		Children map[string]*node
		Data     []byte
		Text     string
	}
	link := contract.Value{Kind: "ref", Ref: 1}
	ptr := contract.Value{Kind: "pointer", Element: &link}
	typ := contract.Value{Kind: "struct", Ref: 1, Fields: []contract.Field{
		{GoName: "Children", Name: "Children", Index: []int{0}, Value: contract.Value{Kind: "map", Key: &contract.Value{Kind: "string"}, Element: &ptr}},
		{GoName: "Data", Name: "Data", Index: []int{1}, Value: contract.Value{Kind: "bytes"}},
		{GoName: "Text", Name: "Text", Index: []int{2}, Value: contract.Value{Kind: "string"}},
	}}
	c, err := Compile(typ, reflect.TypeFor[node](), fieldFor(t, typ))
	if err != nil {
		t.Fatal(err)
	}
	leaf := &node{Data: []byte{1}, Text: "x"}
	root := reflect.ValueOf(node{Children: map[string]*node{"a": leaf, "b": leaf}})
	for _, tc := range []struct {
		slots, bytes int
		want         error
	}{
		{11, 6, nil},
		{10, 6, errSlots},
		{11, 5, errBytes},
	} {
		budget := &expansion{slots: contract.MaxRecursiveSlots - tc.slots, bytes: contract.MaxRecursiveBytes - tc.bytes}
		if _, err := c.slot(root, encodePath{budget: budget}); !errors.Is(err, tc.want) {
			t.Fatalf("slots %d, bytes %d: got %v, want %v", tc.slots, tc.bytes, err, tc.want)
		}
	}
}

func TestCompositeDepthLimit(t *testing.T) {
	type record struct{ Items []int32 }
	items := contract.Value{Kind: "slice", Element: &contract.Value{Kind: "int32"}}
	group := contract.Value{Kind: "map", Key: &contract.Value{Kind: "string"}, Element: &contract.Value{Kind: "struct"}}
	dynamic := contract.Value{Kind: "dynamic"}

	// Each input has two composite levels. The inner value must fit exactly
	// at the limit and fail when only one level remains.
	for _, tc := range []struct {
		name  string
		typ   contract.Value
		input any
	}{
		{"struct with slice", contract.Value{Kind: "struct", Fields: []contract.Field{
			{Name: "Items", GoName: "Items", Index: []int{0}, Value: items},
		}}, record{Items: []int32{1}}},
		{"slice with map", contract.Value{Kind: "slice", Element: &group}, []map[string]struct{}{{}}},
		{"map with struct", group, map[string]struct{}{"key": {}}},
		{"dynamic list", dynamic, []any{map[string]any{"key": true}}},
		{"dynamic object", dynamic, map[string]any{"key": []any{true}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			input := reflect.ValueOf(tc.input)
			if tc.typ.Kind == "dynamic" {
				input = reflect.ValueOf(&tc.input).Elem()
			}
			field := fieldFor(t, tc.typ)
			c, err := Compile(tc.typ, input.Type(), field)
			if err != nil {
				t.Fatal(err)
			}

			const depth = contract.MaxValueDepth - 2
			value, err := c.slot(input, encodePath{depth: depth, budget: &expansion{}})
			if err != nil {
				t.Fatal(err)
			}
			msg := dynamicpb.NewMessage(field.ContainingMessage())
			msg.Set(field, value)
			out := reflect.New(input.Type()).Elem()
			if err := c.read(msg, out, depth); err != nil || !reflect.DeepEqual(out.Interface(), tc.input) {
				t.Fatalf("at limit: got %#v, %v", out.Interface(), err)
			}

			if _, err := c.slot(input, encodePath{depth: depth + 1, budget: &expansion{}}); !errors.Is(err, errDepth) {
				t.Fatalf("encode over limit: %v", err)
			}
			if err := c.read(msg, reflect.New(input.Type()).Elem(), depth+1); !errors.Is(err, errDepth) {
				t.Fatalf("decode over limit: %v", err)
			}
		})
	}
}
