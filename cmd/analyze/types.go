package main

import (
	"fmt"
	"go/types"
	"reflect"
	"strings"
	"unicode/utf8"

	"github.com/miinhho/go-mapper/internal/bridge"
)

// Signatures are serialized as trees for the JS runtime. Count cached subtrees
// at every use so sharing during analysis cannot hide an oversized result.
const maxExpandedValues = 8192

type mappedType struct {
	value bridge.Value
	size  int
}

type typeWalk struct {
	seen  map[types.Type]bool
	cache map[types.Type]mappedType
	count int
}

func valueType(typ types.Type, qualify types.Qualifier, seen map[types.Type]bool) (bridge.Value, error) {
	walk := typeWalk{seen: seen, cache: make(map[types.Type]mappedType)}
	return walk.visit(typ, qualify)
}

func (w *typeWalk) visit(typ types.Type, qualify types.Qualifier) (bridge.Value, error) {
	goType := types.Unalias(typ)
	if w.seen[goType] {
		return bridge.Value{}, fmt.Errorf("recursive Go type %s is unsupported", types.TypeString(typ, qualify))
	}
	if len(w.seen) >= 128 {
		return bridge.Value{}, fmt.Errorf("Go type exceeds 128 levels of nesting; simplify the exported type")
	}
	cached, ok := w.cache[goType]
	if w.count+max(1, cached.size) > maxExpandedValues {
		return bridge.Value{}, fmt.Errorf("Go type exceeds %d expanded values; simplify the exported type", maxExpandedValues)
	}
	if ok {
		w.count += cached.size
		return cached.value, nil
	}
	start := w.count
	w.count++
	w.seen[goType] = true
	value, err := w.mapType(typ, qualify)
	delete(w.seen, goType)
	if err == nil {
		w.cache[goType] = mappedType{value, w.count - start}
	}
	return value, err
}

func (w *typeWalk) mapType(typ types.Type, qualify types.Qualifier) (bridge.Value, error) {
	switch underlying := typ.Underlying().(type) {
	case *types.Basic:
		kind := types.Typ[underlying.Kind()].Name()
		if _, ok := scalar(kind); ok {
			return bridge.Value{Kind: kind}, nil
		}
	case *types.Slice:
		element, err := w.visit(underlying.Elem(), qualify)
		if err != nil {
			return bridge.Value{}, fmt.Errorf("slice element: %w", err)
		}
		if element.Kind != "slice" {
			return bridge.Value{Kind: "slice", Element: &element}, nil
		}
	case *types.Struct:
		value, err := w.structType(underlying, qualify)
		if err != nil {
			return bridge.Value{}, err
		}
		if underlying.NumFields() != 0 && len(value.Fields) == 0 {
			return bridge.Value{}, fmt.Errorf("type %s has no mapped Go fields", types.TypeString(typ, qualify))
		}
		return value, nil
	}
	return bridge.Value{}, fmt.Errorf("unsupported Go type %s", types.TypeString(typ, qualify))
}

func (w *typeWalk) structType(typ *types.Struct, qualify types.Qualifier) (bridge.Value, error) {
	value := bridge.Value{Kind: "struct"}
	names := make(map[string]bool)
	for i := range typ.NumFields() {
		field := typ.Field(i)
		tag := reflect.StructTag(typ.Tag(i)).Get("json")
		if !field.Exported() || tag == "-" {
			continue
		}
		name, _, options := strings.Cut(tag, ",")
		if name == "" {
			name = field.Name()
		}
		if field.Embedded() {
			return bridge.Value{}, fmt.Errorf("embedded field %s is unsupported", field.Name())
		}
		if options {
			return bridge.Value{}, fmt.Errorf("field %s uses unsupported JSON tag options", field.Name())
		}
		if !utf8.ValidString(name) {
			return bridge.Value{}, fmt.Errorf("field %s has an invalid UTF-8 property name", field.Name())
		}
		if names[name] {
			return bridge.Value{}, fmt.Errorf("field %s repeats property name %q", field.Name(), name)
		}
		member, err := w.visit(field.Type(), qualify)
		if err != nil {
			return bridge.Value{}, fmt.Errorf("field %s: %w", field.Name(), err)
		}
		names[name] = true
		value.Fields = append(value.Fields, bridge.Field{GoName: field.Name(), Name: name, Value: member})
	}
	return value, nil
}
