package codec

import (
	"reflect"
	"testing"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/dynamicpb"
)

func TestNestedByteOwnership(t *testing.T) {
	type record struct{ Parts map[string][][]byte }
	data := contract.Value{Kind: "bytes"}
	list := contract.Value{Kind: "slice", Element: &data}
	typ := contract.Value{Kind: "struct", Fields: []contract.Field{
		{Name: "Parts", GoName: "Parts", Index: []int{0}, Value: contract.Value{Kind: "map", Key: &contract.Value{Kind: "string"}, Element: &list}},
	}}
	field := fieldFor(t, typ)
	target := reflect.TypeFor[record]()
	shared, err := Compile(typ, target, field)
	if err != nil {
		t.Fatal(err)
	}
	owned, err := CompileArgument(typ, target, field)
	if err != nil {
		t.Fatal(err)
	}
	request := dynamicpb.NewMessage(field.ContainingMessage())
	source := record{Parts: map[string][][]byte{"a": {nil, {}, {42}}}}
	if err := shared.Encode(request, reflect.ValueOf(source)); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		codec Codec
		want  byte
	}{{shared, 42}, {owned, 43}} {
		value, err := tc.codec.Decode(request)
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(value.Interface(), source) {
			t.Fatal("nested nil or empty bytes changed")
		}
		value.Interface().(record).Parts["a"][2][0]++
		if got := source.Parts["a"][2][0]; got != tc.want {
			t.Fatalf("request byte = %d, want %d", got, tc.want)
		}
	}
}
