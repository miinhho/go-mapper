package worker

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"strings"
	"testing"

	"google.golang.org/protobuf/proto"
	"google.golang.org/protobuf/types/descriptorpb"

	"github.com/miinhho/go-mapper/internal/binding"
	"github.com/miinhho/go-mapper/internal/contract"
	"github.com/miinhho/go-mapper/internal/protobuf"
)

func fixture(t *testing.T, target func(context.Context, []byte) ([]byte, error)) *dispatcher {
	t.Helper()
	data := contract.Value{Kind: "bytes"}
	sig := contract.Signature{Name: "Echo", Context: true, Params: []contract.Value{data}, Result: data}
	schema, err := protobuf.Schema([]contract.Signature{sig})
	if err != nil {
		t.Fatal(err)
	}
	d, err := compile([]binding.Function{{Signature: sig, Target: target}}, schema)
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func TestArgumentOwnershipAndContext(t *testing.T) {
	type key struct{}
	ctx := context.WithValue(t.Context(), key{}, "request")
	var retained []byte
	d := fixture(t, func(got context.Context, data []byte) ([]byte, error) {
		if got.Value(key{}) != "request" {
			t.Fatal("lost request context")
		}
		retained = data
		return data, nil
	})
	wire := []byte{0x0a, 1, 42}
	call, err := d.prepare(0, wire)
	if err != nil {
		t.Fatal(err)
	}
	clear(wire)
	result := d.invoke(ctx, call, 64)
	if !bytes.Equal(retained, []byte{42}) || result.code != 0 || !bytes.Equal(result.data, []byte{0x0a, 1, 42}) {
		t.Fatalf("borrowed request escaped decoding: got %v, result %+v", retained, result)
	}
}

func TestOptionalFieldsStillRequireArguments(t *testing.T) {
	integer := contract.Value{Kind: "int32"}
	sig := contract.Signature{Params: []contract.Value{integer}, Result: integer}
	schema, err := protobuf.Schema([]contract.Signature{sig})
	if err != nil {
		t.Fatal(err)
	}
	fn := binding.Function{Signature: sig, Target: func(value int32) int32 { return value }}
	d, err := compile([]binding.Function{fn}, schema)
	if err != nil {
		t.Fatal(err)
	}
	if !d.decode.AllowPartial || !d.encode.AllowPartial {
		t.Fatal("unexpected required-field scan for optional schema")
	}
	missing, err := d.prepare(0, nil)
	if err != nil {
		t.Fatal(err)
	}
	if result := d.invoke(t.Context(), missing, 64); result.code != 1 || !bytes.Contains(result.data, []byte("argument 1")) {
		t.Fatalf("missing required argument: %+v", result)
	}
}

func TestWorkerIsolatesFailures(t *testing.T) {
	d := fixture(t, func(_ context.Context, data []byte) ([]byte, error) {
		switch data[0] {
		case 1:
			panic("private")
		case 2:
			return make([]byte, 64), nil
		case 3:
			return nil, errors.New("fixture error")
		case 4:
			return nil, errors.New(strings.Repeat("x", 65))
		}
		return data, nil
	})
	if _, err := d.prepare(1, nil); err == nil {
		t.Fatal("unknown method accepted")
	}
	if _, err := d.prepare(0, []byte{0x0a, 3}); err == nil {
		t.Fatal("malformed request accepted")
	}

	for arg, reason := range []string{"Go function panicked", "response exceeds protobuf size limit", "fixture error", "Go worker error exceeds payload limit", ""} {
		wire := []byte{0x0a, 1, byte(arg + 1)}
		call, err := d.prepare(0, wire)
		if err != nil {
			t.Fatal(err)
		}
		result := d.invoke(t.Context(), call, 64)
		if reason == "" {
			if result.code != 0 || !bytes.Equal(result.data, wire) {
				t.Fatal("failed to recover after invalid calls")
			}
		} else if result.code != 1 || string(result.data) != reason {
			t.Fatalf("argument %d: got %+v, wanted %q", arg+1, result, reason)
		}
	}
}

func TestNestedRequiredFieldKeepsStrictCodec(t *testing.T) {
	required := &descriptorpb.DescriptorProto{
		Name: proto.String("Nested"),
		Field: []*descriptorpb.FieldDescriptorProto{{
			Name: proto.String("value"), Number: proto.Int32(1),
			Label: descriptorpb.FieldDescriptorProto_LABEL_REQUIRED.Enum(),
			Type:  descriptorpb.FieldDescriptorProto_TYPE_INT32.Enum(),
		}},
	}
	wire, err := proto.Marshal(&descriptorpb.FileDescriptorProto{
		Name: proto.String("strict.proto"), Syntax: proto.String("proto2"),
		MessageType: []*descriptorpb.DescriptorProto{{
			Name: proto.String("Outer"), NestedType: []*descriptorpb.DescriptorProto{required},
		}},
		Service: []*descriptorpb.ServiceDescriptorProto{{Name: proto.String("Worker")}},
	})
	if err != nil {
		t.Fatal(err)
	}
	d, err := compile(nil, base64.StdEncoding.EncodeToString(wire))
	if err != nil {
		t.Fatal(err)
	}
	if d.decode.AllowPartial || d.encode.AllowPartial {
		t.Fatal("required input or output might be skipped")
	}
}
