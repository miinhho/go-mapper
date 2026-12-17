package binding

import (
	"context"
	"errors"
	"iter"
	"slices"
	"testing"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/protocol"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
)

func runRemote(t *testing.T, param contract.Value, target any, id protocol.Target, exchange protocol.Exchange) error {
	t.Helper()
	sig := contract.Signature{Params: []contract.Value{param}, Result: contract.Value{Kind: "void"}}
	b, err := (Function{sig, target}).Compile(method(t, sig))
	if err != nil {
		t.Fatal(err)
	}
	input := b.NewRequest()
	ids := input.Mutable(b.input.Fields().ByName("targets")).List()
	ids.Append(protoreflect.ValueOfUint64(uint64(id)))
	ids.Append(protoreflect.ValueOfUint64(0))
	_, err = b.Invoke(t.Context(), input, exchange)
	return err
}

func TestInvalidTargetsAreRejectedBeforeCallingGo(t *testing.T) {
	item := contract.Value{Kind: "int32"}
	sig := contract.Signature{
		Params:   []contract.Value{callback(), {Kind: "iterator", Element: &item}},
		Iterator: &item,
		Result:   contract.Value{Kind: "void"},
	}
	listener := protocol.ListenerBit + 1
	for _, tc := range []struct {
		name    string
		targets []protocol.Target
	}{
		{"missing output slot", []protocol.Target{1, 2}},
		{"zero callback ID", []protocol.Target{0, 2, 3}},
		{"listener as input iterator", []protocol.Target{1, listener, 3}},
		{"listener as output iterator", []protocol.Target{1, 2, listener}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			target := func(func(), iter.Seq[int32]) iter.Seq[int32] {
				t.Fatal("called Go with invalid targets")
				return nil
			}
			b, err := (Function{sig, target}).Compile(method(t, sig))
			if err != nil {
				t.Fatal(err)
			}

			input := b.NewRequest()
			ids := input.Mutable(b.input.Fields().ByName("targets")).List()
			for _, id := range tc.targets {
				ids.Append(protoreflect.ValueOfUint64(uint64(id)))
			}
			_, err = b.Invoke(t.Context(), input, func(context.Context, protocol.Operation) (protocol.Reply, error) {
				t.Fatal("dispatched an operation with invalid targets")
				return protocol.Reply{}, nil
			})
			if _, ok := errors.AsType[ArgumentError](err); !ok {
				t.Fatalf("expected ArgumentError, got %v", err)
			}
		})
	}
}

func TestCompileRejectsMismatchedCallbackAndIteratorSignatures(t *testing.T) {
	item := contract.Value{Kind: "int32"}
	void := contract.Value{Kind: "void"}
	parameter := func(p contract.Value) contract.Signature {
		return contract.Signature{Params: []contract.Value{p}, Result: void}
	}
	items := contract.Value{Kind: "slice", Element: &item}
	reply := parameter(contract.Value{Kind: "callback", Element: &item})
	input := parameter(contract.Value{Kind: "iterator", Element: &item})
	output := contract.Signature{Iterator: &item, Result: void}

	for _, tc := range []struct {
		name   string
		sig    contract.Signature
		target any
	}{
		{"variadic callback", parameter(callback(items)), func(func(...int32)) {}},
		{"unexpected callback result", parameter(callback()), func(func() int32) {}},
		{"missing callback result", reply, func(func() error) {}},
		{"extra callback result", reply, func(func() (int32, int32)) {}},
		{"input iterator returns a value", input, func(func(func(int32) bool) int) {}},
		{"input iterator takes two yields", input, func(func(func(int32) bool, func(int32) bool)) {}},
		{"yield lacks bool result", input, func(func(func(int32))) {}},
		{"yield has non-error second argument", input, func(iter.Seq2[int32, string]) {}},
		{"output iterator takes no yield", output, func() func() { return nil }},
		{"yield returns wrong type", output, func() func(func(int32) int) { return nil }},
		{"extra iterator result", output, func() (iter.Seq[int32], int32) { return nil, 0 }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			fn := Function{tc.sig, tc.target}
			if _, err := fn.Compile(method(t, tc.sig)); err == nil {
				t.Fatalf("accepted incompatible signature %T", tc.target)
			}
		})
	}
}

func TestCallbackResultAndErrorContract(t *testing.T) {
	param := callback()
	param.Element = &contract.Value{Kind: "int32"}
	for _, status := range []protocol.Status{protocol.OK, protocol.UserError, protocol.FatalError} {
		target := func(fn func() (int32, error)) {
			n, err := fn()
			if status == protocol.OK {
				if n != 7 || err != nil {
					t.Fatalf("result %v, %v", n, err)
				}
			} else if n != 0 || err == nil || err.Error() != "failure" {
				t.Fatalf("error result %v, %v", n, err)
			}
		}
		err := runRemote(t, param, target, 1, func(_ context.Context, op protocol.Operation) (protocol.Reply, error) {
			if op.Kind != protocol.InvokeWithError {
				t.Fatalf("operation %d", op.Kind)
			}
			if status == protocol.OK {
				return protocol.Reply{Status: status, Data: []byte{8, 7}}, nil
			}
			return protocol.Reply{Status: status, Data: []byte("failure")}, nil
		})
		if (err != nil) != (status == protocol.FatalError) {
			t.Fatalf("status %d, outer error %v", status, err)
		}
	}
}

func TestCallbackLifetimeAfterReturn(t *testing.T) {
	for _, id := range []protocol.Target{1, protocol.ListenerBit + 1} {
		var handler func() error
		calls := 0
		err := runRemote(t, callback(), func(fn func() error) { handler = fn }, id, func(ctx context.Context, op protocol.Operation) (protocol.Reply, error) {
			calls++
			if op.Target != id || ctx.Err() != nil {
				t.Fatalf("invalid invocation %v, %v", op.Target, ctx.Err())
			}
			if calls == 1 {
				return protocol.Reply{Status: protocol.OK, Data: nil}, nil
			}
			return protocol.Reply{Status: protocol.FatalError, Data: []byte("closed")}, nil
		})
		if err != nil {
			t.Fatal(err)
		}
		if id.Listener() {
			if handler() != nil || handler() == nil || !errors.Is(handler(), context.Canceled) || calls != 2 {
				t.Fatalf("retained invocations %d", calls)
			}
		} else if !errors.Is(handler(), context.Canceled) || calls != 0 {
			t.Fatalf("late invocations %d", calls)
		}
	}
}

func TestInputIteratorClosesOnlyEarlyIteration(t *testing.T) {
	param := contract.Value{Kind: "iterator", Element: &contract.Value{Kind: "int32"}}
	target := func(seq iter.Seq2[int32, error]) {
		for value, err := range seq {
			if value != 9 || err != nil {
				t.Fatalf("item %v, %v", value, err)
			}
			break
		}
		for value, err := range seq {
			if value != 0 || err == nil || err.Error() != "source" {
				t.Fatalf("source error %v, %v", value, err)
			}
		}
	}
	var refs []uint64
	var kinds []protocol.Kind
	err := runRemote(t, param, target, 1, func(_ context.Context, op protocol.Operation) (protocol.Reply, error) {
		refs = append(refs, op.Iteration)
		kinds = append(kinds, op.Kind)
		if op.Iteration == 2 {
			return protocol.Reply{Status: protocol.UserError, Data: []byte("source")}, nil
		}
		if len(kinds) > 3 {
			t.Fatal("iterator didn't stop")
		}
		return protocol.Reply{Status: protocol.OK, Data: []byte{8, 9}}, nil
	})
	if err != nil || !slices.Equal(kinds, []protocol.Kind{protocol.NextWithError, protocol.CloseIterator, protocol.NextWithError}) || !slices.Equal(refs, []uint64{1, 1, 2}) {
		t.Fatalf("operations %v, iterations %v, error %v", kinds, refs, err)
	}
}
