package batch

import (
	"database/sql"
	"math/big"
	"net/netip"
)

type Count int32
type Key string

type Box[T any] struct {
	Value T `json:"value"`
}

type Reading = Box[Count]

func Read(value Reading) Reading                                    { return value }
func Label(value Box[string]) Box[string]                           { return value }
func Lookup(values map[Key]sql.Null[int32]) map[Key]sql.Null[int32] { return values }

func Flags(values map[int64]map[bool]uint8) map[int64]map[bool]uint8 { return values }

type metadata struct {
	ID int64 `json:"id"`
}

type Details struct {
	metadata
	Box[Count]
}

type Header struct {
	Name string
}

type Parent struct {
	Address netip.Addr
}

type Record struct {
	Details
	Header `json:"header"`
	*Parent
	Total *big.Int
}

func Save(value Record) Record { return value }
