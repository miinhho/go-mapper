package binding

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"sync/atomic"

	"github.com/miinhho/go-mapper/internal/runtime/codec"
	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/protocol"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/proto"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/dynamicpb"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/known/wrapperspb"
)

func (b *Binding) compileInput(t reflect.Type, i int, p contract.Value) (*operation, error) {
	if t.Kind() != reflect.Func || t.NumIn() != 1 || t.NumOut() != 0 || p.Element == nil {
		return nil, errors.New("invalid iterator")
	}
	y := t.In(0)
	if !validYield(y) {
		return nil, errors.New("invalid iterator yield")
	}
	o := &operation{kind: protocol.Next, callback: t}
	if y.NumIn() == 2 {
		o.kind = protocol.NextWithError
	}
	o.reply = b.input.Messages().ByName(protoreflect.Name(fmt.Sprintf("Reply%d", i)))
	if o.reply == nil || o.reply.Fields().Len() != 1 {
		return nil, errors.New("invalid iterator schema")
	}
	c, err := codec.CompileArgument(*p.Element, y.In(0), o.reply.Fields().Get(0))
	o.results = []codec.Codec{c}
	return o, err
}

func (o *operation) compileReply(input protoreflect.MessageDescriptor, i int, p contract.Value, t reflect.Type) error {
	o.reply = input.Messages().ByName(protoreflect.Name(fmt.Sprintf("Reply%d", i)))
	n := t.NumOut()
	if n > 0 && t.Out(n-1) == reflect.TypeFor[error]() {
		n--
		o.kind = protocol.InvokeWithError
	}
	if n == 0 && p.Element == nil {
		return nil
	}
	if o.reply == nil || o.reply.Fields().Len() != n || p.Element == nil || (p.Element.Kind == "tuple" && len(p.Element.Fields) != n) {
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

func (o *operation) decode(data []byte, values []reflect.Value) (err error) {
	// UnmarshalText can panic on a goroutine outside the worker dispatcher.
	defer func() {
		if recover() != nil {
			err = errors.New("callback reply decoding panicked")
		}
	}()
	if len(o.results) == 0 {
		if len(data) != 0 {
			return errors.New("unexpected callback result")
		}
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

func (e *emission) begin() bool {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed || e.err != nil || e.ctx.Err() != nil {
		return false
	}
	e.active.Add(1)
	return true
}

func (o *operation) rejected(err error) []reflect.Value {
	results := make([]reflect.Value, o.callback.NumOut())
	for i := range results {
		results[i] = reflect.Zero(o.callback.Out(i))
	}
	if o.kind == protocol.InvokeWithError {
		results[len(results)-1] = reflect.ValueOf(err)
	}
	return results
}

func (e *emission) callback(o *operation, target protocol.Target) reflect.Value {
	if target.Listener() {
		// A listener cannot keep its registration call or its arguments alive.
		e = &emission{ctx: context.Background(), exchange: e.exchange}
	}
	var iteration atomic.Uint64
	return reflect.MakeFunc(o.callback, func(args []reflect.Value) []reflect.Value {
		if !e.begin() {
			return o.rejected(context.Canceled)
		}
		defer e.active.Done()
		if o.input() {
			e.consume(o, target, iteration.Add(1), args[0])
			return nil
		}
		results, err := e.send(o, target, args)
		if err != nil {
			// A listener survives local encoding and capacity failures.
			if !target.Listener() {
				e.fail(err)
			}
			return o.rejected(err)
		}
		return results
	})
}

func (e *emission) send(o *operation, target protocol.Target, args []reflect.Value) ([]reflect.Value, error) {
	msg, err := o.prepare(args)
	if err != nil {
		return nil, err
	}
	// MarshalText may have called another callback and canceled this call.
	if err = e.ctx.Err(); err != nil {
		return nil, err
	}
	reply, err := e.exchange(e.ctx, protocol.Operation{Kind: o.kind, Target: target, Payload: msg})
	if err != nil {
		return nil, err
	}
	if err = e.ctx.Err(); err != nil {
		return nil, err
	}
	if reply.Status != protocol.OK {
		err = errors.New(string(reply.Data))
		if reply.Status == protocol.UserError && o.kind == protocol.InvokeWithError {
			return o.rejected(err), nil
		}
		if reply.Status == protocol.FatalError && target.Listener() {
			e.fail(err)
		}
		return nil, err
	}
	if o.kind == protocol.YieldItem {
		return []reflect.Value{reflect.ValueOf(true)}, nil
	}
	results := make([]reflect.Value, o.callback.NumOut())
	if o.kind == protocol.InvokeWithError {
		results[len(results)-1] = reflect.Zero(reflect.TypeFor[error]())
	}
	err = o.decode(reply.Data, results)
	// A custom Go decoder can reject a value after TypeScript has accepted
	// it. Only detached callbacks lack an outer call to carry this error.
	if err != nil && target.Listener() {
		// Custom errors need not be valid UTF-8 or fit into a single frame.
		detail := fmt.Sprint(err)
		if len(detail) > 4096 {
			detail = detail[:4096] + "…"
		}
		notice, notifyErr := e.exchange(e.ctx, protocol.Operation{Kind: protocol.InvalidListenerResult, Target: target, Payload: wrapperspb.String(strings.ToValidUTF8(detail, "�"))})
		if notifyErr == nil && notice.Status == protocol.FatalError {
			e.fail(err)
		}
	}
	return results, err
}

func (e *emission) consume(o *operation, target protocol.Target, ref uint64, yield reflect.Value) {
	for e.ctx.Err() == nil {
		reply, err := e.exchange(e.ctx, protocol.Operation{Kind: o.kind, Target: target, Iteration: ref})
		if err != nil {
			e.fail(err)
			return
		}
		if e.ctx.Err() != nil {
			return
		}
		args := []reflect.Value{reflect.Zero(yield.Type().In(0))}
		if o.kind == protocol.NextWithError {
			args = append(args, reflect.Zero(yield.Type().In(1)))
		}
		switch reply.Status {
		case protocol.End:
			return
		case protocol.UserError:
			if o.kind == protocol.NextWithError {
				args[1] = reflect.ValueOf(errors.New(string(reply.Data)))
				yield.Call(args)
				return
			}
			e.fail(errors.New(string(reply.Data)))
			return
		case protocol.OK:
			if err := o.decode(reply.Data, args); err != nil {
				e.fail(err)
				return
			}
		default:
			e.fail(errors.New(string(reply.Data)))
			return
		}
		if !yield.Call(args)[0].Bool() {
			reply, err = e.exchange(e.ctx, protocol.Operation{Kind: protocol.CloseIterator, Target: target, Iteration: ref})
			if err != nil {
				e.fail(err)
			} else if reply.Status != protocol.OK {
				e.fail(errors.New(string(reply.Data)))
			}
			return
		}
	}
}
