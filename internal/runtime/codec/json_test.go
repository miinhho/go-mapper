package codec

import (
	"encoding/json"
	"errors"
	"reflect"
	"testing"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/dynamicpb"
)

func TestRawJSONOwnership(t *testing.T) {
	typ := contract.Value{Kind: "rawJSON"}
	field := fieldFor(t, typ)
	target := reflect.TypeFor[json.RawMessage]()
	for _, owned := range []bool{false, true} {
		compile := Compile
		if owned {
			compile = CompileArgument
		}
		c, err := compile(typ, target, field)
		if err != nil {
			t.Fatal(err)
		}
		msg := dynamicpb.NewMessage(field.ContainingMessage())
		data := json.RawMessage(" [1,2] ")
		msg.Set(field, protoreflect.ValueOfBytes(data))
		value, err := c.Decode(msg)
		if err != nil {
			t.Fatal(err)
		}
		value.Bytes()[2] = '3'
		if (data[2] == '3') != owned {
			t.Fatalf("unexpected ownership for owned=%v", owned)
		}
		for _, invalid := range []string{"", "{", "true false", "\"\xff\""} {
			msg.Set(field, protoreflect.ValueOfBytes([]byte(invalid)))
			if _, err := c.Decode(msg); err == nil {
				t.Errorf("decoded invalid raw JSON %q", invalid)
			}
			if err := c.Encode(msg, reflect.ValueOf(json.RawMessage(invalid))); err == nil {
				t.Errorf("encoded invalid raw JSON %q", invalid)
			}
		}
	}
}

func TestJSONNumber(t *testing.T) {
	typ := contract.Value{Kind: "jsonNumber"}
	field := fieldFor(t, typ)
	c, err := Compile(typ, reflect.TypeFor[json.Number](), field)
	if err != nil {
		t.Fatal(err)
	}
	msg := dynamicpb.NewMessage(field.ContainingMessage())
	for _, text := range []string{"0", "-0", "1.00E+99999", "-9007199254740993123456789", "12e-008"} {
		if err := c.Encode(msg, reflect.ValueOf(json.Number(text))); err != nil {
			t.Fatal(err)
		}
		got, err := c.Decode(msg)
		if err != nil || got.Interface() != json.Number(text) {
			t.Fatalf("round trip %q = %v, %v", text, got, err)
		}
	}
	for _, invalid := range []string{"", " 1", "1\n", "01", "+1", ".1", "1.", "1e", "NaN", "Inf", "null", "\"1\""} {
		msg.Set(field, protoreflect.ValueOfString(invalid))
		if _, err := c.Decode(msg); err == nil {
			t.Errorf("decoded invalid number %q", invalid)
		}
		if err := c.Encode(msg, reflect.ValueOf(json.Number(invalid))); err == nil {
			t.Errorf("encoded invalid number %q", invalid)
		}
	}
}

type customJSON struct{ source string }

var errCustomJSON = errors.New("custom JSON error")

func (v *customJSON) MarshalJSON() ([]byte, error) {
	if v.source == "" {
		return nil, errCustomJSON
	}
	return []byte(v.source), nil
}

func (v *customJSON) UnmarshalJSON(data []byte) error {
	if string(data) == "null" {
		return errCustomJSON
	}
	v.source = string(data)
	return nil
}

func TestCustomJSON(t *testing.T) {
	typ := contract.Value{Kind: "json"}
	field := fieldFor(t, typ)
	c, err := Compile(typ, reflect.TypeFor[customJSON](), field)
	if err != nil {
		t.Fatal(err)
	}
	msg := dynamicpb.NewMessage(field.ContainingMessage())
	want := customJSON{" [1.0, 2] "}
	if err := c.Encode(msg, reflect.ValueOf(want)); err != nil {
		t.Fatal(err)
	}
	got, err := c.Decode(msg)
	if err != nil || got.Interface() != want {
		t.Fatalf("round trip = %v, %v", got, err)
	}
	msg.Set(field, protoreflect.ValueOfString("null"))
	if _, err := c.Decode(msg); !errors.Is(err, errCustomJSON) {
		t.Fatalf("unmarshal: %v", err)
	}
	if err := c.Encode(msg, reflect.ValueOf(customJSON{})); !errors.Is(err, errCustomJSON) {
		t.Fatalf("marshal: %v", err)
	}
	msg.Set(field, protoreflect.ValueOfString("["))
	if _, err := c.Decode(msg); err == nil {
		t.Error("invalid input reached UnmarshalJSON")
	}
	if err := c.Encode(msg, reflect.ValueOf(customJSON{"["})); err == nil {
		t.Error("accepted malformed MarshalJSON result")
	}
}
