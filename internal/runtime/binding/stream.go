package binding

import (
	"context"
	"fmt"
	"reflect"
	"sync"

	"github.com/miinhho/go-mapper/internal/runtime/codec"
	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/protocol"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/dynamicpb"
)

type operation struct {
	callback        reflect.Type
	kind            protocol.Kind
	output, reply   protoreflect.MessageDescriptor
	values, results []codec.Codec
}

func (o *operation) input() bool   { return o.kind == protocol.Next || o.kind == protocol.NextWithError }
func (b *Binding) Streaming() bool { return b.targets != nil }

func validYield(t reflect.Type) bool {
	return t.Kind() == reflect.Func && !t.IsVariadic() && t.NumOut() == 1 && t.Out(0) == reflect.TypeFor[bool]() &&
		(t.NumIn() == 1 || t.NumIn() == 2 && t.In(1) == reflect.TypeFor[error]())
}

func (b *Binding) compileOutput(callback reflect.Type, fields []contract.Field, index int, kind protocol.Kind) (*operation, error) {
	if callback.Kind() != reflect.Func || callback.IsVariadic() {
		return nil, fmt.Errorf("expected non-variadic callback")
	}
	if kind == protocol.YieldItem {
		if !validYield(callback) {
			return nil, fmt.Errorf("invalid iterator yield signature")
		}
	} else if callback.NumIn() != len(fields) {
		return nil, fmt.Errorf("expected callback with %d arguments", len(fields))
	}
	out := &operation{callback: callback, kind: kind, output: b.output.Messages().ByName(protoreflect.Name(fmt.Sprintf("Output%d", index)))}
	if out.output == nil || out.output.Fields().Len() != len(fields) {
		return nil, fmt.Errorf("inconsistent output %d", index)
	}
	for i, field := range fields {
		c, err := codec.Compile(field.Value, callback.In(i), out.output.Fields().Get(i))
		if err != nil {
			return nil, fmt.Errorf("output argument %d: %w", i+1, err)
		}
		out.values = append(out.values, c)
	}
	return out, nil
}

func (o *operation) prepare(args []reflect.Value) (item *dynamicpb.Message, err error) {
	if o.kind == protocol.YieldItem && len(args) == 2 && !args[1].IsNil() {
		return nil, args[1].Interface().(error)
	}
	defer func() {
		if recover() != nil {
			err = ResultError{fmt.Errorf("stream item encoding panicked")}
		}
	}()
	item = dynamicpb.NewMessage(o.output)
	for i, c := range o.values {
		if err := c.Encode(item, args[i]); err != nil {
			return nil, ResultError{fmt.Errorf("output argument %d: %w", i+1, err)}
		}
	}
	return item, nil
}

// Completion closes admission, then waits for callbacks already in flight.
type emission struct {
	exchange protocol.Exchange
	targets  protoreflect.List
	mu       sync.Mutex
	active   sync.WaitGroup
	closed   bool
	ctx      context.Context
	cancel   context.CancelFunc
	err      error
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
	// No new callbacks can start. Wait for operations still encoding
	// their arguments when the target returned.
	e.active.Wait()
	e.mu.Lock()
	defer e.mu.Unlock()
	e.ctx = nil
	e.exchange = nil
	e.targets = nil

	e.cancel = nil
	err := e.err
	e.err = nil
	return err
}
