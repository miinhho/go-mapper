package binding

import (
	"context"
	"errors"
	"iter"
	"slices"
	"testing"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"

	"github.com/miinhho/go-mapper/internal/contract"
)

func runRemote(t *testing.T, param contract.Value, target any, id uint64, exchange Exchange) error {
	t.Helper()
	sig := contract.Signature{Params: []contract.Value{param}, Result: contract.Value{Kind: "void"}}
	b, err := (Function{sig, target}).Compile(method(t, sig))
	if err != nil {
		t.Fatal(err)
	}
	input := b.NewRequest()
	ids := input.Mutable(b.input.Fields().ByName("targets")).List()
	ids.Append(protoreflect.ValueOfUint64(id))
	ids.Append(protoreflect.ValueOfUint64(0))
	_, err = b.Invoke(t.Context(), input, exchange)
	return err
}

func TestCallbackResultAndErrorContract(t *testing.T) {
	param := callback()
	param.Element = &contract.Value{Kind: "int32"}
	for _, status := range []byte{okReply, userError, fatalError} {
		target := func(fn func() (int32, error)) {
			n, err := fn()
			if status == okReply {
				if n != 7 || err != nil {
					t.Fatalf("result %v, %v", n, err)
				}
			} else if n != 0 || err == nil || err.Error() != "failure" {
				t.Fatalf("error result %v, %v", n, err)
			}
		}
		err := runRemote(t, param, target, 1, func(_ context.Context, kind byte, _, _ uint64, _ proto.Message) (byte, []byte, error) {
			if kind != invokeWithError {
				t.Fatalf("operation %d", kind)
			}
			if status == okReply {
				return status, []byte{8, 7}, nil
			}
			return status, []byte("failure"), nil
		})
		if (err != nil) != (status == fatalError) {
			t.Fatalf("status %d, outer error %v", status, err)
		}
	}
}

func TestCallbackLifetimeAfterReturn(t *testing.T) {
	for _, id := range []uint64{1, retained + 1} {
		var handler func() error
		calls := 0
		err := runRemote(t, callback(), func(fn func() error) { handler = fn }, id, func(ctx context.Context, _ byte, target, _ uint64, _ proto.Message) (byte, []byte, error) {
			calls++
			if target != id || ctx.Err() != nil {
				t.Fatalf("invalid invocation %v, %v", target, ctx.Err())
			}
			if calls == 1 {
				return okReply, nil, nil
			}
			return fatalError, []byte("closed"), nil
		})
		if err != nil {
			t.Fatal(err)
		}
		if id >= retained {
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
	var kinds []byte
	err := runRemote(t, param, target, 1, func(_ context.Context, kind byte, _, ref uint64, _ proto.Message) (byte, []byte, error) {
		refs = append(refs, ref)
		kinds = append(kinds, kind)
		if ref == 2 {
			return userError, []byte("source"), nil
		}
		if len(kinds) > 3 {
			t.Fatal("iterator didn't stop")
		}
		return okReply, []byte{8, 9}, nil
	})
	if err != nil || !slices.Equal(kinds, []byte{nextWithError, closeIterator, nextWithError}) || !slices.Equal(refs, []uint64{1, 1, 2}) {
		t.Fatalf("operations %v, iterations %v, error %v", kinds, refs, err)
	}
}
