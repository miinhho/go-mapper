package codec

import (
	"reflect"
	"testing"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/proto"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/dynamicpb"
)

func TestNestedRecords(t *testing.T) {
	type row struct {
		ID     int32
		Values []int32
	}
	number := contract.Value{Kind: "int32"}
	item := contract.Value{Kind: "struct", Fields: []contract.Field{
		{Name: "ID", GoName: "ID", Index: []int{0}, Value: number},
		{Name: "Values", GoName: "Values", Index: []int{1}, Value: contract.Value{Kind: "slice", Element: &number}},
	}}
	typ := contract.Value{Kind: "slice", Element: &contract.Value{Kind: "pointer", Element: &item}}
	field := fieldFor(t, typ)
	rows := []*row{nil, {}, {Values: []int32{}}, {ID: 1, Values: []int32{-1, 0, 1}}}
	c, err := Compile(typ, reflect.TypeOf(rows), field)
	if err != nil {
		t.Fatal(err)
	}
	msg := dynamicpb.NewMessage(field.ContainingMessage())
	if err := c.Encode(msg, reflect.ValueOf(rows)); err != nil {
		t.Fatal(err)
	}
	wire, err := proto.Marshal(msg)
	if err != nil {
		t.Fatal(err)
	}
	decoded := msg.New()
	if err := proto.Unmarshal(wire, decoded.Interface()); err != nil {
		t.Fatal(err)
	}
	if !proto.Equal(msg, decoded.Interface()) || !proto.Equal(msg, proto.Clone(msg)) {
		t.Fatal("nested fields changed during transport or clone")
	}
	got, err := c.Decode(decoded)
	if err != nil || !reflect.DeepEqual(got.Interface(), rows) {
		t.Fatalf("decoded %v, %v", got, err)
	}

	items := field.Message().Fields().Get(0)
	value := items.Message().Fields().Get(0)
	id := value.Message().Fields().Get(0)
	list := msg.Get(field).Message().Get(items).List()
	first := list.Get(0).Message()
	second := list.Get(1).Message()
	if first.Has(value) || !second.Get(value).Message().Has(id) {
		t.Fatal("nil and explicit zero lost presence")
	}
	first.Mutable(value).Message().Set(id, protoreflect.ValueOfInt32(12))
	second.Get(value).Message().Set(id, protoreflect.ValueOfInt32(7))
	if first.Get(value).Message().Get(id).Int() != 12 || second.Get(value).Message().Get(id).Int() != 7 {
		t.Fatal("mutating one entry affected another")
	}
	second.Clear(value)
	if second.Has(value) || !first.Has(value) {
		t.Fatal("incorrect presence after clearing entry")
	}
}
