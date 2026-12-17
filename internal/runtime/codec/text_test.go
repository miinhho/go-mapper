package codec

import (
	"errors"
	"reflect"
	"strings"
	"testing"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/dynamicpb"
)

type token struct{ text string }

var errEmpty = errors.New("empty token")

func (v *token) MarshalText() ([]byte, error) {
	if v.text == "" {
		return nil, errEmpty
	}
	return []byte(v.text), nil
}

func (v *token) UnmarshalText(data []byte) error {
	if len(data) == 0 {
		return errEmpty
	}
	v.text = string(data)
	return nil
}

func TestTextMapRoundTrip(t *testing.T) {
	type key string
	typ := contract.Value{Kind: "map", Key: &contract.Value{Kind: "string"}, Element: &contract.Value{Kind: "text"}}
	field := fieldFor(t, typ)
	c, err := Compile(typ, reflect.TypeFor[map[key]token](), field)
	if err != nil {
		t.Fatal(err)
	}

	// A map element has no address, even when MarshalText requires one.
	want := map[key]token{"": {"x"}, "한글": {"y"}}
	msg := dynamicpb.NewMessage(field.ContainingMessage())
	if err := c.Encode(msg, reflect.ValueOf(want)); err != nil {
		t.Fatal(err)
	}
	got, err := c.Decode(msg)
	if err != nil || !reflect.DeepEqual(got.Interface(), want) {
		t.Fatalf("round trip = %v, %v", got, err)
	}
}

func TestTextErrors(t *testing.T) {
	typ := contract.Value{Kind: "text"}
	field := fieldFor(t, typ)
	c, err := Compile(typ, reflect.TypeFor[token](), field)
	if err != nil {
		t.Fatal(err)
	}
	msg := dynamicpb.NewMessage(field.ContainingMessage())
	if err := c.Encode(msg, reflect.ValueOf(token{})); !errors.Is(err, errEmpty) {
		t.Fatalf("marshal: %v", err)
	}
	msg.Set(field, protoreflect.ValueOfString(""))
	if _, err := c.Decode(msg); !errors.Is(err, errEmpty) {
		t.Fatalf("unmarshal: %v", err)
	}
	if err := c.Encode(msg, reflect.ValueOf(token{"\xff"})); err == nil || !strings.Contains(err.Error(), "invalid UTF-8") {
		t.Fatalf("bad output: %v", err)
	}
}

func TestInvalidUTF8Input(t *testing.T) {
	for _, tc := range []struct {
		kind   string
		target reflect.Type
	}{
		{"string", reflect.TypeFor[string]()},
		{"text", reflect.TypeFor[token]()},
	} {
		typ := contract.Value{Kind: tc.kind}
		field := fieldFor(t, typ)
		c, err := Compile(typ, tc.target, field)
		if err != nil {
			t.Fatal(err)
		}

		msg := dynamicpb.NewMessage(field.ContainingMessage())
		msg.Set(field, protoreflect.ValueOfString("\xff"))
		if _, err := c.Decode(msg); err == nil || !strings.Contains(err.Error(), "invalid UTF-8") {
			t.Fatalf("bad %s input: %v", tc.kind, err)
		}
	}
}
