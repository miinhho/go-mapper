package binding

import (
	"errors"
	"testing"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/protobuf"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
)

func method(t *testing.T, s contract.Signature) protoreflect.MethodDescriptor {
	t.Helper()
	schema, err := protobuf.Schema([]contract.Signature{s})
	if err != nil {
		t.Fatal(err)
	}
	service, err := protobuf.Service(schema)
	if err != nil {
		t.Fatal(err)
	}
	return service.Methods().Get(0)
}

func TestProcedures(t *testing.T) {
	void := contract.Signature{Result: contract.Value{Kind: "void"}}
	desc := method(t, void)
	called := false
	want := errors.New("from Go")
	for _, tc := range []struct {
		target any
		want   error
	}{
		{func() { called = true }, nil},
		{func() error { return nil }, nil},
		{func() error { return want }, want},
	} {
		b, err := (Function{void, tc.target}).Compile(desc)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = b.Invoke(t.Context(), b.NewRequest(), nil); !errors.Is(err, tc.want) {
			t.Fatalf("got %v, want %v", err, tc.want)
		}
	}
	if !called {
		t.Fatal("procedure not called")
	}
	for _, target := range []any{nil, 42, func() int32 { return 0 }, func(...int32) {}, func() (error, error) { return nil, nil }} {
		if _, err := (Function{void, target}).Compile(desc); err == nil {
			t.Fatalf("accepted %T", target)
		}
	}
}

func TestVariadicCall(t *testing.T) {
	integer := contract.Value{Kind: "int32"}
	sig := contract.Signature{Params: []contract.Value{integer, {Kind: "slice", Element: &integer}}, Variadic: true, Result: integer}
	desc := method(t, sig)
	fn := func(base int32, values ...int32) (int32, error) {
		for _, n := range values {
			base += n
		}
		return base, nil
	}
	b, err := (Function{sig, fn}).Compile(desc)
	if err != nil {
		t.Fatal(err)
	}
	request := b.NewRequest()
	if _, err := b.Invoke(t.Context(), request, nil); err == nil {
		t.Fatal("accepted missing required argument")
	} else if _, ok := errors.AsType[ArgumentError](err); !ok {
		t.Fatal(err)
	}
	request.Set(desc.Input().Fields().Get(0), protoreflect.ValueOfInt32(5))
	wrapper := request.Mutable(desc.Input().Fields().Get(1)).Message()
	items := wrapper.Mutable(wrapper.Descriptor().Fields().Get(0)).List()
	items.Append(protoreflect.ValueOfInt32(3))
	output, err := b.Invoke(t.Context(), request, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := output.Get(desc.Output().Fields().Get(0)).Int(); got != 8 {
		t.Fatalf("sum = %d", got)
	}
	sig.Variadic = false
	if _, err := (Function{sig, fn}).Compile(desc); err == nil {
		t.Fatal("accepted wrong variadic flag")
	}
}

func TestInvalidResult(t *testing.T) {
	sig := contract.Signature{Result: contract.Value{Kind: "string"}}
	b, err := (Function{sig, func() string { return "\xff" }}).Compile(method(t, sig))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := b.Invoke(t.Context(), b.NewRequest(), nil); err == nil {
		t.Fatal("accepted invalid UTF-8")
	} else if _, ok := errors.AsType[ResultError](err); !ok {
		t.Fatal(err)
	}
}
