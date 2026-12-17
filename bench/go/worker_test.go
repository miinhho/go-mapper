package bench

import (
	"bytes"
	"context"
	"reflect"
	"testing"

	"github.com/miinhho/go-mapper/internal/runtime/binding"
	"github.com/miinhho/go-mapper/internal/runtime/codec"
	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/protobuf"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/dynamicpb"
)

type payload struct {
	name  string
	value reflect.Value
	fn    binding.Function
}

func echo[T any](name string, typ contract.Value, value T) payload {
	return payload{
		name:  name,
		value: reflect.ValueOf(value),
		fn: binding.Function{
			Signature: contract.Signature{Context: true, Params: []contract.Value{typ}, Result: typ},
			Target:    func(ctx context.Context, arg T) (T, error) { return arg, ctx.Err() },
		},
	}
}

func payloads() []payload {
	type row struct {
		ID     int64
		Label  string
		Scores []int32
	}
	integer := contract.Value{Kind: "int32"}
	record := contract.Value{Kind: "struct", StructID: 1, Fields: []contract.Field{
		{Name: "id", GoName: "ID", Index: []int{0}, Value: contract.Value{Kind: "int64"}},
		{Name: "label", GoName: "Label", Index: []int{1}, Value: contract.Value{Kind: "string"}},
		{Name: "scores", GoName: "Scores", Index: []int{2}, Value: contract.Value{Kind: "slice", Element: &integer}},
	}}
	nested := contract.Value{Kind: "slice", Element: &contract.Value{Kind: "pointer", Element: &record}}
	rows := make([]*row, 32)
	for i := range rows {
		if i%8 != 0 {
			rows[i] = &row{ID: int64(i), Label: "서울", Scores: []int32{-3, 0, 2, 10}}
		}
	}

	return []payload{
		echo("Scalar", integer, int32(42)),
		echo("Nested", nested, rows),
		echo("Bytes64KiB", contract.Value{Kind: "bytes"}, bytes.Repeat([]byte{0, 255}, 32*1024)),
	}
}

func (p payload) method(b *testing.B) protoreflect.MethodDescriptor {
	b.Helper()
	schema, err := protobuf.Schema([]contract.Signature{p.fn.Signature})
	if err != nil {
		b.Fatal(err)
	}
	service, err := protobuf.Service(schema)
	if err != nil {
		b.Fatal(err)
	}
	return service.Methods().Get(0)
}

func (p payload) fieldCodec(b *testing.B, message protoreflect.MessageDescriptor) codec.Codec {
	b.Helper()
	c, err := codec.Compile(p.fn.Result, p.value.Type(), message.Fields().Get(0))
	if err != nil {
		b.Fatal(err)
	}
	return c
}

func (p payload) check(b *testing.B, got reflect.Value, err error) {
	b.Helper()
	if err != nil {
		b.Fatal(err)
	}
	if !reflect.DeepEqual(got.Interface(), p.value.Interface()) {
		b.Fatal("echo changed the payload")
	}
}

// Measure the compiled field conversion independently of envelope creation,
// protobuf serialization and transport. Encode replaces the same field each time.
func BenchmarkCodecEncode(b *testing.B) {
	for _, p := range payloads() {
		b.Run(p.name, func(b *testing.B) {
			input := p.method(b).Input()
			c := p.fieldCodec(b, input)
			request := dynamicpb.NewMessage(input)
			b.ReportAllocs()

			for b.Loop() {
				if err := c.Encode(request, p.value); err != nil {
					b.Fatal(err)
				}
			}

			got, err := c.Decode(request)
			p.check(b, got, err)
		})
	}
}

func BenchmarkCodecDecode(b *testing.B) {
	for _, p := range payloads() {
		b.Run(p.name, func(b *testing.B) {
			input := p.method(b).Input()
			c := p.fieldCodec(b, input)
			request := dynamicpb.NewMessage(input)
			if err := c.Encode(request, p.value); err != nil {
				b.Fatal(err)
			}

			var got reflect.Value
			var err error
			b.ReportAllocs()
			for b.Loop() {
				got, err = c.Decode(request)
				if err != nil {
					b.Fatal(err)
				}
			}

			p.check(b, got, err)
		})
	}
}

// Invoke includes argument decoding, context injection, reflection, error
// handling and response construction on an already compiled worker binding.
func BenchmarkBinding(b *testing.B) {
	for _, p := range wireCases() {
		b.Run(p.name, func(b *testing.B) {
			method := p.method(b)
			bound, err := p.fn.Compile(method)
			if err != nil {
				b.Fatal(err)
			}
			request := p.request(b, method.Input())

			ctx := b.Context()
			var response *dynamicpb.Message
			b.ReportAllocs()
			for b.Loop() {
				response, err = bound.Invoke(ctx, request, nil)
				if err != nil {
					b.Fatal(err)
				}
			}

			got, err := p.fieldCodec(b, method.Output()).Decode(response)
			p.check(b, got, err)
		})
	}
}
