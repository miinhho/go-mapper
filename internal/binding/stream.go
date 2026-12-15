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

type streamBinding struct {
	progress bool
	index    int
	callback reflect.Type
	item     codec.Codec
}

func (b *Binding) Streaming() bool { return b.stream != nil }

func (b *Binding) compileStream(t reflect.Type, spec *contract.Stream) error {
	s := &streamBinding{progress: spec.Callback != nil}
	if s.progress {
		if *spec.Callback < 0 || *spec.Callback >= t.NumIn()-b.paramOffset {
			return fmt.Errorf("invalid progress callback index")
		}
		s.index = *spec.Callback + b.paramOffset
		s.callback = t.In(s.index)
		if s.callback.Kind() != reflect.Func || s.callback.IsVariadic() || s.callback.NumIn() != 1 || s.callback.NumOut() != 0 {
			return fmt.Errorf("expected progress callback func(T)")
		}
	} else {
		if t.NumOut() == 0 || t.Out(0).Kind() != reflect.Func || t.Out(0).NumIn() != 1 || t.Out(0).NumOut() != 0 {
			return fmt.Errorf("expected iterator")
		}
		s.callback = t.Out(0).In(0)
		if s.callback.Kind() != reflect.Func || s.callback.IsVariadic() || s.callback.NumOut() != 1 || s.callback.Out(0) != reflect.TypeFor[bool]() ||
			(s.callback.NumIn() != 1 && (s.callback.NumIn() != 2 || s.callback.In(1) != reflect.TypeFor[error]())) {
			return fmt.Errorf("invalid iterator yield signature")
		}
	}
	field := b.output.Fields().ByNumber(2)
	if field == nil {
		return fmt.Errorf("missing stream item field")
	}
	item, err := codec.Compile(spec.Item, s.callback.In(0), field)
	if err != nil {
		return fmt.Errorf("stream item: %w", err)
	}
	s.item = item
	b.stream = s
	return nil
}

// A progress callback may run concurrently or be retained by user code.
// Serialize writes and detach the emitter before returning a final response.
type emission struct {
	mu       sync.Mutex
	callback reflect.Value
	send     func(reflect.Value) error
	cancel   context.CancelFunc
	err      error
}

func (e *emission) finish() error {
	e.mu.Lock()
	defer e.mu.Unlock()
	e.send = nil
	e.cancel = nil
	return e.err
}

func (e *emission) yield(args []reflect.Value) (more bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.send == nil || e.err != nil {
		return false
	}
	if len(args) == 2 && !args[1].IsNil() {
		e.err = args[1].Interface().(error)
		return false
	}
	defer func() {
		if recover() != nil {
			e.err = ResultError{fmt.Errorf("stream item encoding panicked")}
		}
		if e.err != nil && e.cancel != nil {
			e.cancel()
		}
	}()
	e.err = e.send(args[0])
	return e.err == nil
}

// InvokeStream borrows each item until emit returns. The iterator may reuse
// its buffers immediately after yield, so emit must consume them synchronously.
func (b *Binding) InvokeStream(ctx context.Context, input protoreflect.Message, emit func(*dynamicpb.Message) error) (*dynamicpb.Message, error) {
	if !b.Streaming() || ctx == nil || emit == nil {
		return nil, ArgumentError{fmt.Errorf("expected stream, context and emitter")}
	}
	e := &emission{send: func(v reflect.Value) error {
		if err := ctx.Err(); err != nil {
			return err
		}
		output := dynamicpb.NewMessage(b.output)
		if err := b.stream.item.Encode(output, v); err != nil {
			return ResultError{err}
		}
		if err := emit(output); err != nil {
			return err
		}
		return ctx.Err()
	}}
	progress := b.stream.progress
	if progress && b.HasContext() {
		// A progress callback has no return value to signal failure. Wake
		// a target waiting on ctx.Done while preserving the emission error.
		ctx, e.cancel = context.WithCancel(ctx)
		defer e.cancel()
	}
	defer func() { _ = e.finish() }()
	e.callback = reflect.MakeFunc(b.stream.callback, func(args []reflect.Value) []reflect.Value {
		more := e.yield(args)
		if progress {
			return nil
		}
		return []reflect.Value{reflect.ValueOf(more)}
	})
	return b.invoke(ctx, input, e)
}
