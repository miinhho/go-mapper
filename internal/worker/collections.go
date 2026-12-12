package worker

import (
	"fmt"
	"reflect"
	"unicode/utf8"

	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/dynamicpb"

	"github.com/miinhho/go-mapper/internal/contract"
)

func decodeCollection(typ contract.Value, wrapper protoreflect.Message, out reflect.Value) error {

	list := wrapper.Get(wrapper.Descriptor().Fields().Get(0)).List()
	switch typ.Kind {
	case "array":
		if list.Len() != out.Len() {
			return fmt.Errorf("expected array length %d", out.Len())
		}
	case "map":
		out.Set(reflect.MakeMapWithSize(out.Type(), list.Len()))
	case "slice":
		out.Set(reflect.MakeSlice(out.Type(), list.Len(), list.Len()))
	}
	for i := range list.Len() {
		item := list.Get(i)
		if typ.Kind == "map" {
			entry := item.Message()
			fields := entry.Descriptor().Fields()
			value := reflect.New(out.Type().Elem()).Elem()
			if err := decodeProto(*typ.Element, protoField(entry, fields.Get(0)), value); err != nil {
				return err
			}
			out.SetMapIndex(reflect.ValueOf(entry.Get(fields.Get(1)).String()), value)
			continue
		}
		if typ.Element.Nullable() {
			entry := item.Message()
			item = protoField(entry, entry.Descriptor().Fields().Get(0))
		}
		if err := decodeProto(*typ.Element, item, out.Index(i)); err != nil {
			return fmt.Errorf("slice element %d: %w", i, err)
		}
	}

	return nil
}

func encodeCollection(typ contract.Value, value reflect.Value, field protoreflect.FieldDescriptor) (protoreflect.Value, error) {
	wrapper := dynamicpb.NewMessage(field.Message())
	items := wrapper.Descriptor().Fields().Get(0)
	list := wrapper.Mutable(items).List()
	if typ.Kind == "map" {
		iter := value.MapRange()
		for iter.Next() {
			key := iter.Key().String()
			if !utf8.ValidString(key) {
				return protoreflect.Value{}, fmt.Errorf("invalid UTF-8 map key")
			}
			entry, err := encodeEntry(*typ.Element, iter.Value(), items)
			if err != nil {
				return protoreflect.Value{}, fmt.Errorf("map key %q: %w", key, err)
			}
			entry.Set(entry.Descriptor().Fields().Get(1), protoreflect.ValueOfString(key))
			list.Append(protoreflect.ValueOfMessage(entry))
		}
		return protoreflect.ValueOfMessage(wrapper), nil
	}
	for i := range value.Len() {
		if typ.Element.Nullable() {
			entry, err := encodeEntry(*typ.Element, value.Index(i), items)
			if err != nil {
				return protoreflect.Value{}, fmt.Errorf("element %d: %w", i, err)
			}
			list.Append(protoreflect.ValueOfMessage(entry))
			continue
		}
		item, err := encodeProto(*typ.Element, value.Index(i), items)
		if err != nil {
			return protoreflect.Value{}, fmt.Errorf("slice element %d: %w", i, err)
		}
		list.Append(item)
	}
	return protoreflect.ValueOfMessage(wrapper), nil

}

func encodeEntry(typ contract.Value, value reflect.Value, field protoreflect.FieldDescriptor) (protoreflect.Message, error) {
	entry := dynamicpb.NewMessage(field.Message())
	member := field.Message().Fields().Get(0)
	wire, err := encodeProto(typ, value, member)
	if err != nil {
		return nil, err
	}
	if wire.IsValid() {
		entry.Set(member, wire)
	}
	return entry, nil
}
