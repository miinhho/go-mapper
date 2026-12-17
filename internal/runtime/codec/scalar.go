package codec

import (
	"encoding/json"
	"fmt"
	"reflect"
	"time"
	"unicode/utf8"

	"github.com/miinhho/go-mapper/internal/runtime/protobuf"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
)

func compileScalar(kind string, target reflect.Type, wire protoreflect.Kind) (conversion, error) {
	expected, ok := protobuf.ScalarKind(kind)
	if !ok || expected != wire || !matches(kind, target) {
		return conversion{}, fmt.Errorf("incompatible scalar %q for Go %v and protobuf %v", kind, target, wire)
	}
	switch kind {
	case "text":
		return conversion{decodeText, encodeText}, nil
	case "json":
		return conversion{decodeJSON, encodeJSON}, nil
	case "jsonNumber":
		return conversion{decodeJSONNumber, encodeJSONNumber}, nil
	case "time":
		return conversion{
			decode: func(input protoreflect.Value, out reflect.Value, _ int) error {
				t, err := parseTime(input.String())
				if err != nil {
					return err
				}
				out.Set(reflect.ValueOf(t))
				return nil
			},
			encode: func(value reflect.Value, _ encodePath) (protoreflect.Value, error) {
				return encodeTime(value.Interface().(time.Time))
			},
		}, nil
	}
	switch wire {
	case protoreflect.Int32Kind:
		return conversion{decodeInt, func(v reflect.Value, _ encodePath) (protoreflect.Value, error) {
			return protoreflect.ValueOfInt32(int32(v.Int())), nil
		}}, nil
	case protoreflect.Int64Kind:
		return conversion{decodeInt, func(v reflect.Value, _ encodePath) (protoreflect.Value, error) {
			return protoreflect.ValueOfInt64(v.Int()), nil
		}}, nil
	case protoreflect.Uint32Kind:
		return conversion{decodeUint, func(v reflect.Value, _ encodePath) (protoreflect.Value, error) {
			return protoreflect.ValueOfUint32(uint32(v.Uint())), nil
		}}, nil
	case protoreflect.Uint64Kind:
		return conversion{decodeUint, func(v reflect.Value, _ encodePath) (protoreflect.Value, error) {
			return protoreflect.ValueOfUint64(v.Uint()), nil
		}}, nil
	case protoreflect.FloatKind:
		return conversion{decodeFloat, func(v reflect.Value, _ encodePath) (protoreflect.Value, error) {
			return protoreflect.ValueOfFloat32(float32(v.Float())), nil
		}}, nil
	case protoreflect.DoubleKind:
		return conversion{decodeFloat, func(v reflect.Value, _ encodePath) (protoreflect.Value, error) {
			return protoreflect.ValueOfFloat64(v.Float()), nil
		}}, nil
	case protoreflect.BoolKind:
		return conversion{
			decode: func(in protoreflect.Value, out reflect.Value, _ int) error { out.SetBool(in.Bool()); return nil },
			encode: func(v reflect.Value, _ encodePath) (protoreflect.Value, error) {
				return protoreflect.ValueOfBool(v.Bool()), nil
			},
		}, nil
	case protoreflect.StringKind:
		return conversion{
			decode: func(in protoreflect.Value, out reflect.Value, _ int) error {
				text := in.String()
				if !utf8.ValidString(text) {
					return fmt.Errorf("invalid UTF-8 string")
				}
				out.SetString(text)
				return nil
			},
			encode: func(v reflect.Value, path encodePath) (protoreflect.Value, error) {
				if err := path.countBytes(v.Len()); err != nil {
					return protoreflect.Value{}, err
				}
				text := v.String()
				if !utf8.ValidString(text) {
					return protoreflect.Value{}, fmt.Errorf("invalid UTF-8 string")
				}
				return protoreflect.ValueOfString(text), nil
			},
		}, nil
	case protoreflect.BytesKind:
		return conversion{
			decode: func(in protoreflect.Value, out reflect.Value, _ int) error {
				out.SetBytes(append([]byte{}, in.Bytes()...))
				return nil
			},
			encode: func(v reflect.Value, path encodePath) (protoreflect.Value, error) {
				if err := path.countBytes(v.Len()); err != nil {
					return protoreflect.Value{}, err
				}
				return protoreflect.ValueOfBytes(v.Bytes()), nil
			},
		}, nil
	default:
		return conversion{}, fmt.Errorf("unsupported scalar %s", kind)
	}
}

// The protobuf decoder already copied this field out of the transport buffer.
// Keep a present empty field distinct from an absent (nil) argument.
func takeBytes(input protoreflect.Value, out reflect.Value, _ int) error {
	data := input.Bytes()
	if len(data) == 0 {
		data = []byte{}
	}
	out.SetBytes(data[:len(data):len(data)])
	return nil
}

func matches(kind string, target reflect.Type) bool {
	switch kind {
	case "text":
		return supportsText(target)
	case "json":
		return supportsJSON(target)
	case "jsonNumber":
		return target == reflect.TypeFor[json.Number]()
	case "rawJSON":
		return target == reflect.TypeFor[json.RawMessage]()
	case "time":
		return target == reflect.TypeFor[time.Time]()
	case "duration":
		return target == reflect.TypeFor[time.Duration]()
	case "bytes":
		return target.Kind() == reflect.Slice && target.Elem() == reflect.TypeFor[byte]()
	default:
		return target.Kind().String() == kind
	}
}

func decodeInt(input protoreflect.Value, out reflect.Value, _ int) error {
	n := input.Int()
	if out.OverflowInt(n) {
		return fmt.Errorf("%d is outside the range of %s", n, out.Type())
	}
	out.SetInt(n)
	return nil
}

func decodeUint(input protoreflect.Value, out reflect.Value, _ int) error {
	n := input.Uint()
	if out.OverflowUint(n) {
		return fmt.Errorf("%d is outside the range of %s", n, out.Type())
	}
	out.SetUint(n)
	return nil
}

func decodeFloat(input protoreflect.Value, out reflect.Value, _ int) error {
	out.SetFloat(input.Float())
	return nil
}
