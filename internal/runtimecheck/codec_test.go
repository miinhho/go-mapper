package runtimecheck

import (
	"reflect"
	"testing"

	"pgregory.net/rapid"

	"github.com/miinhho/go-mapper/internal/runtime/codec"
	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/protobuf"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/proto"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/dynamicpb"
)

func TestNullableCollectionsRoundTrip(t *testing.T) {
	pointer := contract.Value{Kind: "pointer", Element: &contract.Value{Kind: "int64"}}
	row := contract.Value{Kind: "slice", Element: &pointer}
	typ := contract.Value{Kind: "map", Key: &contract.Value{Kind: "string"}, Element: &row}
	schema, err := protobuf.Schema([]contract.Signature{{Params: []contract.Value{typ}, Result: contract.Value{Kind: "void"}}})
	if err != nil {
		t.Fatal(err)
	}
	service, err := protobuf.Service(schema)
	if err != nil {
		t.Fatal(err)
	}
	field := service.Methods().Get(0).Input().Fields().Get(0)
	type rows = map[string][]*int64
	binding, err := codec.Compile(typ, reflect.TypeFor[rows](), field)
	if err != nil {
		t.Fatal(err)
	}

	values := rapid.SliceOfN(rapid.Ptr(rapid.Int64(), true), 0, 8)
	entries := rapid.MapOfN(rapid.String(), rapid.OneOf(rapid.Just([]*int64(nil)), values), 0, 8)
	inputs := rapid.OneOf(rapid.Just(rows(nil)), entries)
	rapid.Check(t, func(t *rapid.T) {
		want := inputs.Draw(t, "rows")
		request := dynamicpb.NewMessage(field.ContainingMessage())
		if err := binding.Encode(request, reflect.ValueOf(want)); err != nil {
			t.Fatal(err)
		}
		wire, err := proto.Marshal(request)
		if err != nil {
			t.Fatal(err)
		}
		received := dynamicpb.NewMessage(field.ContainingMessage())
		if err := proto.Unmarshal(wire, received); err != nil {
			t.Fatal(err)
		}
		got, err := binding.Decode(received)
		if err != nil {
			t.Fatal(err)
		}
		if !reflect.DeepEqual(got.Interface(), want) {
			t.Fatalf("got %#v, want %#v", got.Interface(), want)
		}
	})
}
