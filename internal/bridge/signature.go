package bridge

type Signature struct {
	Name   string  `json:"name"`
	Params []Value `json:"params"`
	Result Value   `json:"result"`
	File   string  `json:"file,omitempty"`
}

type Value struct {
	StructID int     `json:"-"` // Analyzer-local index shared by the schema and worker generators.
	Kind     string  `json:"kind"`
	Element  *Value  `json:"element,omitempty"`
	Fields   []Field `json:"fields,omitempty"`
}

type Field struct {
	GoName string `json:"-"`
	Name   string `json:"name"`
	Value  Value  `json:"value"`
}
