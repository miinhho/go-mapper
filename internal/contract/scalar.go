package contract

// Scalar describes the Go value before selecting a transport. Native integers
// accept a 64-bit input envelope; the worker checks the target architecture.
type Scalar struct {
	Family   string
	Bits     int
	Unsigned bool
	Native   bool
}

var scalars = map[string]Scalar{
	"bool":     {Family: "boolean"},
	"string":   {Family: "string"},
	"time":     {Family: "string"},
	"duration": {Family: "integer", Bits: 64},
	"int":      {Family: "integer", Bits: 64, Native: true},
	"uint":     {Family: "integer", Bits: 64, Native: true, Unsigned: true},
	"int8":     {Family: "integer", Bits: 8},
	"int16":    {Family: "integer", Bits: 16},
	"int32":    {Family: "integer", Bits: 32},
	"int64":    {Family: "integer", Bits: 64},
	"uint8":    {Family: "integer", Bits: 8, Unsigned: true},
	"uint16":   {Family: "integer", Bits: 16, Unsigned: true},
	"uint32":   {Family: "integer", Bits: 32, Unsigned: true},
	"uint64":   {Family: "integer", Bits: 64, Unsigned: true},
	"float32":  {Family: "float", Bits: 32},
	"float64":  {Family: "float", Bits: 64},
}

func Lookup(kind string) (Scalar, bool) {
	s, ok := scalars[kind]
	return s, ok
}

func (s Scalar) Primitive() string {
	switch s.Family {
	case "integer":
		if s.Bits == 64 {
			return "bigint"
		}
		return "number"
	case "float":
		return "number"
	default:
		return s.Family
	}
}

func Primitive(kind string) string { return scalars[kind].Primitive() }
