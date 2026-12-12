package contract

type Signature struct {
	Name     string  `json:"name"`
	Variadic bool    `json:"variadic,omitempty"`
	Params   []Value `json:"params"`
	Result   Value   `json:"result"`
	File     string  `json:"file,omitempty"`
}

type Value struct {
	StructID int     `json:"-"` // Analyzer-local index shared by the schema and worker generators.
	Kind     string  `json:"kind"`
	Length   *int64  `json:"length,omitempty"`
	Element  *Value  `json:"element,omitempty"`
	Fields   []Field `json:"fields,omitempty"`
}

type Field struct {
	GoName string `json:"-"`
	Name   string `json:"name"`
	Value  Value  `json:"value"`
}

func (v Value) Nullable() bool {
	return v.Kind == "slice" || v.Kind == "bytes" || v.Kind == "pointer" || v.Kind == "map"
}
