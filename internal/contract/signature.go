package contract

import "slices"

type Signature struct {
	Context  bool    `json:"-"` // Worker injects a leading context.Context outside the wire contract.
	Name     string  `json:"name"`
	Variadic bool    `json:"variadic,omitempty"`
	Params   []Value `json:"params"`
	Result   Value   `json:"result"`
	Iterator *Value  `json:"iterator,omitempty"`
	File     string  `json:"file,omitempty"`
}

// Output describes one arm of the response oneof. Callback arguments
// share a frame so they are delivered together, even when all are nil.
type Output struct {
	Values []Value
}

func (o Output) Wrapped() bool {
	return len(o.Values) != 1 || o.Values[0].Nullable()
}

// Outputs are numbered in declaration order, with iterator items last.
func (s Signature) Outputs() []Output {
	var outputs []Output
	for _, param := range s.Params {
		if param.Kind == "callback" {
			values := make([]Value, len(param.Fields))
			for i, field := range param.Fields {
				values[i] = field.Value
			}
			outputs = append(outputs, Output{Values: values})
		}
	}
	if s.Iterator != nil {
		outputs = append(outputs, Output{Values: []Value{*s.Iterator}})
	}
	return outputs
}

// MaxValueDepth bounds nested Go values on both sides of a worker call.
const MaxValueDepth = 128

// Account separately for copied records, their contents (including nil
// elements), and variable-size payloads before allocating the wire tree.
const (
	MaxRecursiveRecords = 1 << 16
	MaxRecursiveSlots   = 1 << 18
	MaxRecursiveBytes   = 64 << 20
)

type Value struct {
	// A recursive struct binds Ref within its fields. A "ref" node points
	// to that enclosing struct so the serialized contract stays finite.
	Ref      int     `json:"ref,omitempty"`
	ScalarID string  `json:"scalarID,omitempty"` // Package-qualified defined type for TypeScript. Kind selects the codec.
	StructID int     `json:"-"`                  // Analyzer-local index shared by the schema and worker generators.
	Kind     string  `json:"kind"`
	Length   *int64  `json:"length,omitempty"`
	Key      *Value  `json:"key,omitempty"`
	Element  *Value  `json:"element,omitempty"`
	Fields   []Field `json:"fields,omitempty"`
}

type Field struct {
	Index  []int  `json:"-"` // Go field path through embedded value structs.
	GoName string `json:"-"`
	Name   string `json:"name"`
	Value  Value  `json:"value"`
}

var nullableKinds = []string{"slice", "bytes", "rawJSON", "pointer", "map", "dynamic"}

func (v Value) Nullable() bool {
	return slices.Contains(nullableKinds, v.Kind)
}

func (v *Value) IsMapKey() bool {
	if v == nil {
		return false
	}
	scalar, ok := Lookup(v.Kind)
	return ok && (v.Kind == "string" || v.Kind == "jsonNumber" || v.Kind == "bool" || scalar.Family == "integer")
}
