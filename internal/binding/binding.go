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

type parameter struct {
	value    codec.Codec
	callback *outputBinding
}

type Binding struct {
	input, output protoreflect.MessageDescriptor
	params        []parameter
	paramOffset   int
	call          func([]reflect.Value) []reflect.Value
	results       []codec.Codec
	tuple         protoreflect.FieldDescriptor
	hasError      bool
	callbacks     int
	inputs        int
	iterator      *outputBinding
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
	if t.IsVariadic() != fn.Variadic || t.NumIn() != len(fn.Params)+b.paramOffset {
		return nil, fmt.Errorf("inconsistent parameters")
	}
	if fn.Variadic {
		b.call = target.CallSlice
	}

	outputs := fn.Outputs()
	b.params = make([]parameter, len(fn.Params))
	for i, param := range fn.Params {
		typ := t.In(i + b.paramOffset)
		var err error
		switch param.Kind {
		case "iterator":
			b.params[i].callback, err = b.compileInput(typ, i, param)
			b.inputs++
		case "callback":
			b.params[i].callback, err = b.compileOutput(typ, outputs[b.callbacks], b.callbacks, false)
			b.callbacks++
			if err == nil {
				err = b.params[i].callback.compileReply(b.input, i, param, typ)
			}
		default:
			field := b.input.Fields().ByNumber(protoreflect.FieldNumber(i + 1))
			b.params[i].value, err = codec.CompileArgument(param, typ, field)
		}
		if err != nil {
			return nil, fmt.Errorf("parameter %d: %w", i+1, err)
		}
	}
	expected := len(fn.Params) - b.callbacks - b.inputs
	if b.callbacks+b.inputs > 0 || fn.Iterator != nil {
		expected++
	}
	if b.input.Fields().Len() != expected {
		return nil, fmt.Errorf("inconsistent input fields")
	}
	if fn.Iterator != nil {
		if t.NumOut() == 0 || t.Out(0).Kind() != reflect.Func || t.Out(0).NumIn() != 1 || t.Out(0).NumOut() != 0 {
			return nil, fmt.Errorf("expected iterator")
		}
		var err error
		b.iterator, err = b.compileOutput(t.Out(0).In(0), outputs[b.callbacks], b.callbacks, true)
		if err != nil {
			return nil, fmt.Errorf("iterator: %w", err)
		}
	}
	if err := b.compileResults(t, fn.Result, len(outputs)); err != nil {
		return nil, err
	}
	return b, nil
}

func (b *Binding) compileResults(t reflect.Type, result contract.Value, outputs int) error {
	count := t.NumOut()
	if count > 0 && t.Out(count-1) == reflect.TypeFor[error]() {
		b.hasError = true
		count--
	}

	fields := b.output.Fields()
	finalFields := fields.Len() - outputs
	if b.iterator != nil {
		if count != 1 {
			return fmt.Errorf("expected one iterator result")
		}
		count--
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

	args := make([]reflect.Value, len(b.params)+b.paramOffset)
	if b.HasContext() {
		if ctx == nil {
			return nil, ArgumentError{fmt.Errorf("missing request context")}
		}
		args[0] = reflect.ValueOf(ctx)
	}
	for i, param := range b.params {
		index := i + b.paramOffset
		if param.callback != nil {
			args[index] = stream.callback(param.callback, i)
			continue
		}
		value, err := param.value.Decode(input)
		if err != nil {
			return nil, ArgumentError{fmt.Errorf("argument %d: %w", i+1, err)}
		}
		args[index] = value
	}

	results, err := b.callTarget(args, stream)
	if err != nil {
		return nil, err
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

func (b *Binding) callTarget(args []reflect.Value, stream *emission) (results []reflect.Value, err error) {
	if stream != nil {
		defer func() {
			// A target may return context.Canceled in response to a failed callback.
			// Keep the original error and detach retained callbacks even on panic.
			if failure := stream.finish(); failure != nil {
				err = failure
			}
		}()
	}
	results = b.call(args)
	if b.hasError {
		if last := results[len(results)-1]; !last.IsNil() {
			return nil, last.Interface().(error)
		}
	}
	if b.iterator != nil && stream.failure() == nil {
		if results[0].IsNil() {
			return nil, ResultError{fmt.Errorf("nil iterator")}
		}
		results[0].Call([]reflect.Value{stream.callback(b.iterator, len(b.params))})
	}
	return results, nil
}
