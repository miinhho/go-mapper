package contract

import (
	"maps"
	"slices"
)

// Scalar describes the Go value before selecting a transport. Native integers
// accept a 64-bit input envelope; the worker checks the target architecture.
type Scalar struct {
	Family   string `json:"family"`
	Bits     int    `json:"bits,omitempty"`
	Unsigned bool   `json:"unsigned,omitempty"`
}

var scalars = map[string]Scalar{
	"bool":       {Family: "boolean"},
	"bytes":      {Family: "bytes"},
	"string":     {Family: "string"},
	"time":       {Family: "string"},
	"text":       {Family: "string"},
	"rawJSON":    {Family: "bytes"},
	"jsonNumber": {Family: "string"},
	"json":       {Family: "string"},
	"duration":   {Family: "integer", Bits: 64},
	"int":        {Family: "integer", Bits: 64},
	"uint":       {Family: "integer", Bits: 64, Unsigned: true},
	"int8":       {Family: "integer", Bits: 8},
	"int16":      {Family: "integer", Bits: 16},
	"int32":      {Family: "integer", Bits: 32},
	"int64":      {Family: "integer", Bits: 64},
	"uint8":      {Family: "integer", Bits: 8, Unsigned: true},
	"uint16":     {Family: "integer", Bits: 16, Unsigned: true},
	"uint32":     {Family: "integer", Bits: 32, Unsigned: true},
	"uint64":     {Family: "integer", Bits: 64, Unsigned: true},
	"float32":    {Family: "float", Bits: 32},
	"float64":    {Family: "float", Bits: 64},
}

func Lookup(kind string) (Scalar, bool) {
	s, ok := scalars[kind]
	return s, ok
}

// Rules travel once per runtime module. Signatures reference them by kind,
// keeping repeated fields and large collections compact.
type Rules struct {
	MaxRecursiveSlots   int               `json:"maxRecursiveSlots"`
	MaxRecursiveBytes   int               `json:"maxRecursiveBytes"`
	MaxRecursiveRecords int               `json:"maxRecursiveRecords"`
	MaxDepth            int               `json:"maxDepth"`
	Scalars             map[string]Scalar `json:"scalars"`
	Nullable            []string          `json:"nullable"`
}

func RuntimeRules() Rules {
	return Rules{
		MaxDepth: MaxValueDepth, MaxRecursiveRecords: MaxRecursiveRecords,
		MaxRecursiveSlots: MaxRecursiveSlots, MaxRecursiveBytes: MaxRecursiveBytes,
		Scalars: maps.Clone(scalars), Nullable: slices.Clone(nullableKinds),
	}
}
