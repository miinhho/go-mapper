package binding

import (
	"context"
	"fmt"
	"reflect"
	"sync"

	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/dynamicpb"

	"github.com/miinhho/go-mapper/internal/codec"
	"github.com/miinhho/go-mapper/internal/contract"
)

type outputBinding struct {
	callback reflect.Type
	wrapper  protoreflect.FieldDescriptor
	values   []codec.Codec
	iterator bool
}

func (b *Binding) Streaming() bool { return b.callbacks != 0 || b.iterator != nil }

func (b *Binding) compileOutput(callback reflect.Type, spec contract.Output, index int, iterator bool) (*outputBinding, error) {
	if callback.Kind() != reflect.Func || callback.IsVariadic() {
		return nil, fmt.Errorf("expected non-variadic callback")
	}
	if iterator {
		if callback.NumOut() != 1 || callback.Out(0) != reflect.TypeFor[bool]() ||
			(callback.NumIn() != 1 && (callback.NumIn() != 2 || callback.In(1) != reflect.TypeFor[error]())) {
			return nil, fmt.Errorf("invalid iterator yield signature")
		}
	} else if callback.NumIn() != len(spec.Values) || callback.NumOut() != 0 {
		return nil, fmt.Errorf("expected callback with %d arguments and no results", len(spec.Values))
	}

	field := b.output.Fields().ByNumber(protoreflect.FieldNumber(index + 2))
	if field == nil || field.ContainingOneof() == nil || field.ContainingOneof().Name() != "output" {
		return nil, fmt.Errorf("missing output %d", index)
	}
	out := &outputBinding{callback: callback, iterator: iterator}
	if spec.Wrapped() {
		if field.Kind() != protoreflect.MessageKind || field.Message().Fields().Len() != len(spec.Values) {
			return nil, fmt.Errorf("inconsistent output wrapper")
		}
		out.wrapper = field
	}
	for i, value := range spec.Values {
		if out.wrapper != nil {
			field = out.wrapper.Message().Fields().ByNumber(protoreflect.FieldNumber(i + 1))
		}
		c, err := codec.Compile(value, callback.In(i), field)
		if err != nil {
			return nil, fmt.Errorf("output argument %d: %w", i+1, err)
		}
		out.values = append(out.values, c)
	}
	return out, nil
}

func (out *outputBinding) prepare(desc protoreflect.MessageDescriptor, args []reflect.Value) (item *dynamicpb.Message, err error) {
	if out.iterator && len(args) == 2 && !args[1].IsNil() {
		return nil, args[1].Interface().(error)
	}
	defer func() {
		if recover() != nil {
			err = ResultError{fmt.Errorf("stream item encoding panicked")}
		}
	}()
	item = dynamicpb.NewMessage(desc)
	var message protoreflect.Message = item
	if out.wrapper != nil {
		// Select the output even for a zero-argument callback or a nil item.
		message = message.Mutable(out.wrapper).Message()
	}
	for i, c := range out.values {
		if err := c.Encode(message, args[i]); err != nil {
			return nil, ResultError{fmt.Errorf("output argument %d: %w", i+1, err)}
		}
	}
	return item, nil
}

// All callbacks and the iterator share one writer. A callback retained after
// the call ends must no longer hold the request or reach the transport.
type emission struct {
	mu     sync.Mutex
	active sync.WaitGroup
	closed bool
	output protoreflect.MessageDescriptor
	ctx    context.Context
	send   func(*dynamicpb.Message) error
	cancel context.CancelFunc
	err    error
}

func (e *emission) callback(out *outputBinding) reflect.Value {
	return reflect.MakeFunc(out.callback, func(args []reflect.Value) []reflect.Value {
		more := e.yield(out, args)
		if out.iterator {
			return []reflect.Value{reflect.ValueOf(more)}
		}
		return nil
	})
}

func (e *emission) failure() error {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.err
}

func (e *emission) finish() error {
	e.mu.Lock()
	e.closed = true
	e.mu.Unlock()
	// No new callbacks can start. Keep the writer alive for those encoding
	// their arguments when the target returned.
	e.active.Wait()
	e.mu.Lock()
	defer e.mu.Unlock()
	e.ctx = nil
	e.send = nil
	e.cancel = nil
	err := e.err
	e.err = nil
	return err
}

func (e *emission) yield(out *outputBinding, args []reflect.Value) bool {
	e.mu.Lock()
	if e.closed || e.err != nil {
		e.mu.Unlock()
		return false
	}
	e.active.Add(1)
	e.mu.Unlock()
	defer e.active.Done()

	// MarshalText can invoke another callback on the same call.
	var item *dynamicpb.Message
	err := e.ctx.Err()
	if err == nil {
		item, err = out.prepare(e.output, args)
	}

	e.mu.Lock()
	defer e.mu.Unlock()
	if e.err != nil {
		return false
	}
	if err == nil {
		err = e.deliver(item)
	}
	if err != nil {
		e.err = err
		if e.cancel != nil {
			e.cancel()
		}
	}
	return e.err == nil
}

func (e *emission) deliver(item *dynamicpb.Message) (err error) {
	defer func() {
		if recover() != nil {
			err = ResultError{fmt.Errorf("stream item delivery panicked")}
		}
	}()
	if err := e.ctx.Err(); err != nil {
		return err
	}
	if err := e.send(item); err != nil {
		return err
	}
	return e.ctx.Err()
}

// InvokeStream borrows each item until emit returns. The producer may reuse
// its buffers immediately afterwards, so emit must consume them synchronously.
func (b *Binding) InvokeStream(ctx context.Context, input protoreflect.Message, emit func(*dynamicpb.Message) error) (*dynamicpb.Message, error) {
	if !b.Streaming() || ctx == nil || emit == nil {
		return nil, ArgumentError{fmt.Errorf("expected stream, context and emitter")}
	}
	e := &emission{output: b.output, send: emit}
	if b.callbacks > 0 && b.HasContext() {
		// A callback has no return value to signal failure. Wake a target
		// waiting on ctx.Done while preserving the original emission error.
		ctx, e.cancel = context.WithCancel(ctx)
		defer e.cancel()
	}
	e.ctx = ctx
	return b.invoke(ctx, input, e)
}
