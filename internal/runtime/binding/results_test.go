package binding

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/proto"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/dynamicpb"
)

func tuple(values ...contract.Value) contract.Value {
	result := contract.Value{Kind: "tuple"}
	for _, v := range values {
		result.Fields = append(result.Fields, contract.Field{Value: v})
	}
	return result
}

func TestContextVariadicResults(t *testing.T) {
	integer := contract.Value{Kind: "int32"}
	sig := contract.Signature{
		Context:  true,
		Variadic: true,
		Params:   []contract.Value{integer, {Kind: "slice", Element: &integer}},
		Result:   tuple(integer, contract.Value{Kind: "bool"}),
	}
	fn := func(ctx context.Context, base int32, values ...int32) (int32, bool, error) {
		for _, value := range values {
			base += value
		}
		return base, values == nil, ctx.Err()
	}

	desc := method(t, sig)
	b, err := (Function{sig, fn}).Compile(desc)
	if err != nil {
		t.Fatal(err)
	}
	request := b.NewRequest()
	request.Set(desc.Input().Fields().Get(0), protoreflect.ValueOfInt32(5))
	wrapper := request.Mutable(desc.Input().Fields().Get(1)).Message()
	wrapper.Mutable(wrapper.Descriptor().Fields().Get(0)).List().Append(protoreflect.ValueOfInt32(-5))

	response, err := b.Invoke(t.Context(), request, nil)
	if err != nil {
		t.Fatal(err)
	}
	value := response.Get(desc.Output().Fields().Get(0)).Message()
	sum := value.Descriptor().Fields().Get(0)
	omitted := value.Descriptor().Fields().Get(1)
	if !value.Has(sum) || value.Get(sum).Int() != 0 || !value.Has(omitted) || value.Get(omitted).Bool() {
		t.Fatalf("unexpected result %v", value)
	}

	ctx, cancel := context.WithCancel(t.Context())
	cancel()
	if response, err := b.Invoke(ctx, request, nil); !errors.Is(err, context.Canceled) || response != nil {
		t.Fatalf("canceled invocation returned %v, %v", response, err)
	}
}

func TestAllNilTuplePresence(t *testing.T) {
	sig := contract.Signature{Result: tuple(
		contract.Value{Kind: "pointer", Element: &contract.Value{Kind: "string"}},
		contract.Value{Kind: "bytes"},
	)}
	desc := method(t, sig)
	b, err := (Function{sig, func() (*string, []byte) { return nil, nil }}).Compile(desc)
	if err != nil {
		t.Fatal(err)
	}
	response, err := b.Invoke(t.Context(), b.NewRequest(), nil)
	if err != nil {
		t.Fatal(err)
	}

	data, err := proto.Marshal(response)
	if err != nil {
		t.Fatal(err)
	}
	got := dynamicpb.NewMessage(desc.Output())
	if err := proto.Unmarshal(data, got); err != nil {
		t.Fatal(err)
	}
	field := desc.Output().Fields().Get(0)
	if !got.Has(field) || proto.Size(got.Get(field).Message().Interface()) != 0 {
		t.Fatalf("expected present tuple with two absent slots, got %v", got)
	}
}

func TestTupleErrors(t *testing.T) {
	str := contract.Value{Kind: "string"}
	sig := contract.Signature{Result: tuple(str, str)}
	desc := method(t, sig)
	fn := func() (string, string) { return "ok", "\xff" }
	b, err := (Function{sig, fn}).Compile(desc)
	if err != nil {
		t.Fatal(err)
	}
	var invalid ResultError
	if _, err := b.Invoke(t.Context(), b.NewRequest(), nil); !errors.As(err, &invalid) || !strings.Contains(err.Error(), "slot 2") {
		t.Fatalf("expected a slot 2 result error, got %v", err)
	}

	for _, target := range []any{
		func() string { return "" },
		func() (string, int32) { return "", 0 },
		func() (string, string, bool) { return "", "", false },
	} {
		if _, err := (Function{sig, target}).Compile(desc); err == nil {
			t.Fatalf("accepted incompatible tuple %T", target)
		}
	}
}

func TestInjectExactContextOnly(t *testing.T) {
	type otherContext interface{ context.Context }
	sig := contract.Signature{Context: true, Result: contract.Value{Kind: "void"}}
	desc := method(t, sig)
	for _, target := range []any{func() {}, func(any) {}, func(otherContext) {}} {
		if _, err := (Function{sig, target}).Compile(desc); err == nil {
			t.Fatalf("accepted %T", target)
		}
	}
}
