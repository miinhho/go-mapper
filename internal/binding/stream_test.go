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
	"testing/synctest"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/dynamicpb"

	"github.com/miinhho/go-mapper/internal/contract"
)

func (b *Binding) testStream(ctx context.Context, request *dynamicpb.Message, emit func(*dynamicpb.Message) error) (*dynamicpb.Message, error) {
	ids := request.Mutable(b.input.Fields().ByName("targets")).List()
	for i := range len(b.params) + 1 {
		var id uint64
		if i < len(b.params) && b.params[i].callback != nil || i == len(b.params) && b.iterator != nil {
			id = uint64(i + 1)
		}
		ids.Append(protoreflect.ValueOfUint64(id))
	}
	return b.InvokeRemote(ctx, request, func(_ context.Context, _ byte, _, _ uint64, payload []byte) (byte, []byte, error) {
		msg := dynamicpb.NewMessage(b.output)
		if err := proto.Unmarshal(payload, msg); err != nil {
			return 0, nil, err
		}
		return okReply, nil, emit(msg)
	})
}
func callback(values ...contract.Value) contract.Value {
	param := contract.Value{Kind: "callback"}
	for _, value := range values {
		param.Fields = append(param.Fields, contract.Field{Value: value})
	}
	return param
}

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
		Iterator: &contract.Value{Kind: "string"},
		Result:   contract.Value{Kind: "void"},
	}
	desc := method(t, sig)
	b, err := (Function{sig, target}).Compile(desc)
	if err != nil {
		t.Fatal(err)
	}
	var items []string
	response, err := b.testStream(t.Context(), b.NewRequest(), func(item *dynamicpb.Message) error {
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
		Context:  true,
		Iterator: &contract.Value{Kind: "int32"},
		Result:   contract.Value{Kind: "void"},
	}
	b, err := (Function{sig, target}).Compile(method(t, sig))
	if err != nil {
		t.Fatal(err)
	}
	_, err = b.testStream(ctx, b.NewRequest(), func(*dynamicpb.Message) error {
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
		Params:  []contract.Value{callback(contract.Value{Kind: "string"})},
		Result:  contract.Value{Kind: "void"},
	}
	b, err := (Function{sig, target}).Compile(method(t, sig))
	if err != nil {
		t.Fatal(err)
	}
	_, err = b.testStream(t.Context(), b.NewRequest(), func(*dynamicpb.Message) error {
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
		Params:  []contract.Value{callback(contract.Value{Kind: "int32"}), {Kind: "text"}},
		Result:  contract.Value{Kind: "void"},
	}
	desc := method(t, sig)
	b, err := (Function{sig, target}).Compile(desc)
	if err != nil {
		t.Fatal(err)
	}
	request := b.NewRequest()
	request.Set(desc.Input().Fields().Get(0), protoreflect.ValueOfString("invalid"))
	_, err = b.testStream(t.Context(), request, func(*dynamicpb.Message) error { return nil })
	var invalid ArgumentError
	if !errors.As(err, &invalid) || !strings.HasPrefix(err.Error(), "argument 2:") {
		t.Fatalf("expected the public argument index after the callback, got %v", err)
	}
}

func TestCallbacksAndIteratorShareOutputOrder(t *testing.T) {
	number := contract.Value{Kind: "int32"}
	optional := contract.Value{Kind: "pointer", Element: &number}
	sig := contract.Signature{
		Params:   []contract.Value{callback(), number, callback(number, optional), callback(optional)},
		Result:   contract.Value{Kind: "void"},
		Iterator: &optional,
	}
	var retained func()
	target := func(start func(), n int32, pair func(int32, *int32), optional func(*int32)) iter.Seq[*int32] {
		retained = start
		start()
		return func(yield func(*int32) bool) {
			pair(n, nil)
			optional(nil)
			if yield(nil) {
				yield(&n)
			}
		}
	}
	desc := method(t, sig)
	b, err := (Function{sig, target}).Compile(desc)
	if err != nil {
		t.Fatal(err)
	}
	req := b.NewRequest()
	req.Set(desc.Input().Fields().ByNumber(2), protoreflect.ValueOfInt32(7))
	oneof := desc.Output().Oneofs().ByName("output")
	var fields []protoreflect.FieldNumber
	_, err = b.testStream(t.Context(), req, func(msg *dynamicpb.Message) error {
		field := msg.WhichOneof(oneof)
		if field == nil {
			t.Fatal("missing output")
		}
		fields = append(fields, field.Number())
		payload := msg.Get(field).Message()
		slots := payload.Descriptor().Fields()
		switch len(fields) {
		case 1:
			if slots.Len() != 0 {
				t.Fatal("expected a zero-argument callback")
			}
		case 2:
			if payload.Get(slots.ByNumber(1)).Int() != 7 || payload.Has(slots.ByNumber(2)) {
				t.Fatalf("pair = %v", payload)
			}
		case 3, 4:
			if payload.Has(slots.ByNumber(1)) {
				t.Fatalf("expected nil, got %v", payload)
			}
		case 5:
			if payload.Get(slots.ByNumber(1)).Int() != 7 {
				t.Fatalf("iterator item = %v", payload)
			}
		}
		return nil
	})
	retained()
	if err != nil || !slices.Equal(fields, []protoreflect.FieldNumber{2, 3, 4, 5, 5}) {
		t.Fatalf("outputs = %v, error = %v", fields, err)
	}
}

func TestFailedCallbackStopsAllOutputs(t *testing.T) {
	number := contract.Value{Kind: "int32"}
	sig := contract.Signature{
		Context:  true,
		Params:   []contract.Value{callback(), callback(number)},
		Iterator: &number,
		Result:   contract.Value{Kind: "void"},
	}
	target := func(ctx context.Context, start func(), report func(int32)) iter.Seq[int32] {
		start()
		if ctx.Err() == nil {
			t.Fatal("target still active")
		}
		report(7)
		return func(func(int32) bool) { t.Fatal("iterator started after callback failure") }
	}
	b, err := (Function{sig, target}).Compile(method(t, sig))
	if err != nil {
		t.Fatal(err)
	}
	failure := errors.New("disconnected")
	sends := 0
	_, err = b.testStream(t.Context(), b.NewRequest(), func(*dynamicpb.Message) error {
		sends++
		return failure
	})
	if !errors.Is(err, failure) || sends != 1 {
		t.Fatalf("sends = %d, error = %v", sends, err)
	}
}

type streamNote struct{ report func() }

func (n streamNote) MarshalText() ([]byte, error) {
	n.report()
	return []byte("note"), nil
}

func (*streamNote) UnmarshalText([]byte) error { return nil }

func TestReentrantCallbackDuringMarshal(t *testing.T) {
	sig := contract.Signature{
		Params: []contract.Value{callback(contract.Value{Kind: "text"}), callback()},
		Result: contract.Value{Kind: "void"},
	}
	target := func(send func(streamNote), report func()) {
		send(streamNote{report: report})
	}
	desc := method(t, sig)
	b, err := (Function{sig, target}).Compile(desc)
	if err != nil {
		t.Fatal(err)
	}
	oneof := desc.Output().Oneofs().ByName("output")
	var fields []protoreflect.FieldNumber
	_, err = b.testStream(t.Context(), b.NewRequest(), func(message *dynamicpb.Message) error {
		fields = append(fields, message.WhichOneof(oneof).Number())
		return nil
	})
	if err != nil || !slices.Equal(fields, []protoreflect.FieldNumber{3, 2}) {
		t.Fatalf("outputs = %v, error = %v", fields, err)
	}
	failure := errors.New("nested callback failed")
	sends := 0
	_, err = b.testStream(t.Context(), b.NewRequest(), func(*dynamicpb.Message) error {
		sends++
		return failure
	})
	if !errors.Is(err, failure) || sends != 1 {
		t.Fatalf("sends = %d, error = %v", sends, err)
	}
}

func TestFinishWaitsForActiveMarshal(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		started := make(chan struct{})
		resume := make(chan struct{})
		target := func(send func(streamNote)) {
			go send(streamNote{report: func() {
				close(started)
				<-resume
			}})
			<-started
		}
		sig := contract.Signature{
			Params: []contract.Value{callback(contract.Value{Kind: "text"})},
			Result: contract.Value{Kind: "void"},
		}
		b, err := (Function{sig, target}).Compile(method(t, sig))
		if err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		sends := 0
		go func() {
			_, err := b.testStream(t.Context(), b.NewRequest(), func(*dynamicpb.Message) error {
				sends++
				return nil
			})
			done <- err
		}()
		synctest.Wait()
		if len(done) != 0 {
			t.Error("target completed while a callback was still encoding")
		}
		close(resume)
		if err := <-done; err != nil || sends != 1 {
			t.Fatalf("sends = %d, error = %v", sends, err)
		}
	})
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
		Params:  []contract.Value{number, callback(number), number},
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
	var mu sync.Mutex
	response, err := b.testStream(t.Context(), request, func(item *dynamicpb.Message) error {
		mu.Lock()
		defer mu.Unlock()
		items = append(items, item.Get(desc.Output().Fields().ByNumber(2)).Int())
		return nil
	})
	retained(5)
	slices.Sort(items)
	if err != nil || !slices.Equal(items, []int64{1, 2, 3, 4}) || response.Get(desc.Output().Fields().ByNumber(1)).String() != "done" {
		t.Fatalf("items=%v response=%v error=%v", items, response, err)
	}
}
