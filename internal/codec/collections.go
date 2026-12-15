package codec

import (
	"fmt"
	"reflect"
	"unicode/utf8"

	"google.golang.org/protobuf/reflect/protoreflect"
	"google.golang.org/protobuf/types/dynamicpb"

	"github.com/miinhho/go-mapper/internal/contract"
)

func (p compiler) compileCollection(typ contract.Value, target reflect.Type, desc protoreflect.MessageDescriptor) (conversion, error) {
	fields := desc.Fields()
	if typ.Element == nil || fields.Len() != 1 || !fields.Get(0).IsList() {
		return conversion{}, fmt.Errorf("invalid %s wrapper for %v", typ.Kind, target)
	}
	items := fields.Get(0)
	if typ.Kind == "map" {
		return p.compileMap(*typ.Element, target, desc, items)
	}
	array := typ.Kind == "array"
	if array {
		if typ.Length == nil {
			return conversion{}, fmt.Errorf("missing array length for %v", target)
		}
		if int64(target.Len()) != *typ.Length {
			return conversion{}, fmt.Errorf("conflicting array length %d for %v", *typ.Length, target)
		}
	}
	child, err := p.compileItem(*typ.Element, target.Elem(), items)
	if err != nil {
		return conversion{}, err
	}
	return conversion{
		decode: func(input protoreflect.Value, out reflect.Value, depth int) error {
			if depth >= contract.MaxValueDepth {
				return errDepth
			}
			list := input.Message().Get(items).List()
			if array {
				if list.Len() != out.Len() {
					return fmt.Errorf("expected array length %d", out.Len())
				}
			} else {
				out.Set(reflect.MakeSlice(target, list.Len(), list.Len()))
			}
			for i := range list.Len() {
				if err := child.decode(list.Get(i), out.Index(i), depth+1); err != nil {
					return fmt.Errorf("slice element %d: %w", i, err)
				}
			}
			return nil
		},
		encode: func(value reflect.Value, path encodePath) (protoreflect.Value, error) {
			if path.depth >= contract.MaxValueDepth {
				return protoreflect.Value{}, errDepth
			}
			if err := path.countSlots(value.Len()); err != nil {
				return protoreflect.Value{}, err
			}
			wrapper := dynamicpb.NewMessage(desc)
			list := wrapper.Mutable(items).List()
			for i := range value.Len() {
				item, err := child.encode(value.Index(i), path.child())
				if err != nil {
					return protoreflect.Value{}, fmt.Errorf("slice element %d: %w", i, err)
				}
				list.Append(item)
			}
			return protoreflect.ValueOfMessage(wrapper), nil
		},
	}, nil
}

// Repeated protobuf values cannot be absent. Nullable elements use a
// one-field entry message to keep a nil element distinct from zero.
func (p compiler) compileItem(typ contract.Value, target reflect.Type, items protoreflect.FieldDescriptor) (conversion, error) {
	if !typ.Nullable() {
		return p.compileValue(typ, target, items)
	}
	entry := items.Message()
	if entry == nil || entry.Fields().Len() != 1 {
		return conversion{}, fmt.Errorf("invalid nullable element wrapper")
	}
	child, err := p.compile(typ, target, entry.Fields().Get(0))
	if err != nil {
		return conversion{}, err
	}
	wrap := recordEncoder(entry)
	return conversion{
		decode: func(input protoreflect.Value, out reflect.Value, depth int) error {
			return child.read(input.Message(), out, depth)
		},
		encode: func(value reflect.Value, path encodePath) (protoreflect.Value, error) {
			slot, err := child.slot(value, path)
			if err != nil {
				return protoreflect.Value{}, err
			}
			return wrap([]protoreflect.Value{slot}), nil
		},
	}, nil
}

func (p compiler) compileMap(elem contract.Value, target reflect.Type, desc protoreflect.MessageDescriptor, items protoreflect.FieldDescriptor) (conversion, error) {
	entry := items.Message()
	keyType := target.Key()
	if keyType.Kind() != reflect.String || entry == nil || entry.Fields().Len() != 2 {
		return conversion{}, fmt.Errorf("invalid map entry for %v", target)
	}
	keyField := entry.Fields().Get(1)
	if !keyField.HasPresence() || keyField.Kind() != protoreflect.StringKind {
		return conversion{}, fmt.Errorf("expected string map key")
	}
	child, err := p.compile(elem, target.Elem(), entry.Fields().Get(0))
	if err != nil {
		return conversion{}, err
	}
	wrap := recordEncoder(entry)
	return conversion{
		decode: func(input protoreflect.Value, out reflect.Value, depth int) error {
			if depth >= contract.MaxValueDepth {
				return errDepth
			}
			list := input.Message().Get(items).List()
			out.Set(reflect.MakeMapWithSize(target, list.Len()))
			// SetMapIndex copies the key. Reuse its typed slot for named strings too.
			key := reflect.New(keyType).Elem()
			for i := range list.Len() {
				msg := list.Get(i).Message()
				if !msg.Has(keyField) {
					return fmt.Errorf("missing map key at %d", i)
				}

				text := msg.Get(keyField).String()
				if !utf8.ValidString(text) {
					return fmt.Errorf("invalid UTF-8 map key at %d", i)
				}
				key.SetString(text)
				if out.MapIndex(key).IsValid() {
					return fmt.Errorf("duplicate map key %q", text)
				}

				value := reflect.New(child.target).Elem()
				if err := child.read(msg, value, depth+1); err != nil {
					return fmt.Errorf("map key %q: %w", text, err)
				}
				out.SetMapIndex(key, value)
			}
			return nil
		},
		encode: func(value reflect.Value, path encodePath) (protoreflect.Value, error) {
			if path.depth >= contract.MaxValueDepth {
				return protoreflect.Value{}, errDepth
			}
			if err := path.countSlots(value.Len()); err != nil {
				return protoreflect.Value{}, err
			}
			wrapper := dynamicpb.NewMessage(desc)
			list := wrapper.Mutable(items).List()
			iter := value.MapRange()
			for iter.Next() {
				key := iter.Key().String()
				if err := path.countBytes(len(key)); err != nil {
					return protoreflect.Value{}, err
				}
				if !utf8.ValidString(key) {
					return protoreflect.Value{}, fmt.Errorf("invalid UTF-8 map key")
				}
				slot, err := child.slot(iter.Value(), path.child())
				if err != nil {
					return protoreflect.Value{}, fmt.Errorf("map key %q: %w", key, err)
				}
				list.Append(wrap([]protoreflect.Value{slot, protoreflect.ValueOfString(key)}))
			}
			return protoreflect.ValueOfMessage(wrapper), nil
		},
	}, nil
}
