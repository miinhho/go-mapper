package binding

import (
	"context"
	"errors"
	"iter"
	"net/netip"
	"slices"
	"strings"
	"sync"
	"testing"

	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/dynamicpb"

	"github.com/miinhho/go-mapper/internal/contract"
)

func TestIteratorStopsOnError(t *testing.T) {
	fail := errors.New("iterator failure")
	target := func() (iter.Seq2[string, error], error) {
		return func(yield func(string, error) bool) {
			if !yield("first", nil) || yield("", fail) {
				t.Fatal("iterator did not stop at first error")
			}
		}, nil
	}
	sig := contract.Signature{
		Stream: &contract.Stream{Item: contract.Value{Kind: "string"}},
		Result: contract.Value{Kind: "void"},
	}
	desc := method(t, sig)
	b, err := (Function{sig, target}).Compile(desc)
	if err != nil {
		t.Fatal(err)
	}
	var items []string
	response, err := b.InvokeStream(t.Context(), b.NewRequest(), func(item *dynamicpb.Message) error {
		items = append(items, item.Get(desc.Output().Fields().ByNumber(2)).String())
		return nil
	})
	if response != nil || !errors.Is(err, fail) || !slices.Equal(items, []string{"first"}) {
		t.Fatalf("items=%q response=%v error=%v", items, response, err)
	}
}

func TestIteratorCancelDuringYield(t *testing.T) {
	ctx, cancel := context.WithCancel(t.Context())
	defer cancel()
	target := func(ctx context.Context) iter.Seq[int32] {
		return func(yield func(int32) bool) {
			if yield(0) || ctx.Err() == nil {
				t.Fatal("iterator should see cancellation")
			}
		}
	}
	sig := contract.Signature{
		Context: true,
		Stream:  &contract.Stream{Item: contract.Value{Kind: "int32"}},
		Result:  contract.Value{Kind: "void"},
	}
	b, err := (Function{sig, target}).Compile(method(t, sig))
	if err != nil {
		t.Fatal(err)
	}
	_, err = b.InvokeStream(ctx, b.NewRequest(), func(*dynamicpb.Message) error {
		cancel()
		return nil
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestFailedProgressCancelsTarget(t *testing.T) {
	target := func(ctx context.Context, report func(string)) error {
		report(string([]byte{0xff}))
		if !errors.Is(ctx.Err(), context.Canceled) {
			t.Fatal("failed progress did not cancel the function context")
		}
		report("ignored")
		return ctx.Err()
	}
	sig := contract.Signature{
		Context: true,
		Stream:  &contract.Stream{Item: contract.Value{Kind: "string"}, Callback: new(0)},
		Result:  contract.Value{Kind: "void"},
	}
	b, err := (Function{sig, target}).Compile(method(t, sig))
	if err != nil {
		t.Fatal(err)
	}
	_, err = b.InvokeStream(t.Context(), b.NewRequest(), func(*dynamicpb.Message) error {
		t.Fatal("unexpected progress item")
		return nil
	})
	var invalid ResultError
	if !errors.As(err, &invalid) || !strings.Contains(err.Error(), "invalid UTF-8") {
		t.Fatalf("expected the first conversion failure, got %v", err)
	}
	if t.Context().Err() != nil {
		t.Fatal("canceled the parent request context")
	}
}

func TestProgressArgumentPosition(t *testing.T) {
	target := func(context.Context, func(int32), netip.Addr) { t.Fatal("target received invalid address") }
	sig := contract.Signature{
		Context: true,
		Params:  []contract.Value{{Kind: "text"}},
		Stream:  &contract.Stream{Item: contract.Value{Kind: "int32"}, Callback: new(0)},
		Result:  contract.Value{Kind: "void"},
	}
	desc := method(t, sig)
	b, err := (Function{sig, target}).Compile(desc)
	if err != nil {
		t.Fatal(err)
	}
	request := b.NewRequest()
	request.Set(desc.Input().Fields().Get(0), protoreflect.ValueOfString("invalid"))
	_, err = b.InvokeStream(t.Context(), request, func(*dynamicpb.Message) error { return nil })
	var invalid ArgumentError
	if !errors.As(err, &invalid) || !strings.HasPrefix(err.Error(), "argument 2:") {
		t.Fatalf("expected the public argument index after the callback, got %v", err)
	}
}

func TestProgressLifetime(t *testing.T) {
	var retained func(int32)
	target := func(ctx context.Context, first int32, send func(int32), last int32) (string, error) {
		retained = send
		var group sync.WaitGroup
		for i := first; i <= last; i++ {
			group.Go(func() { send(i) })
		}
		group.Wait()
		return "done", ctx.Err()
	}
	number := contract.Value{Kind: "int32"}
	sig := contract.Signature{
		Context: true,
		Params:  []contract.Value{number, number},
		Stream:  &contract.Stream{Item: number, Callback: new(1)},
		Result:  contract.Value{Kind: "string"},
	}
	desc := method(t, sig)
	b, err := (Function{sig, target}).Compile(desc)
	if err != nil {
		t.Fatal(err)
	}
	request := b.NewRequest()
	request.Set(desc.Input().Fields().Get(0), protoreflect.ValueOfInt32(1))
	request.Set(desc.Input().Fields().Get(1), protoreflect.ValueOfInt32(4))
	var items []int64
	response, err := b.InvokeStream(t.Context(), request, func(item *dynamicpb.Message) error {
		items = append(items, item.Get(desc.Output().Fields().ByNumber(2)).Int())
		return nil
	})
	retained(5)
	slices.Sort(items)
	if err != nil || !slices.Equal(items, []int64{1, 2, 3, 4}) || response.Get(desc.Output().Fields().ByNumber(1)).String() != "done" {
		t.Fatalf("items=%v response=%v error=%v", items, response, err)
	}
}
