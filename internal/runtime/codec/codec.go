// Package codec links a Go type to a protobuf field once per binding.
package codec

import (
	"fmt"
	"reflect"
	"slices"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
)

// Codec is immutable after compilation. Each invocation owns its Go values
// and messages, including any nested containers.
type Codec struct {
	field     protoreflect.FieldDescriptor
	target    reflect.Type
	kind      string
	nullable  bool
	recursive bool
	conversion
}

var errDepth = fmt.Errorf("value exceeds %d levels of nesting", contract.MaxValueDepth)

var errExpansion = fmt.Errorf("value exceeds %d recursive records", contract.MaxRecursiveRecords)

var errSlots = fmt.Errorf("recursive value exceeds %d fields and collection entries", contract.MaxRecursiveSlots)
var errBytes = fmt.Errorf("recursive value exceeds %d bytes of text and binary data", contract.MaxRecursiveBytes)

type expansion struct{ records, slots, bytes int }

// Siblings share counters. Only descendants of a recursive record are
// charged, so a flat slice beside a tree keeps its ordinary limits.
type encodePath struct {
	depth    int
	budget   *expansion
	inRecord bool
}

func (p encodePath) child() encodePath {
	p.depth++
	return p
}

func (p *encodePath) countRecord() error {
	p.inRecord = true
	p.budget.records++
	if p.budget.records > contract.MaxRecursiveRecords {
		return errExpansion
	}
	return nil
}

func (p encodePath) countSlots(n int) error {
	if p.inRecord {
		if n > contract.MaxRecursiveSlots-p.budget.slots {
			return errSlots
		}
		p.budget.slots += n
	}
	return nil
}

func (p encodePath) countBytes(n int) error {
	if p.inRecord {
		if n > contract.MaxRecursiveBytes-p.budget.bytes {
			return errBytes
		}
		p.budget.bytes += n
	}
	return nil
}

// Depth counts composite values. Pointers and protobuf entry wrappers do
// not add a level to the user's value.
type conversion struct {
	decode func(protoreflect.Value, reflect.Value, int) error
	encode func(reflect.Value, encodePath) (protoreflect.Value, error)
}

// Compile validates a singular field of a request, response or nested message.
func Compile(typ contract.Value, target reflect.Type, field protoreflect.FieldDescriptor) (Codec, error) {
	return compiler{}.root(typ, target, field)
}

// CompileArgument consumes byte slices owned exclusively by a decoded worker
// request. Callers that reuse messages or share buffers should use Compile.
func CompileArgument(typ contract.Value, target reflect.Type, field protoreflect.FieldDescriptor) (Codec, error) {
	return compiler{ownBytes: true}.root(typ, target, field)
}

type structBinding struct {
	ref    int
	target reflect.Type
	desc   protoreflect.MessageDescriptor
	conversion
	parent *structBinding
}

type compiler struct {
	active    *structBinding
	ownBytes  bool
	recursive *bool
}

func (p compiler) root(typ contract.Value, target reflect.Type, field protoreflect.FieldDescriptor) (Codec, error) {
	var recursive bool
	p.recursive = &recursive
	c, err := p.compile(typ, target, field)
	c.recursive = recursive
	return c, err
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
	return out, c.read(message, out, 0)
}

func (c Codec) read(message protoreflect.Message, out reflect.Value, depth int) error {
	if !message.Has(c.field) {
		if c.nullable {
			return nil
		}
		return fmt.Errorf("missing %s", c.kind)
	}
	return c.decode(message.Get(c.field), out, depth)
}

func (c Codec) slot(value reflect.Value, path encodePath) (protoreflect.Value, error) {
	if c.nullable && value.IsNil() {
		return protoreflect.Value{}, nil
	}
	return c.encode(value, path)
}

func (c Codec) Encode(message protoreflect.Message, value reflect.Value) error {
	var path encodePath
	if c.recursive {
		path.budget = new(expansion)
	}
	wire, err := c.slot(value, path)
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
	case "ref":
		for record := p.active; record != nil; record = record.parent {
			if record.ref == typ.Ref && record.target == target && record.desc == field.Message() {
				return record.conversion, nil
			}
		}
		return conversion{}, fmt.Errorf("invalid struct reference %d for %v", typ.Ref, target)
	case "dynamic":
		*p.recursive = true
		return compileDynamic(target, field)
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
			decode: func(input protoreflect.Value, out reflect.Value, depth int) error {
				ptr := reflect.New(elem)
				if err := child.decode(input, ptr.Elem(), depth); err != nil {
					return err
				}
				out.Set(ptr)
				return nil
			},
			encode: func(value reflect.Value, path encodePath) (protoreflect.Value, error) {
				return child.encode(value.Elem(), path)
			},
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
		if err == nil && typ.Kind == "rawJSON" {
			conv = rawJSON(conv)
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
func resolveField(target reflect.Type, field contract.Field) (reflect.Type, error) {
	if len(field.Index) == 0 {
		return nil, fmt.Errorf("missing index path for field %q", field.GoName)
	}

	for depth, index := range field.Index {
		if target.Kind() != reflect.Struct || index < 0 || index >= target.NumField() {
			break
		}
		sf := target.Field(index)
		if depth == len(field.Index)-1 {
			if sf.IsExported() && sf.Name == field.GoName {
				return sf.Type, nil
			}
			break
		}
		if !sf.Anonymous {
			break
		}
		target = sf.Type
	}
	return nil, fmt.Errorf("invalid index path %v for field %q", field.Index, field.GoName)
}

func (p compiler) compileStruct(typ contract.Value, target reflect.Type, desc protoreflect.MessageDescriptor) (conversion, error) {
	fields := desc.Fields()
	if fields.Len() != len(typ.Fields) {
		return conversion{}, fmt.Errorf("%v: wrong field count", target)
	}
	members := make([]member, len(typ.Fields))
	// Bind the field slots before compiling their codecs so a child can
	// refer back to the same immutable record, including through a container.
	record := structConversion(desc, members, typ.Ref != 0)
	if typ.Ref != 0 {
		*p.recursive = true
		p.active = &structBinding{typ.Ref, target, desc, record, p.active}
	}
	for i, field := range typ.Fields {
		fieldType, err := resolveField(target, field)
		if err != nil {
			return conversion{}, fmt.Errorf("%v: %w", target, err)
		}
		c, err := p.compile(field.Value, fieldType, fields.Get(i))
		if err != nil {
			return conversion{}, fmt.Errorf("field %q: %w", field.Name, err)
		}
		members[i] = member{c, slices.Clone(field.Index), field.Name}
	}
	return record, nil
}

func structConversion(desc protoreflect.MessageDescriptor, members []member, recursive bool) conversion {
	wrap := recordEncoder(desc)
	return conversion{
		decode: func(input protoreflect.Value, out reflect.Value, depth int) error {
			if depth >= contract.MaxValueDepth {
				return errDepth
			}
			msg := input.Message()
			for _, m := range members {
				if err := m.codec.read(msg, out.FieldByIndex(m.index), depth+1); err != nil {
					return fmt.Errorf("field %q: %w", m.name, err)
				}
			}
			return nil
		},
		encode: func(value reflect.Value, path encodePath) (protoreflect.Value, error) {
			if path.depth >= contract.MaxValueDepth {
				return protoreflect.Value{}, errDepth
			}
			if recursive {
				if err := path.countRecord(); err != nil {
					return protoreflect.Value{}, err
				}
			}
			if err := path.countSlots(len(members)); err != nil {
				return protoreflect.Value{}, err
			}
			slots := make([]protoreflect.Value, len(members))
			for i, m := range members {
				slot, err := m.codec.slot(value.FieldByIndex(m.index), path.child())
				if err != nil {
					return protoreflect.Value{}, fmt.Errorf("field %q: %w", m.name, err)
				}
				slots[i] = slot
			}
			return wrap(slots), nil
		},
	}
}
