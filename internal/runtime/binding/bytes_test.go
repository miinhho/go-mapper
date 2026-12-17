package binding

import (
	"bytes"
	"testing"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/proto"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
)

func TestRequestBytesOwnership(t *testing.T) {
	type buffer []byte
	data := contract.Value{Kind: "bytes"}
	sig := contract.Signature{Params: []contract.Value{data}, Result: data}
	desc := method(t, sig)
	in := desc.Input().Fields().Get(0)
	out := desc.Output().Fields().Get(0)

	var retained buffer
	fn := func(arg buffer) buffer {
		if cap(arg) != len(arg) {
			t.Fatal("argument exposed extra capacity")
		}
		if len(arg) > 0 {
			arg[0]++
		}
		retained = arg
		return arg
	}
	b, err := (Function{sig, fn}).Compile(desc)
	if err != nil {
		t.Fatal(err)
	}

	for _, input := range [][]byte{nil, {}, {41, 42}} {
		sender := b.NewRequest()
		if input != nil {
			sender.Set(in, protoreflect.ValueOfBytes(input))
		}
		wire, err := proto.Marshal(sender)
		if err != nil {
			t.Fatal(err)
		}
		original := bytes.Clone(wire)
		received := b.NewRequest()
		if err := proto.Unmarshal(wire, received); err != nil {
			t.Fatal(err)
		}
		owned := received.Get(in).Bytes()
		response, err := b.Invoke(t.Context(), received, nil)
		if err != nil {
			t.Fatal(err)
		}
		if (retained == nil) != (input == nil) || response.Has(out) != (input != nil) {
			t.Fatalf("lost byte presence for %#v", input)
		}
		if !bytes.Equal(wire, original) {
			t.Fatal("target modified transport buffer")
		}
		if len(input) > 0 {
			if &retained[0] != &owned[0] {
				t.Fatal("binding copied the decoded field")
			}
			clear(wire)
			received.Reset()
			if !bytes.Equal(retained, []byte{42, 42}) || !bytes.Equal(response.Get(out).Bytes(), retained) {
				t.Fatal("retained or returned bytes changed after the request was released")
			}
		}
	}
}
