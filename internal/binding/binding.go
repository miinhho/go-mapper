// Package binding connects analyzed signatures to native functions without a server.
package binding

import (
	"context"
	"fmt"
	"reflect"

	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/dynamicpb"

	"github.com/miinhho/go-mapper/internal/codec"
	"github.com/miinhho/go-mapper/internal/contract"
)

type Function struct {
	contract.Signature
	Target any
}

type Binding struct {
	input, output protoreflect.MessageDescriptor
	params        []codec.Codec
	paramOffset   int
	call          func([]reflect.Value) []reflect.Value
	results       []codec.Codec
	tuple         protoreflect.FieldDescriptor
	hasError      bool
	stream        *streamBinding
}

func (fn Function) Compile(method protoreflect.MethodDescriptor) (*Binding, error) {
	target := reflect.ValueOf(fn.Target)
	if target.Kind() != reflect.Func || target.IsNil() || method == nil {
		return nil, fmt.Errorf("expected function and method")
	}

	t := target.Type()
	b := &Binding{input: method.Input(), output: method.Output(), call: target.Call}
	if fn.Context {
		if t.NumIn() == 0 || t.In(0) != reflect.TypeFor[context.Context]() {
			return nil, fmt.Errorf("expected leading context.Context")
		}
		b.paramOffset = 1
	}
	count := len(fn.Params) + b.paramOffset
	if fn.Stream != nil && fn.Stream.Callback != nil {
		count++
	}
	if t.IsVariadic() != fn.Variadic || t.NumIn() != count || b.input.Fields().Len() != len(fn.Params) {
		return nil, fmt.Errorf("inconsistent parameters")
	}
	if fn.Variadic {
		b.call = target.CallSlice
	}

	if fn.Stream != nil {
		if err := b.compileStream(t, fn.Stream); err != nil {
			return nil, err
		}
	}
	for i, param := range fn.Params {
		index := b.paramIndex(i)
		c, err := codec.CompileArgument(param, t.In(index), b.input.Fields().Get(i))
		if err != nil {
			return nil, fmt.Errorf("parameter %d: %w", index-b.paramOffset+1, err)
		}
		b.params = append(b.params, c)
	}

	if err := b.compileResults(t, fn.Result); err != nil {
		return nil, err
	}
	return b, nil
}

func (b *Binding) paramIndex(i int) int {
	index := i + b.paramOffset
	if b.stream != nil && b.stream.progress && index >= b.stream.index {
		index++
	}
	return index
}

func (b *Binding) compileResults(t reflect.Type, result contract.Value) error {
	count := t.NumOut()
	if count > 0 && t.Out(count-1) == reflect.TypeFor[error]() {
		b.hasError = true
		count--
	}

	fields := b.output.Fields()
	finalFields := fields.Len()
	if b.stream != nil {
		finalFields--
		if !b.stream.progress {
			if count != 1 {
				return fmt.Errorf("expected one iterator result")
			}
			count--
		}
	}
	if count == 0 && result.Kind == "void" && finalFields == 0 {
		return nil
	}
	if count == 0 || finalFields != 1 || result.Kind == "void" {
		return fmt.Errorf("inconsistent results")
	}

	if result.Kind == "tuple" {
		b.tuple = fields.Get(0)
		if count < 2 || count != len(result.Fields) || !b.tuple.HasPresence() || b.tuple.Kind() != protoreflect.MessageKind {
			return fmt.Errorf("inconsistent tuple result")
		}
		fields = b.tuple.Message().Fields()
		finalFields = fields.Len()
	}
	if finalFields != count {
		return fmt.Errorf("inconsistent result count")
	}

	for i := range count {
		slot := result
		if b.tuple != nil {
			slot = result.Fields[i].Value
		}
		c, err := codec.Compile(slot, t.Out(i), fields.Get(i))
		if err != nil {
			return fmt.Errorf("result %d: %w", i+1, err)
		}
		b.results = append(b.results, c)
	}
	return nil
}

func (b *Binding) NewRequest() *dynamicpb.Message { return dynamicpb.NewMessage(b.input) }

func (b *Binding) HasContext() bool { return b.paramOffset != 0 }

type ArgumentError struct{ error }
type ResultError struct{ error }

func (e ResultError) Error() string   { return "Go result: " + e.error.Error() }
func (e ResultError) Unwrap() error   { return e.error }
func (e ArgumentError) Unwrap() error { return e.error }

// Invoke consumes a freshly decoded request. Its byte fields must be exclusive
// to this call because the target can modify or retain them after returning.
func (b *Binding) Invoke(ctx context.Context, input protoreflect.Message) (*dynamicpb.Message, error) {
	if b.Streaming() {
		return nil, ArgumentError{fmt.Errorf("expected stream emitter")}
	}
	return b.invoke(ctx, input, nil)
}

func (b *Binding) invoke(ctx context.Context, input protoreflect.Message, stream *emission) (*dynamicpb.Message, error) {
	if input == nil || input.Descriptor() != b.input {
		return nil, ArgumentError{fmt.Errorf("unexpected input message")}
	}

	count := len(b.params) + b.paramOffset
	if stream != nil && b.stream.progress {
		count++
	}
	args := make([]reflect.Value, count)
	if b.HasContext() {
		if ctx == nil {
			return nil, ArgumentError{fmt.Errorf("missing request context")}
		}
		args[0] = reflect.ValueOf(ctx)
	}
	for i, param := range b.params {
		index := b.paramIndex(i)
		value, err := param.Decode(input)
		if err != nil {
			return nil, ArgumentError{fmt.Errorf("argument %d: %w", index-b.paramOffset+1, err)}
		}
		args[index] = value
	}

	if stream != nil && b.stream.progress {
		args[b.stream.index] = stream.callback
	}
	results := b.call(args)
	if stream != nil && b.stream.progress {
		if err := stream.finish(); err != nil {
			return nil, err
		}
	}
	if b.hasError {
		if last := results[len(results)-1]; !last.IsNil() {
			return nil, last.Interface().(error)
		}
	}
	if stream != nil && !b.stream.progress {
		if results[0].IsNil() {
			return nil, ResultError{fmt.Errorf("nil iterator")}
		}
		results[0].Call([]reflect.Value{stream.callback})
		if err := stream.finish(); err != nil {
			return nil, err
		}
	}
	output := dynamicpb.NewMessage(b.output)
	var destination protoreflect.Message = output
	if b.tuple != nil {
		// Keep the tuple present even when all its slots are nil.
		destination = output.Mutable(b.tuple).Message()
	}
	for i, result := range b.results {
		if err := result.Encode(destination, results[i]); err != nil {
			if b.tuple != nil {
				err = fmt.Errorf("slot %d: %w", i+1, err)
			}
			return nil, ResultError{err}
		}
	}
	return output, nil
}
