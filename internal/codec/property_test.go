package codec

import (
	"reflect"
	"testing"
	"unicode/utf8"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/dynamicpb"
	"pgregory.net/rapid"

	"github.com/miinhho/go-mapper/internal/contract"
)

func TestNullableCollectionsRoundTrip(t *testing.T) {
	pointer := contract.Value{Kind: "pointer", Element: &contract.Value{Kind: "int64"}}
	row := contract.Value{Kind: "slice", Element: &pointer}
	typ := contract.Value{Kind: "map", Key: &contract.Value{Kind: "string"}, Element: &row}
	field := fieldFor(t, typ)
	type rows = map[string][]*int64
	binding, err := Compile(typ, reflect.TypeFor[rows](), field)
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

func FuzzStringEncoding(f *testing.F) {
	for _, seed := range []string{"", "\x00", "한글", "\xff", "\xed\xa0\x80"} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, value string) {
		typ := contract.Value{Kind: "string"}
		field := fieldFor(t, typ)
		binding, err := Compile(typ, reflect.TypeFor[string](), field)
		if err != nil {
			t.Fatal(err)
		}
		message := dynamicpb.NewMessage(field.ContainingMessage())
		err = binding.Encode(message, reflect.ValueOf(value))
		if (err == nil) != utf8.ValidString(value) {
			t.Fatalf("encoding %q returned %v", value, err)
		}
		if err == nil && message.Get(field).String() != value {
			t.Fatalf("string changed during encoding")
		}
	})
}
