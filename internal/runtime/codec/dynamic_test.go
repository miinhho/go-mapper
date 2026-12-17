package codec

import (
	"errors"
	"math"
	"reflect"
	"strings"
	"testing"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/protobuf"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/proto"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/dynamicpb"
)

func TestDynamicValues(t *testing.T) {
	typ := contract.Value{Kind: "dynamic"}
	field := fieldFor(t, typ)
	if !protobuf.OptionalOnly(field.ParentFile()) {
		t.Fatal("dynamic messages contain only optional fields")
	}
	for _, target := range []reflect.Type{reflect.TypeFor[error](), reflect.TypeFor[string]()} {
		if _, err := Compile(typ, target, field); err == nil {
			t.Fatalf("dynamic codec accepted %v", target)
		}
	}
	c, err := CompileArgument(typ, reflect.TypeFor[any](), field)
	if err != nil {
		t.Fatal(err)
	}
	roundTrip := func(input any) (any, error) {
		request := dynamicpb.NewMessage(field.ContainingMessage())
		if err := c.Encode(request, reflect.ValueOf(&input).Elem()); err != nil {
			return nil, err
		}
		data, err := proto.Marshal(request)
		if err != nil {
			return nil, err
		}
		received := dynamicpb.NewMessage(field.ContainingMessage())
		if err := proto.Unmarshal(data, received); err != nil {
			return nil, err
		}
		result, err := c.Decode(received)
		return result.Interface(), err
	}
	cycle := map[string]any{}
	cycle["self"] = cycle
	for _, invalid := range []any{
		math.Inf(1), math.NaN(), int64(1 << 53), uint64(math.MaxUint64), -float64(1 << 53),
		"\xff", []byte("not text"), []int{1}, struct{}{}, map[string]any{"\xff": 1},
		[]any{map[string]any{"nested": make(chan int)}}, cycle,
	} {
		if _, err := roundTrip(invalid); err == nil {
			t.Fatalf("accepted invalid dynamic result %T", invalid)
		}
	}
	leaf := map[string]any{}
	pair := []any{leaf, leaf}
	used := contract.MaxRecursiveRecords - 2
	if _, err := writeDynamic(pair, encodePath{budget: &expansion{records: used}}); !errors.Is(err, errExpansion) {
		t.Fatalf("shared dynamic objects should count separately, got %v", err)
	}
	wide := []any{nil, nil}
	if _, err := writeDynamic([]any{wide, wide}, encodePath{budget: &expansion{slots: contract.MaxRecursiveSlots - 5}}); !errors.Is(err, errSlots) {
		t.Fatalf("shared nulls: %v", err)
	}
	if _, err := writeDynamic(map[string]any{"a": "x"}, encodePath{budget: &expansion{bytes: contract.MaxRecursiveBytes - 1}}); !errors.Is(err, errBytes) {
		t.Fatalf("string key and value: %v", err)
	}
	if got, err := roundTrip(pair); err != nil || !reflect.DeepEqual(got, pair) {
		t.Fatalf("shared dynamic objects = %#v, %v", got, err)
	}
	const max = 1<<53 - 1
	for _, tc := range []struct{ input, want any }{
		{nil, nil}, {[]any(nil), nil}, {map[string]any(nil), nil},
		{int64(-max), float64(-max)}, {uint64(max), float64(max)}, {float32(1.5), 1.5},
		{map[string]any{"__proto__": []any{false, "", 0, nil, []any{}, map[string]any{}}},
			map[string]any{"__proto__": []any{false, "", 0.0, nil, []any{}, map[string]any{}}}},
	} {
		got, err := roundTrip(tc.input)
		if err != nil || !reflect.DeepEqual(got, tc.want) {
			t.Fatalf("dynamic result = %#v, %v, want %#v", got, err, tc.want)
		}
	}
}

func TestRejectInvalidDynamicInput(t *testing.T) {
	typ := contract.Value{Kind: "dynamic"}
	field := fieldFor(t, typ)
	c, err := Compile(typ, reflect.TypeFor[any](), field)
	if err != nil {
		t.Fatal(err)
	}
	msg := dynamicpb.NewMessage(field.ContainingMessage())
	nested := msg.Mutable(field).Message()
	if _, err := c.Decode(msg); err == nil || !strings.Contains(err.Error(), "missing dynamic value") {
		t.Fatalf("empty oneof: %v", err)
	}
	number := nested.Descriptor().Fields().ByName("number_value")
	for _, invalid := range []float64{1 << 53, math.Inf(-1), math.NaN()} {
		nested.Set(number, protoreflect.ValueOfFloat64(invalid))
		if _, err := c.Decode(msg); err == nil || !strings.Contains(err.Error(), "safe integer") {
			t.Fatalf("decoded %v with error %v", invalid, err)
		}
	}
}

func TestDynamicPropertyError(t *testing.T) {
	value, err := writeDynamic(map[string]any{"valid": true, "broken": []any{1.0}}, encodePath{budget: &expansion{}})
	if err != nil {
		t.Fatal(err)
	}
	value.GetStructValue().Fields["broken"].GetListValue().Values[0].Reset()

	_, err = readDynamic(value.ProtoReflect(), 0)
	if err == nil || !strings.Contains(err.Error(), `property "broken": element 0: missing dynamic value`) {
		t.Fatalf("expected error at broken[0], got %v", err)
	}
}
