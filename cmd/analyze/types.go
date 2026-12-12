package main

import (
	"fmt"
	"go/types"
	"reflect"
	"strings"
	"unicode/utf8"

	"github.com/miinhho/go-mapper/internal/bridge"
)

var tsScalars = map[string]string{
	"int": "bigint", "int32": "number", "int64": "bigint", "bool": "boolean", "string": "string",
}

func valueType(typ types.Type, qualify types.Qualifier, seen map[types.Type]bool) (bridge.Value, error) {
	goType := types.Unalias(typ)
	if seen[goType] {
		return bridge.Value{}, fmt.Errorf("recursive Go type %s is unsupported", types.TypeString(typ, qualify))
	}
	seen[goType] = true
	defer delete(seen, goType)
	switch underlying := goType.Underlying().(type) {
	case *types.Basic:
		kind := types.Typ[underlying.Kind()].Name()
		if tsScalars[kind] != "" {
			return bridge.Value{Kind: kind}, nil
		}
	case *types.Slice:
		element, err := valueType(underlying.Elem(), qualify, seen)
		if err != nil {
			return bridge.Value{}, fmt.Errorf("slice element: %w", err)
		}
		if element.Kind != "slice" {
			return bridge.Value{Kind: "slice", Element: &element}, nil
		}
	case *types.Struct:
		value, err := structType(underlying, qualify, seen)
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

func structType(typ *types.Struct, qualify types.Qualifier, seen map[types.Type]bool) (bridge.Value, error) {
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
		member, err := valueType(field.Type(), qualify, seen)
		if err != nil {
			return bridge.Value{}, fmt.Errorf("field %s: %w", field.Name(), err)
		}
		names[name] = true
		value.Fields = append(value.Fields, bridge.Field{GoName: field.Name(), Name: name, Value: member})
	}
	return value, nil
}
