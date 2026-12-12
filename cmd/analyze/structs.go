package main

import "github.com/miinhho/go-mapper/internal/bridge"

// Non-empty structs produced by a type walk share their immutable field
// slices. Index those slices in dependency order for both code generators.
func indexStructs(functions []function) []bridge.Value {
	var definitions []bridge.Value
	ids := make(map[*bridge.Field]int)
	var visit func(*bridge.Value)
	visit = func(value *bridge.Value) {
		if value.Element != nil {
			visit(value.Element)
		}
		if len(value.Fields) == 0 {
			return
		}
		key := &value.Fields[0]
		if id, ok := ids[key]; ok {
			value.StructID = id
			return
		}
		for i := range value.Fields {
			visit(&value.Fields[i].Value)
		}
		value.StructID = len(definitions) + 1
		ids[key] = value.StructID
		definitions = append(definitions, *value)
	}
	for i := range functions {
		fn := &functions[i]
		for j := range fn.Params {
			visit(&fn.Params[j])
		}
		visit(&fn.Result)
	}
	return definitions
}
