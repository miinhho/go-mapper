package binding

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"sync/atomic"

	"github.com/miinhho/go-mapper/internal/codec"
	"github.com/miinhho/go-mapper/internal/contract"
	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/dynamicpb"
)

type Exchange func(context.Context, byte, uint64, uint64, []byte) (byte, []byte, error)

const (
	invoke byte = iota + 1
	next
	closeIterator
	yieldItem
	invokeWithError
	nextWithError
)
const (
	okReply byte = iota
	userError
	end
	fatalError
)
const retained = 1 << 52

func (b *Binding) compileInput(t reflect.Type, i int, p contract.Value) (*outputBinding, error) {
	if t.Kind() != reflect.Func || t.NumIn() != 1 || t.NumOut() != 0 || p.Element == nil {
		return nil, errors.New("invalid iterator")
	}
	y := t.In(0)
	if y.Kind() != reflect.Func || y.NumOut() != 1 || y.Out(0) != reflect.TypeFor[bool]() || (y.NumIn() != 1 && (y.NumIn() != 2 || y.In(1) != reflect.TypeFor[error]())) {
		return nil, errors.New("invalid iterator yield")
	}
	o := &outputBinding{input: true, callback: t, hasError: y.NumIn() == 2}
	o.reply = b.input.Messages().ByName(protoreflect.Name(fmt.Sprintf("Reply%d", i)))
	if o.reply == nil || o.reply.Fields().Len() != 1 {
		return nil, errors.New("invalid iterator schema")
	}
	c, err := codec.CompileArgument(*p.Element, y.In(0), o.reply.Fields().Get(0))
	o.results = []codec.Codec{c}
	return o, err
}

func (o *outputBinding) compileReply(input protoreflect.MessageDescriptor, i int, p contract.Value, t reflect.Type) error {
	o.reply = input.Messages().ByName(protoreflect.Name(fmt.Sprintf("Reply%d", i)))
	n := t.NumOut()
	if n > 0 && t.Out(n-1) == reflect.TypeFor[error]() {
		n--
		o.hasError = true
	}
	if o.reply == nil || o.reply.Fields().Len() != n || (n > 0 && p.Element == nil) {
		return errors.New("inconsistent callback results")
	}
	for j := range n {
		value := *p.Element
		if value.Kind == "tuple" {
			value = value.Fields[j].Value
		}
		c, err := codec.CompileArgument(value, t.Out(j), o.reply.Fields().Get(j))
		if err != nil {
			return err
		}
		o.results = append(o.results, c)
	}
	return nil
}

func (o *outputBinding) decode(data []byte, values []reflect.Value) (err error) {
	// UnmarshalText can panic on a goroutine outside the worker dispatcher.
	defer func() {
		if recover() != nil {
			err = errors.New("callback reply decoding panicked")
		}
	}()
	if len(o.results) == 0 && len(data) == 0 {
		return nil
	}
	result := dynamicpb.NewMessage(o.reply)
	if err := proto.Unmarshal(data, result); err != nil {
		return err
	}
	for i, c := range o.results {
		v, err := c.Decode(result)
		if err != nil {
			return err
		}
		values[i] = v
	}
	return nil
}

func (b *Binding) InvokeRemote(ctx context.Context, input protoreflect.Message, exchange Exchange) (*dynamicpb.Message, error) {
	if ctx == nil || !b.Streaming() || exchange == nil || input == nil || input.Descriptor() != b.input {
		return nil, ArgumentError{errors.New("expected stream, context, request and exchange")}
	}
	ids := input.Get(b.input.Fields().ByName("targets")).List()
	if ids.Len() != len(b.params)+1 {
		return nil, errors.New("invalid callback targets")
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	e := &emission{ctx: ctx, cancel: cancel, output: b.output, exchange: exchange, targets: make([]uint64, ids.Len())}
	for i := range ids.Len() {
		id := ids.Get(i).Uint()
		var out *outputBinding
		if i < len(b.params) {
			out = b.params[i].callback
		} else {
			out = b.iterator
		}
		if (id == 0) != (out == nil) || id >= (1<<53) || (id >= retained && (out.input || out.iterator)) {
			return nil, errors.New("invalid callback target")
		}
		e.targets[i] = id
	}
	return b.invoke(ctx, input, e)
}

func (e *emission) fail(err error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.err == nil {
		e.err = err
		if e.cancel != nil {
			e.cancel()
		}
	}
}

func (e *emission) remote(o *outputBinding, target uint64) reflect.Value {
	// Retained handlers have their own lifetime. Never capture the parent's
	// request, context, other callbacks or wait group in the retained closure.
	if target >= retained {
		e = &emission{ctx: context.Background(), output: e.output, exchange: e.exchange}
	}
	var iteration atomic.Uint64
	return reflect.MakeFunc(o.callback, func(args []reflect.Value) []reflect.Value {
		results := make([]reflect.Value, o.callback.NumOut())
		for i := range results {
			results[i] = reflect.Zero(o.callback.Out(i))
		}
		e.mu.Lock()
		if e.closed || e.err != nil || e.ctx.Err() != nil {
			e.mu.Unlock()
			if o.hasError && !o.input {
				results[len(results)-1] = reflect.ValueOf(context.Canceled)
			}
			return results
		}
		e.active.Add(1)
		e.mu.Unlock()
		defer e.active.Done()
		if o.input {
			e.consume(o, target, iteration.Add(1), args[0])
			return nil
		}
		msg, err := o.prepare(e.output, args)
		var data []byte
		if err == nil {
			data, err = proto.Marshal(msg)
		}
		if err == nil {
			err = e.ctx.Err()
		}
		if err == nil {
			kind := invoke
			if o.hasError {
				kind = invokeWithError
			}
			if o.iterator {
				kind = yieldItem
			}
			var status byte
			status, data, err = e.exchange(e.ctx, kind, target, 0, data)
			if err == nil {
				err = e.ctx.Err()
			}
			if err == nil {
				switch {
				case status == userError && o.hasError:
					results[len(results)-1] = reflect.ValueOf(errors.New(string(data)))
					return results
				case status != okReply:
					err = errors.New(string(data))
					if target >= retained && status == fatalError {
						e.fail(err)
					}
				case o.iterator:
					results[0] = reflect.ValueOf(true)
				default:
					err = o.decode(data, results)
				}
			}
		}
		if err != nil {
			// Only a terminal reply closes a listener. A local encoding or capacity error affects one invocation.
			if target < retained {
				e.fail(err)
			}
			for i := range results {
				results[i] = reflect.Zero(o.callback.Out(i))
			}
			if o.hasError {
				results[len(results)-1] = reflect.ValueOf(err)
			}
		}
		return results
	})
}

func (e *emission) consume(o *outputBinding, target, ref uint64, yield reflect.Value) {
	for e.ctx.Err() == nil {
		kind := next
		if o.hasError {
			kind = nextWithError
		}
		status, data, err := e.exchange(e.ctx, kind, target, ref, nil)
		if err != nil {
			e.fail(err)
			return
		}
		if e.ctx.Err() != nil {
			return
		}
		args := []reflect.Value{reflect.Zero(yield.Type().In(0))}
		if o.hasError {
			args = append(args, reflect.Zero(yield.Type().In(1)))
		}
		switch status {
		case end:
			return
		case userError:
			if o.hasError {
				args[1] = reflect.ValueOf(errors.New(string(data)))
				yield.Call(args)
				return
			}
			e.fail(errors.New(string(data)))
			return
		case okReply:
			if err := o.decode(data, args); err != nil {
				e.fail(err)
				return
			}
		default:
			e.fail(errors.New(string(data)))
			return
		}
		if !yield.Call(args)[0].Bool() {
			status, data, err = e.exchange(e.ctx, closeIterator, target, ref, nil)
			if err != nil {
				e.fail(err)
			} else if status != okReply {
				e.fail(errors.New(string(data)))
			}
			return
		}
	}
}
