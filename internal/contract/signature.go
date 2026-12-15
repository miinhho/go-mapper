package contract

import "slices"

type Signature struct {
	Context  bool    `json:"-"` // Worker injects a leading context.Context outside the wire contract.
	Name     string  `json:"name"`
	Variadic bool    `json:"variadic,omitempty"`
	Params   []Value `json:"params"`
	Result   Value   `json:"result"`
	Stream   *Stream `json:"stream,omitempty"`
	File     string  `json:"file,omitempty"`
}

type Stream struct {
	Item Value `json:"item"`
	// Callback is the public parameter index. Iterators have no callback.
	Callback *int `json:"callback,omitempty"`
}

type Value struct {
	StructID int     `json:"-"` // Analyzer-local index shared by the schema and worker generators.
	Kind     string  `json:"kind"`
	Length   *int64  `json:"length,omitempty"`
	Element  *Value  `json:"element,omitempty"`
	Fields   []Field `json:"fields,omitempty"`
}

type Field struct {
	Index  []int  `json:"-"` // Go field path through embedded value structs.
	GoName string `json:"-"`
	Name   string `json:"name"`
	Value  Value  `json:"value"`
}

var nullableKinds = []string{"slice", "bytes", "pointer", "map"}

func (v Value) Nullable() bool {
	return slices.Contains(nullableKinds, v.Kind)
}
