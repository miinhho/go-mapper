package worker

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"strings"
	"testing"

	"github.com/miinhho/go-mapper/internal/runtime/binding"
	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/protobuf"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/proto"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/descriptorpb"
)

func fixture(t *testing.T, target func(context.Context, []byte) ([]byte, error)) *dispatcher {
	t.Helper()
	data := contract.Value{Kind: "bytes"}
	sig := contract.Signature{Name: "Echo", Context: true, Params: []contract.Value{data}, Result: data}
	schema, err := protobuf.Schema([]contract.Signature{sig})
	if err != nil {
		t.Fatal(err)
	}
	d, err := compile(Package{Functions: []binding.Function{{Signature: sig, Target: target}}, Schema: schema})
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func (r response) send(req responder, options proto.MarshalOptions) error {
	_, err := r.sendFrame(req, options)
	return err
}

type testRequest struct {
	loan               []byte
	disconnected       bool
	loanErr, commitErr error
	committed          bool
	reason             string
}

func (r *testRequest) Loan(size int) ([]byte, bool, error) {
	if r.disconnected || r.loanErr != nil {
		return nil, false, r.loanErr
	}
	if size > 0 {
		r.loan = make([]byte, size)
	}
	return r.loan, true, nil
}

func (r *testRequest) Commit(code uint32) error {
	if code != 0 {
		return errors.New("unexpected success code")
	}
	r.committed = true
	return r.commitErr
}

func (r *testRequest) Respond(code uint32, data []byte) error {
	if r.disconnected {
		return errors.New("attempted to respond after disconnect")
	}
	if code != 1 {
		return errors.New("unexpected failure code")
	}
	r.reason = string(data)
	return nil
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
	req := new(testRequest)
	if err := result.send(req, d.encode); err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(retained, []byte{42}) || !req.committed || !bytes.Equal(req.loan, []byte{0x0a, 1, 42}) {
		t.Fatalf("borrowed request escaped decoding: got %v, result %+v", retained, result)
	}
}

func TestResponseAtPayloadLimit(t *testing.T) {
	// The protobuf tag and length count toward the limit for a successful
	// response. An error is sent as its raw UTF-8 bytes.
	wire := []byte{0x0a, 1, 42}
	for _, reason := range []string{"", "bad"} {
		d := fixture(t, func(_ context.Context, data []byte) ([]byte, error) {
			if reason != "" {
				return nil, errors.New(reason)
			}
			return data, nil
		})
		call, err := d.prepare(0, wire)
		if err != nil {
			t.Fatal(err)
		}
		req := new(testRequest)
		sent, err := d.invoke(t.Context(), call, len(wire)).sendFrame(req, d.encode)
		if err != nil || sent != (reason == "") || req.committed != sent || req.reason != reason {
			t.Fatalf("at limit, reason %q: sent=%v request=%+v error=%v", reason, sent, req, err)
		}
		if sent && !bytes.Equal(req.loan, wire) {
			t.Fatalf("encoded response %x, want %x", req.loan, wire)
		}
	}
}

func TestResponseLoanFailures(t *testing.T) {
	d := fixture(t, func(_ context.Context, data []byte) ([]byte, error) { return data, nil })
	call, err := d.prepare(0, []byte{0x0a, 1, 42})
	if err != nil {
		t.Fatal(err)
	}
	result := d.invoke(t.Context(), call, 64)
	for _, req := range []*testRequest{
		{disconnected: true},
		{loanErr: errors.New("loan failed")},
		{commitErr: errors.New("commit failed")},
	} {
		want := req.loanErr
		if req.commitErr != nil {
			want = req.commitErr
		}
		if sent, err := result.sendFrame(req, d.encode); sent || !errors.Is(err, want) || req.committed != (req.commitErr != nil) {
			t.Fatalf("unexpected loan outcome: %+v, err %v", req, err)
		}
	}
	// An undersized loan would make MarshalAppend allocate a replacement;
	// an oversized one would expose unwritten bytes. Neither can be committed.
	for _, size := range []int{result.size - 1, result.size + 1} {
		req := new(testRequest)
		changed := result
		changed.size = size
		if err := changed.send(req, d.encode); err != nil || req.reason == "" || req.committed {
			t.Fatalf("published incomplete response: %+v, err %v", req, err)
		}
	}
}

func TestEmptyResponseCanCommitNilLoan(t *testing.T) {
	sig := contract.Signature{Name: "Void", Result: contract.Value{Kind: "void"}}
	schema, err := protobuf.Schema([]contract.Signature{sig})
	if err != nil {
		t.Fatal(err)
	}
	d, err := compile(Package{Functions: []binding.Function{{Signature: sig, Target: func() {}}}, Schema: schema})
	if err != nil {
		t.Fatal(err)
	}
	call, err := d.prepare(0, nil)
	if err != nil {
		t.Fatal(err)
	}
	req := new(testRequest)
	if err := d.invoke(t.Context(), call, 64).send(req, d.encode); err != nil || !req.committed || req.loan != nil {
		t.Fatalf("empty response failed: %+v, err %v", req, err)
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
	d, err := compile(Package{Functions: []binding.Function{fn}, Schema: schema})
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
	if result := d.invoke(t.Context(), missing, 64); !strings.Contains(result.reason, "argument 1") {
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
		req := new(testRequest)
		if err := result.send(req, d.encode); err != nil {
			t.Fatal(err)
		}
		if reason == "" {
			if !req.committed || !bytes.Equal(req.loan, wire) {
				t.Fatal("failed to recover after invalid calls")
			}
		} else if req.committed || req.reason != reason {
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
	d, err := compile(Package{Schema: base64.StdEncoding.EncodeToString(wire)})
	if err != nil {
		t.Fatal(err)
	}
	if d.decode.AllowPartial || d.encode.AllowPartial {
		t.Fatal("required input or output might be skipped")
	}
}

func TestDispatchAcrossPackageSchemas(t *testing.T) {
	pkg := func(path, kind string, target any) Package {
		sig := contract.Signature{Name: "Parse", Result: contract.Value{Kind: kind}}
		schema, err := protobuf.Schema([]contract.Signature{sig})
		if err != nil {
			t.Fatal(err)
		}
		return Package{Path: path, Functions: []binding.Function{{Signature: sig, Target: target}}, Schema: schema}
	}
	d, err := compile(pkg("z", "string", func() string { return "z" }), pkg("a", "bool", func() bool { return true }))
	if err != nil {
		t.Fatal(err)
	}
	for index, want := range map[uint32][]byte{0: {10, 1, 'z'}, 1: {8, 1}} {
		c, err := d.prepare(index, nil)
		if err != nil {
			t.Fatal(err)
		}
		req := new(testRequest)
		if err = d.invoke(t.Context(), c, 64).send(req, d.encode); err != nil || !req.committed || !bytes.Equal(req.loan, want) {
			t.Fatalf("method %d: %+v, %v", index, req, err)
		}
	}
}
