package analyzer

import (
	"fmt"
	"go/types"
	"reflect"
	"strings"
	"unicode/utf8"

	"github.com/miinhho/go-mapper/internal/contract"
)

func (w *typeWalk) structType(typ *types.Struct, qualify types.Qualifier) (mappedType, error) {
	value := contract.Value{Kind: "struct"}
	depth := 1
	excluded := 0
	names := make(map[string]bool)
	add := func(field contract.Field) error {
		if names[field.Name] {
			return fmt.Errorf("field %s repeats property name %q", field.GoName, field.Name)
		}
		names[field.Name] = true
		value.Fields = append(value.Fields, field)
		return nil
	}

	for i := range typ.NumFields() {
		field := typ.Field(i)
		tag := reflect.StructTag(typ.Tag(i)).Get("json")
		if tag == "-" {
			excluded++
			continue
		}
		if !field.Exported() && !field.Embedded() {
			continue
		}
		if !field.Exported() && !exposesFields(field.Type(), make(map[*types.Struct]bool)) {
			continue
		}

		name, err := propertyName(tag)
		if err != nil {
			return mappedType{}, fmt.Errorf("field %s: %w", field.Name(), err)
		}
		if !field.Exported() {
			// Reflection can set exported children of a private value embed,
			// but cannot allocate a private pointer or set the whole embed.
			if _, pointer := field.Type().Underlying().(*types.Pointer); pointer || name != "" {
				return mappedType{}, fmt.Errorf("cannot set unexported embedded field %s", field.Name())
			}
		}

		// A promoted group can contribute zero fields. A named property
		// or a pointer still needs a representable value of its own.
		promote := field.Embedded() && name == ""
		visit := w.subtree
		if promote {
			visit = w.resolve
		}
		member, err := visit(field.Type(), qualify)
		if promote && err == nil && member.value.Ref != 0 {
			// Promotion removes the named wrapper. Analyze its fields in
			// place so recursive links still target a complete record.
			member, err = w.resolve(field.Type().Underlying(), qualify)
		}
		if err != nil {
			return mappedType{}, fmt.Errorf("field %s: %w", field.Name(), err)
		}
		depth = max(depth, 1+member.depth)

		// Keep pointer presence and named tags explicit. Prefix paths on a
		// copy so another use of the cached member retains its own indices.
		if promote && member.value.Kind == "struct" {
			if member.excluded {
				excluded++
			}
			for _, child := range member.value.Fields {
				child.Index = append([]int{i}, child.Index...)
				if err := add(child); err != nil {
					return mappedType{}, err
				}
			}
			continue
		}

		if name == "" {
			name = field.Name()
		}
		if err := add(contract.Field{GoName: field.Name(), Name: name, Index: []int{i}, Value: member.value}); err != nil {
			return mappedType{}, err
		}
	}
	return mappedType{value: value, depth: depth, excluded: excluded > 0 && excluded == typ.NumFields()}, nil
}

// Private embeds with no visible descendants are implementation details.
func exposesFields(typ types.Type, seen map[*types.Struct]bool) bool {
	if pointer, ok := typ.Underlying().(*types.Pointer); ok {
		typ = pointer.Elem()
	}
	record, ok := typ.Underlying().(*types.Struct)
	if !ok || seen[record] {
		return false
	}
	seen[record] = true
	for i := range record.NumFields() {
		field := record.Field(i)
		if reflect.StructTag(record.Tag(i)).Get("json") == "-" {
			continue
		}
		if field.Exported() || (field.Embedded() && exposesFields(field.Type(), seen)) {
			return true
		}
	}
	return false
}

func propertyName(tag string) (string, error) {
	name, options, hasOptions := strings.Cut(tag, ",")
	if hasOptions {
		// JSON omission rules do not affect required fields in a Go call.
		for option := range strings.SplitSeq(options, ",") {
			if option != "omitempty" && option != "omitzero" {
				return "", fmt.Errorf("unsupported JSON tag options")
			}
		}
	}
	if !utf8.ValidString(name) {
		return "", fmt.Errorf("invalid UTF-8 property name")
	}
	return name, nil
}
