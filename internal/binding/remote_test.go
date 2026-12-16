package binding

import (
	"context"
	"errors"
	"iter"
	"slices"
	"testing"

	"google.golang.org/protobuf/reflect/protoreflect"

	"github.com/miinhho/go-mapper/internal/contract"
	"github.com/miinhho/go-mapper/internal/protocol"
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
