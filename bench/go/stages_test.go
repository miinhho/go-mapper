package bench

import (
	"bytes"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/dynamicpb"

	"github.com/miinhho/go-mapper/bench/fixture"
	"github.com/miinhho/go-mapper/internal/binding"
	"github.com/miinhho/go-mapper/internal/codec"
	"github.com/miinhho/go-mapper/internal/contract"
	"github.com/miinhho/go-mapper/internal/protobuf"
	"github.com/miinhho/go-mapper/internal/worker"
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

// Includes dispatch, protobuf, binding and a fresh recorder per response.
// Excludes socket I/O, HTTP parsing and the outer session middleware.
func BenchmarkConnectHandler(b *testing.B) {
	for _, c := range wireCases() {
		b.Run(c.name, func(b *testing.B) {
			schema, err := protobuf.Schema([]contract.Signature{c.fn.Signature})
			if err != nil {
				b.Fatal(err)
			}
			router := http.NewServeMux()
			if err := worker.MountConnect(router, []binding.Function{c.fn}, schema); err != nil {
				b.Fatal(err)
			}
			data, err := proto.Marshal(c.request(b, c.method(b).Input()))
			if err != nil {
				b.Fatal(err)
			}
			req := httptest.NewRequest(http.MethodPost, "/gomapper.Worker/Call0", bytes.NewReader(data))
			req.Header.Set("Content-Type", "application/proto")
			req.Header.Set("Connect-Protocol-Version", "1")

			var rec *httptest.ResponseRecorder
			for b.Loop() {
				req.Body = io.NopCloser(bytes.NewReader(data))
				rec = httptest.NewRecorder()
				router.ServeHTTP(rec, req)
				if rec.Code != http.StatusOK {
					b.Fatal(rec.Code, rec.Body.String())
				}
			}
			c.checkResponse(b, rec.Body.Bytes())
		})
	}
}
