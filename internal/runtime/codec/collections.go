package codec

import (
	"fmt"
	"reflect"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/dynamicpb"
)

func (p compiler) compileCollection(typ contract.Value, target reflect.Type, desc protoreflect.MessageDescriptor) (conversion, error) {
	fields := desc.Fields()
	if typ.Element == nil || fields.Len() != 1 || !fields.Get(0).IsList() {
		return conversion{}, fmt.Errorf("invalid %s wrapper for %v", typ.Kind, target)
	}
	items := fields.Get(0)
	if typ.Kind == "map" {
		return p.compileMap(typ, target, desc, items)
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

func (p compiler) compileMap(typ contract.Value, target reflect.Type, desc protoreflect.MessageDescriptor, items protoreflect.FieldDescriptor) (conversion, error) {
	entry := items.Message()
	keyType := target.Key()
	if !typ.Key.IsMapKey() || entry == nil || entry.Fields().Len() != 2 {
		return conversion{}, fmt.Errorf("invalid map entry for %v", target)
	}
	keyCodec, err := p.compile(*typ.Key, keyType, entry.Fields().Get(1))
	if err != nil {
		return conversion{}, fmt.Errorf("map key: %w", err)
	}
	child, err := p.compile(*typ.Element, target.Elem(), entry.Fields().Get(0))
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
			// SetMapIndex copies the key, so all entries can share a typed slot.
			key := reflect.New(keyType).Elem()
			for i := range list.Len() {
				msg := list.Get(i).Message()
				if err := keyCodec.read(msg, key, depth+1); err != nil {
					return fmt.Errorf("map key at %d: %w", i, err)
				}
				if out.MapIndex(key).IsValid() {
					return fmt.Errorf("duplicate map key %v", msg.Get(keyCodec.field))
				}

				value := reflect.New(child.target).Elem()
				if err := child.read(msg, value, depth+1); err != nil {
					return fmt.Errorf("map key %v: %w", msg.Get(keyCodec.field), err)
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
				key, err := keyCodec.encode(iter.Key(), path.child())
				if err != nil {
					return protoreflect.Value{}, fmt.Errorf("map key: %w", err)
				}
				slot, err := child.slot(iter.Value(), path.child())
				if err != nil {
					return protoreflect.Value{}, fmt.Errorf("map key %v: %w", key, err)
				}
				list.Append(wrap([]protoreflect.Value{slot, key}))
			}
			return protoreflect.ValueOfMessage(wrapper), nil
		},
	}, nil
}
