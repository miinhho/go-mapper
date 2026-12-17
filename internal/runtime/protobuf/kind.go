package protobuf

import (
	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
)

// ScalarKind selects the transport width. Narrow integers share the
// 32-bit representation and are range checked when assigned by Go.
func ScalarKind(kind string) (protoreflect.Kind, bool) {
	s, ok := contract.Lookup(kind)
	if !ok {
		return 0, false
	}
	switch s.Family {
	case "bytes":
		return protoreflect.BytesKind, true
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
