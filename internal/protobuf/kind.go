package protobuf

import (
	"google.golang.org/protobuf/reflect/protoreflect"

	"github.com/miinhho/go-mapper/internal/contract"
)

// ScalarKind selects the transport width. Narrow integers share the
// 32-bit representation and are range checked when assigned by Go.
func ScalarKind(kind string) (protoreflect.Kind, bool) {
	if kind == "bytes" {
		return protoreflect.BytesKind, true
	}
	s, ok := contract.Lookup(kind)
	if !ok {
		return 0, false
	}
	switch s.Family {
	case "boolean":
		return protoreflect.BoolKind, true
	case "string":
		return protoreflect.StringKind, true
	case "integer":
		if s.Unsigned {
			if s.Bits == 64 {
				return protoreflect.Uint64Kind, true
			}
			return protoreflect.Uint32Kind, true
		}
		if s.Bits == 64 {
			return protoreflect.Int64Kind, true
		}
		return protoreflect.Int32Kind, true
	case "float":
		if s.Bits == 64 {
			return protoreflect.DoubleKind, true
		}
		return protoreflect.FloatKind, true
	default:
		return 0, false
	}
}
