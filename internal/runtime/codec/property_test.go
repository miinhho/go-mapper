package codec

import (
	"reflect"
	"testing"
	"unicode/utf8"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/dynamicpb"
)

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
