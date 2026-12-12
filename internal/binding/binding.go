// Package binding connects analyzed signatures to native functions without a server.
package binding

import (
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
	call          func([]reflect.Value) []reflect.Value
	result        *codec.Codec
	hasError      bool
}

func (fn Function) Compile(method protoreflect.MethodDescriptor) (*Binding, error) {
	target := reflect.ValueOf(fn.Target)
	if target.Kind() != reflect.Func || target.IsNil() || method == nil {
		return nil, fmt.Errorf("expected function and method")
	}
	t := target.Type()
	b := &Binding{input: method.Input(), output: method.Output(), call: target.Call}
	if t.IsVariadic() != fn.Variadic || t.NumIn() != len(fn.Params) || b.input.Fields().Len() != t.NumIn() {
		return nil, fmt.Errorf("inconsistent parameters")
	}
	if fn.Variadic {
		b.call = target.CallSlice
	}
	count := t.NumOut()
	if count > 0 && t.Out(count-1) == reflect.TypeFor[error]() {
		b.hasError = true
		count--
	}
	if count > 1 || (count == 0) != (fn.Result.Kind == "void") || count != b.output.Fields().Len() {
		return nil, fmt.Errorf("inconsistent results")
	}
	for i, param := range fn.Params {
		c, err := codec.Compile(param, t.In(i), b.input.Fields().Get(i))
		if err != nil {
			return nil, fmt.Errorf("parameter %d: %w", i+1, err)
		}
		b.params = append(b.params, c)
	}
	if count == 1 {
		c, err := codec.Compile(fn.Result, t.Out(0), b.output.Fields().Get(0))
		if err != nil {
			return nil, fmt.Errorf("result: %w", err)
		}
		b.result = &c
	}
	return b, nil
}

func (b *Binding) NewRequest() *dynamicpb.Message { return dynamicpb.NewMessage(b.input) }

type ArgumentError struct{ error }
type ResultError struct{ error }

func (e ResultError) Error() string   { return "Go result: " + e.error.Error() }
func (e ResultError) Unwrap() error   { return e.error }
func (e ArgumentError) Unwrap() error { return e.error }

func (b *Binding) Invoke(input protoreflect.Message) (*dynamicpb.Message, error) {
	if input == nil || input.Descriptor() != b.input {
		return nil, ArgumentError{fmt.Errorf("unexpected input message")}
	}
	args := make([]reflect.Value, len(b.params))
	for i, param := range b.params {
		value, err := param.Decode(input)
		if err != nil {
			return nil, ArgumentError{fmt.Errorf("argument %d: %w", i+1, err)}
		}
		args[i] = value
	}
	results := b.call(args)
	if b.hasError {
		if last := results[len(results)-1]; !last.IsNil() {
			return nil, last.Interface().(error)
		}
	}
	output := dynamicpb.NewMessage(b.output)
	if b.result != nil {
		if err := b.result.Encode(output, results[0]); err != nil {
			return nil, ResultError{err}
		}
	}
	return output, nil
}
