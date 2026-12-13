package worker

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/reflect/protodesc"
	"google.golang.org/protobuf/types/descriptorpb"
	"google.golang.org/protobuf/types/dynamicpb"

	"github.com/miinhho/go-mapper/internal/binding"
	"github.com/miinhho/go-mapper/internal/contract"
	"github.com/miinhho/go-mapper/internal/protobuf"
)

func TestOptionalWireFieldsStillRequireValidArguments(t *testing.T) {
	integer := contract.Value{Kind: "int32"}
	sig := contract.Signature{Params: []contract.Value{integer}, Result: integer}
	schema, err := protobuf.Schema([]contract.Signature{sig})
	if err != nil {
		t.Fatal(err)
	}
	service, err := protobuf.Service(schema)
	if err != nil {
		t.Fatal(err)
	}
	c := binaryCodec(protobuf.OptionalOnly(service.ParentFile()))
	if !c.UnmarshalOptions.AllowPartial || !c.MarshalOptions.AllowPartial {
		t.Fatal("unexpected required-field scan for worker schema")
	}

	router := http.NewServeMux()
	fn := binding.Function{Signature: sig, Target: func(value int32) int32 { return value }}
	if err := MountConnect(router, []binding.Function{fn}, schema); err != nil {
		t.Fatal(err)
	}
	for _, data := range [][]byte{nil, {0x08, 0x80}} {
		req := httptest.NewRequest(http.MethodPost, "/gomapper.Worker/Call0", bytes.NewReader(data))
		req.Header.Set("Content-Type", "application/proto")
		req.Header.Set("Connect-Protocol-Version", "1")
		response := httptest.NewRecorder()
		router.ServeHTTP(response, req)
		if response.Code != http.StatusBadRequest {
			t.Fatalf("input %x: got status %d, body %s", data, response.Code, response.Body)
		}
	}
}

func TestNestedRequiredFieldKeepsStrictBinaryCodec(t *testing.T) {
	required := &descriptorpb.DescriptorProto{
		Name: proto.String("Nested"),
		Field: []*descriptorpb.FieldDescriptorProto{{
			Name: proto.String("value"), Number: proto.Int32(1),
			Label: descriptorpb.FieldDescriptorProto_LABEL_REQUIRED.Enum(),
			Type:  descriptorpb.FieldDescriptorProto_TYPE_INT32.Enum(),
		}},
	}
	file, err := protodesc.NewFile(&descriptorpb.FileDescriptorProto{
		Name: proto.String("strict.proto"), Syntax: proto.String("proto2"),
		MessageType: []*descriptorpb.DescriptorProto{{
			Name: proto.String("Outer"), NestedType: []*descriptorpb.DescriptorProto{required},
		}},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	c := binaryCodec(protobuf.OptionalOnly(file))
	msg := dynamicpb.NewMessage(file.Messages().Get(0).Messages().Get(0))
	if err := c.UnmarshalRead(t.Context(), bytes.NewReader(nil), msg); err == nil {
		t.Fatal("accepted missing required input")
	}
	if err := c.MarshalWrite(t.Context(), io.Discard, msg); err == nil {
		t.Fatal("accepted missing required output")
	}
}

func TestConnectPassesRequestContext(t *testing.T) {
	type key struct{}
	sig := contract.Signature{Name: "Observe", Context: true, Result: contract.Value{Kind: "void"}}
	schema, err := protobuf.Schema([]contract.Signature{sig})
	if err != nil {
		t.Fatal(err)
	}
	var observed any
	fn := binding.Function{
		Signature: sig,
		Target: func(ctx context.Context) {
			observed = ctx.Value(key{})
		},
	}
	router := http.NewServeMux()
	if err := MountConnect(router, []binding.Function{fn}, schema); err != nil {
		t.Fatal(err)
	}

	ctx := context.WithValue(t.Context(), key{}, "request")
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/gomapper.Worker/Call0", nil)
	req.Header.Set("Content-Type", "application/proto")
	req.Header.Set("Connect-Protocol-Version", "1")
	response := httptest.NewRecorder()
	router.ServeHTTP(response, req)
	if response.Code != http.StatusOK || observed != "request" {
		t.Fatalf("context value %v, status %d, body %s", observed, response.Code, response.Body)
	}
}
