package bridge

type Signature struct {
	Name   string  `json:"name"`
	Params []Value `json:"params"`
	Result Value   `json:"result"`
	File   string  `json:"file,omitempty"`
}

type Value struct {
	Kind    string  `json:"kind"`
	Element *Value  `json:"element,omitempty"`
	Fields  []Field `json:"fields,omitempty"`
}

type Field struct {
	GoName string `json:"-"`
	Name   string `json:"name"`
	Value  Value  `json:"value"`
}
