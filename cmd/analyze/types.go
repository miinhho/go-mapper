package main

import (
	"fmt"
	"go/types"
	"reflect"
	"strings"
	"unicode/utf8"

	"github.com/miinhho/go-mapper/internal/contract"
)

// Signatures are serialized as trees for the JS runtime. Count cached subtrees
// at every use so sharing during analysis cannot hide an oversized result.
const (
	maxExpandedValues = 8192
	maxTypeDepth      = 128
)

type mappedType struct {
	value contract.Value
	size  int
	depth int
}

type typeWalk struct {
	seen  map[types.Type]bool
	cache map[types.Type]mappedType
	count int
}

// Reuse successful subtrees, but keep recursion state and expansion budgets
// independent for each exported signature or declaration.
func (pkg *packageAnalysis) newWalk() *typeWalk {
	return &typeWalk{seen: make(map[types.Type]bool), cache: pkg.cache}
}

func (w *typeWalk) visit(typ types.Type, qualify types.Qualifier) (contract.Value, error) {
	mapped, err := w.subtree(typ, qualify)
	return mapped.value, err
}

func (w *typeWalk) subtree(typ types.Type, qualify types.Qualifier) (mappedType, error) {
	goType := types.Unalias(typ)
	if w.seen[goType] {
		return mappedType{}, fmt.Errorf("recursive Go type %s is unsupported", types.TypeString(typ, qualify))
	}
	cached, ok := w.cache[goType]
	if len(w.seen)+max(1, cached.depth) > maxTypeDepth {
		return mappedType{}, fmt.Errorf("type exceeds %d levels of nesting, simplify the exported type", maxTypeDepth)
	}
	if w.count+max(1, cached.size) > maxExpandedValues {
		return mappedType{}, fmt.Errorf("type exceeds %d expanded values, simplify the exported type", maxExpandedValues)
	}
	if ok {
		w.count += cached.size
		return cached, nil
	}
	start := w.count
	w.count++
	w.seen[goType] = true
	value, err := w.mapType(typ, qualify)
	delete(w.seen, goType)
	if err == nil {
		value.size = w.count - start
		w.cache[goType] = value
	}
	return value, err
}

func (w *typeWalk) mapType(typ types.Type, qualify types.Qualifier) (mappedType, error) {
	// Resolve aliases before inspecting the underlying struct or integer.
	// Unrelated packages may export types named Time and Duration too.
	if named, ok := types.Unalias(typ).(*types.Named); ok {
		object := named.Obj()
		if object.Pkg() != nil && object.Pkg().Path() == "time" {
			switch object.Name() {
			case "Time":
				return mappedType{value: contract.Value{Kind: "time"}, depth: 1}, nil
			case "Duration":
				return mappedType{value: contract.Value{Kind: "duration"}, depth: 1}, nil
			}
		}
	}
	switch underlying := typ.Underlying().(type) {
	case *types.Basic:
		kind := types.Typ[underlying.Kind()].Name()
		if _, ok := contract.Lookup(kind); ok {
			return mappedType{value: contract.Value{Kind: kind}, depth: 1}, nil
		}
	case *types.Slice:
		element, err := w.subtree(underlying.Elem(), qualify)
		if err != nil {
			return mappedType{}, fmt.Errorf("slice element: %w", err)
		}
		if types.Identical(underlying.Elem(), types.Typ[types.Uint8]) {
			return mappedType{value: contract.Value{Kind: "bytes"}, depth: 1 + element.depth}, nil
		}
		return containerType("slice", element), nil
	case *types.Array:
		element, err := w.subtree(underlying.Elem(), qualify)
		if err != nil {
			return mappedType{}, fmt.Errorf("array element: %w", err)
		}
		array := containerType("array", element)
		length := underlying.Len()
		array.value.Length = &length
		return array, nil
	case *types.Pointer:
		element, err := w.subtree(underlying.Elem(), qualify)
		if err != nil {
			return mappedType{}, fmt.Errorf("pointer target: %w", err)
		}
		if !element.value.Nullable() {
			return containerType("pointer", element), nil
		}
	case *types.Map:
		if types.Identical(underlying.Key(), types.Typ[types.String]) {
			element, err := w.subtree(underlying.Elem(), qualify)
			if err != nil {
				return mappedType{}, fmt.Errorf("map value: %w", err)
			}
			return containerType("map", element), nil
		}
	case *types.Struct:
		mapped, err := w.structType(underlying, qualify)
		if err != nil {
			return mappedType{}, err
		}
		if underlying.NumFields() != 0 && len(mapped.value.Fields) == 0 {
			return mappedType{}, fmt.Errorf("type %s has no mapped Go fields", types.TypeString(typ, qualify))
		}
		return mapped, nil
	}
	return mappedType{}, fmt.Errorf("unsupported Go type %s", types.TypeString(typ, qualify))
}

func containerType(kind string, element mappedType) mappedType {
	return mappedType{value: contract.Value{Kind: kind, Element: &element.value}, depth: 1 + element.depth}
}

func (w *typeWalk) structType(typ *types.Struct, qualify types.Qualifier) (mappedType, error) {
	value := contract.Value{Kind: "struct"}
	depth := 1
	names := make(map[string]bool)
	for i := range typ.NumFields() {
		field := typ.Field(i)
		tag := reflect.StructTag(typ.Tag(i)).Get("json")
		if !field.Exported() || tag == "-" {
			continue
		}
		name, options, hasOptions := strings.Cut(tag, ",")
		if name == "" {
			name = field.Name()
		}
		if field.Embedded() {
			return mappedType{}, fmt.Errorf("embedded field %s is unsupported", field.Name())
		}
		if hasOptions {
			// JSON omission rules do not affect required fields on the protobuf contract.
			for option := range strings.SplitSeq(options, ",") {
				if option != "omitempty" && option != "omitzero" {
					return mappedType{}, fmt.Errorf("field %s uses unsupported JSON tag options", field.Name())
				}
			}
		}
		if !utf8.ValidString(name) {
			return mappedType{}, fmt.Errorf("field %s has an invalid UTF-8 property name", field.Name())
		}
		if names[name] {
			return mappedType{}, fmt.Errorf("field %s repeats property name %q", field.Name(), name)
		}
		member, err := w.subtree(field.Type(), qualify)
		if err != nil {
			return mappedType{}, fmt.Errorf("field %s: %w", field.Name(), err)
		}
		depth = max(depth, 1+member.depth)
		names[name] = true
		value.Fields = append(value.Fields, contract.Field{GoName: field.Name(), Name: name, Value: member.value})
	}
	return mappedType{value: value, depth: depth}, nil
}
