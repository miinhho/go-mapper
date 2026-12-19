package batch

import "encoding/json"

type JSONValue struct{ source string }

func (v JSONValue) MarshalJSON() ([]byte, error) { return []byte(v.source), nil }

func (v *JSONValue) UnmarshalJSON(data []byte) error {
	v.source = string(data)
	return nil
}

func JSONValues(doc json.RawMessage, n json.Number, v JSONValue) (json.RawMessage, json.Number, JSONValue) {
	return doc, n, v
}
