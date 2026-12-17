package bench

import (
	"math"
	"reflect"
	"testing"

	"github.com/miinhho/go-mapper/bench/fixture"
	"github.com/miinhho/go-mapper/internal/runtime/binding"
	"github.com/miinhho/go-mapper/internal/runtime/codec"
	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/proto"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/dynamicpb"
)

func BenchmarkDirect(b *testing.B) {
	b.Run("Add", func(b *testing.B) {
		var result int32
		for b.Loop() {
			result = fixture.Add(10, 20)
		}
		if result != 30 {
			b.Fatal(result)
		}
	})
}

type wireCase struct {
	payload
	args []reflect.Value
}

func wireCases() []wireCase {
	integer := contract.Value{Kind: "int32"}
	add := payload{
		name: "Add", value: reflect.ValueOf(int32(30)),
		fn: binding.Function{
			Signature: contract.Signature{Params: []contract.Value{integer, integer}, Result: integer},
			Target:    fixture.Add,
		},
	}
	cases := []wireCase{{add, []reflect.Value{reflect.ValueOf(int32(10)), reflect.ValueOf(int32(20))}}}
	for _, p := range payloads() {
		cases = append(cases, wireCase{p, []reflect.Value{p.value}})
	}
	return cases
}

func (c wireCase) request(b *testing.B, input protoreflect.MessageDescriptor) *dynamicpb.Message {
	b.Helper()
	request := dynamicpb.NewMessage(input)
	for i, arg := range c.args {
		field, err := codec.Compile(c.fn.Params[i], arg.Type(), input.Fields().Get(i))
		if err != nil {
			b.Fatal(err)
		}
		if err := field.Encode(request, arg); err != nil {
			b.Fatal(err)
		}
	}
	return request
}

func (c wireCase) checkResponse(b *testing.B, data []byte) {
	b.Helper()
	output := c.method(b).Output()
	response := dynamicpb.NewMessage(output)
	if err := proto.Unmarshal(data, response); err != nil {
		b.Fatal(err)
	}
	got, err := c.fieldCodec(b, output).Decode(response)
	c.check(b, got, err)
}

// The worker marshals an already populated response and unmarshals a fresh request.
func BenchmarkMarshal(b *testing.B) {
	for _, c := range wireCases() {
		b.Run(c.name, func(b *testing.B) {
			output := c.method(b).Output()
			response := dynamicpb.NewMessage(output)
			if err := c.fieldCodec(b, output).Encode(response, c.value); err != nil {
				b.Fatal(err)
			}
			var data []byte
			var err error
			for b.Loop() {
				data, err = proto.Marshal(response)
				if err != nil {
					b.Fatal(err)
				}
			}
			c.checkResponse(b, data)
		})
	}
}

func BenchmarkUnmarshal(b *testing.B) {
	for _, c := range wireCases() {
		b.Run(c.name, func(b *testing.B) {
			input := c.method(b).Input()
			request := c.request(b, input)
			data, err := proto.Marshal(request)
			if err != nil {
				b.Fatal(err)
			}
			var got *dynamicpb.Message
			for b.Loop() {
				got = dynamicpb.NewMessage(input)
				if err := proto.Unmarshal(data, got); err != nil {
					b.Fatal(err)
				}
			}
			if !proto.Equal(got, request) {
				b.Fatal("request changed during unmarshal")
			}
		})
	}
}

// Measure the complete Go wire-to-wire call without transport or scheduling.
func BenchmarkProtobufBinding(b *testing.B) {
	for _, c := range wireCases() {
		b.Run(c.name, func(b *testing.B) {
			method := c.method(b)
			bound, err := c.fn.Compile(method)
			if err != nil {
				b.Fatal(err)
			}
			data, err := proto.Marshal(c.request(b, method.Input()))
			if err != nil {
				b.Fatal(err)
			}

			ctx := b.Context()
			decode := proto.UnmarshalOptions{AllowPartial: true}
			encode := proto.MarshalOptions{AllowPartial: true, UseCachedSize: true}
			var reply []byte
			for b.Loop() {
				input := bound.NewRequest()
				if err := decode.Unmarshal(data, input); err != nil {
					b.Fatal(err)
				}
				output, err := bound.Invoke(ctx, input, nil)
				if err != nil {
					b.Fatal(err)
				}
				if encode.Size(output) > math.MaxInt32 {
					b.Fatal("response exceeds payload limit")
				}
				reply, err = encode.Marshal(output)
				if err != nil {
					b.Fatal(err)
				}
			}
			c.checkResponse(b, reply)
		})
	}
}
