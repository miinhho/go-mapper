// Package codec links a Go type to a protobuf field once per binding.
package codec

import (
	"fmt"
	"reflect"
	"slices"

	"google.golang.org/protobuf/reflect/protoreflect"

	"github.com/miinhho/go-mapper/internal/contract"
)

// Codec is immutable after compilation. Each invocation owns its Go values
// and messages, including any nested containers.
type Codec struct {
	field    protoreflect.FieldDescriptor
	target   reflect.Type
	kind     string
	nullable bool
	conversion
}

type conversion struct {
	decode func(protoreflect.Value, reflect.Value) error
	encode func(reflect.Value) (protoreflect.Value, error)
}

// Compile validates a singular field of a request, response or nested message.
func Compile(typ contract.Value, target reflect.Type, field protoreflect.FieldDescriptor) (Codec, error) {
	return compiler{}.compile(typ, target, field)
}

// CompileArgument consumes byte slices owned exclusively by a decoded worker
// request. Callers that reuse messages or share buffers should use Compile.
func CompileArgument(typ contract.Value, target reflect.Type, field protoreflect.FieldDescriptor) (Codec, error) {
	return compiler{ownBytes: true}.compile(typ, target, field)
}

type compiler struct {
	ownBytes bool
}

func (p compiler) compile(typ contract.Value, target reflect.Type, field protoreflect.FieldDescriptor) (Codec, error) {
	if target == nil || field == nil || !field.HasPresence() {
		return Codec{}, fmt.Errorf("expected Go type and singular field with presence for %s", typ.Kind)
	}
	conv, err := p.compileValue(typ, target, field)
	if err != nil {
		return Codec{}, err
	}
	return Codec{field: field, target: target, kind: typ.Kind, nullable: typ.Nullable(), conversion: conv}, nil
}

func (c Codec) Decode(message protoreflect.Message) (reflect.Value, error) {
	out := reflect.New(c.target).Elem()
	return out, c.read(message, out)
}

func (c Codec) read(message protoreflect.Message, out reflect.Value) error {
	if !message.Has(c.field) {
		if c.nullable {
			return nil
		}
		return fmt.Errorf("missing %s", c.kind)
	}
	return c.decode(message.Get(c.field), out)
}

func (c Codec) slot(value reflect.Value) (protoreflect.Value, error) {
	if c.nullable && value.IsNil() {
		return protoreflect.Value{}, nil
	}
	return c.encode(value)
}

func (c Codec) Encode(message protoreflect.Message, value reflect.Value) error {
	wire, err := c.slot(value)
	if err != nil {
		return err
	}
	if wire.IsValid() {
		message.Set(c.field, wire)
	} else {
		message.Clear(c.field)
	}
	return nil
}

func (p compiler) compileValue(typ contract.Value, target reflect.Type, field protoreflect.FieldDescriptor) (conversion, error) {
	switch typ.Kind {
	case "pointer":
		if target.Kind() != reflect.Pointer || typ.Element == nil || typ.Element.Nullable() {
			return conversion{}, fmt.Errorf("invalid pointer contract for %v", target)
		}
		elem := target.Elem()
		child, err := p.compileValue(*typ.Element, elem, field)
		if err != nil {
			return conversion{}, err
		}
		return conversion{
			decode: func(input protoreflect.Value, out reflect.Value) error {
				ptr := reflect.New(elem)
				if err := child.decode(input, ptr.Elem()); err != nil {
					return err
				}
				out.Set(ptr)
				return nil
			},
			encode: func(value reflect.Value) (protoreflect.Value, error) { return child.encode(value.Elem()) },
		}, nil
	case "struct", "slice", "array", "map":
		if target.Kind().String() != typ.Kind || field.Kind() != protoreflect.MessageKind {
			return conversion{}, fmt.Errorf("expected %s and wrapper message, got %v and %v", typ.Kind, target, field.Kind())
		}
		if typ.Kind == "struct" {
			return p.compileStruct(typ, target, field.Message())
		}
		return p.compileCollection(typ, target, field.Message())
	default:
		conv, err := compileScalar(typ.Kind, target, field.Kind())
		if err == nil && p.ownBytes && field.Kind() == protoreflect.BytesKind {
			conv.decode = takeBytes
		}
		return conv, err
	}
}

type member struct {
	codec Codec
	index []int
	name  string
}

// Use the analyzer's exact path: two embedded structs can promote fields
// with identical Go names but distinct property tags. Only value embeds
// are traversable without allocating or losing a nil parent.
func resolveField(target reflect.Type, field contract.Field) (reflect.StructField, bool) {
	if len(field.Index) == 0 {
		sf, ok := target.FieldByName(field.GoName)
		return sf, ok && sf.IsExported() && len(sf.Index) == 1
	}

	var sf reflect.StructField
	for depth, index := range field.Index {
		if target.Kind() != reflect.Struct || index < 0 || index >= target.NumField() {
			return reflect.StructField{}, false
		}
		sf = target.Field(index)
		if depth < len(field.Index)-1 && !sf.Anonymous {
			return reflect.StructField{}, false
		}
		target = sf.Type
	}
	sf.Index = slices.Clone(field.Index)
	return sf, sf.IsExported() && sf.Name == field.GoName
}

func (p compiler) compileStruct(typ contract.Value, target reflect.Type, desc protoreflect.MessageDescriptor) (conversion, error) {
	fields := desc.Fields()
	if fields.Len() != len(typ.Fields) {
		return conversion{}, fmt.Errorf("%v: wrong field count", target)
	}
	members := make([]member, len(typ.Fields))
	for i, field := range typ.Fields {
		sf, ok := resolveField(target, field)
		if !ok {
			return conversion{}, fmt.Errorf("%v: invalid field %q", target, field.GoName)
		}
		c, err := p.compile(field.Value, sf.Type, fields.Get(i))
		if err != nil {
			return conversion{}, fmt.Errorf("field %q: %w", field.Name, err)
		}
		members[i] = member{c, sf.Index, field.Name}
	}
	wrap := recordEncoder(desc)
	return conversion{
		decode: func(input protoreflect.Value, out reflect.Value) error {
			msg := input.Message()
			for _, m := range members {
				if err := m.codec.read(msg, out.FieldByIndex(m.index)); err != nil {
					return fmt.Errorf("field %q: %w", m.name, err)
				}
			}
			return nil
		},
		encode: func(value reflect.Value) (protoreflect.Value, error) {
			slots := make([]protoreflect.Value, len(members))
			for i, m := range members {
				slot, err := m.codec.slot(value.FieldByIndex(m.index))
				if err != nil {
					return protoreflect.Value{}, fmt.Errorf("field %q: %w", m.name, err)
				}
				slots[i] = slot
			}
			return wrap(slots), nil
		},
	}, nil
}
