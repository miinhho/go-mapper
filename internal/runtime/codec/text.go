package codec

import (
	"encoding"
	"fmt"
	"reflect"
	"unicode/utf8"

	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
)

type textCodec interface {
	encoding.TextMarshaler
	encoding.TextUnmarshaler
}

func supportsText(target reflect.Type) bool {
	// UnmarshalText on a value receiver cannot populate a zero-initialized T.
	return target.Kind() == reflect.Struct && target.Name() != "" &&
		reflect.PointerTo(target).Implements(reflect.TypeFor[textCodec]()) &&
		!target.Implements(reflect.TypeFor[encoding.TextUnmarshaler]())
}

func decodeText(input protoreflect.Value, out reflect.Value, _ int) error {
	text := input.String()
	if !utf8.ValidString(text) {
		return fmt.Errorf("invalid UTF-8 string")
	}

	return out.Addr().Interface().(encoding.TextUnmarshaler).UnmarshalText([]byte(text))
}

func marshalerFor[T any](value reflect.Value) T {
	if marshaler, ok := value.Interface().(T); ok {
		return marshaler
	}
	// Map elements and non-pointer return values are not addressable.
	if !value.CanAddr() {
		slot := reflect.New(value.Type()).Elem()
		slot.Set(value)
		value = slot
	}
	return value.Addr().Interface().(T)
}

func encodeText(value reflect.Value, path encodePath) (protoreflect.Value, error) {
	text, err := marshalerFor[encoding.TextMarshaler](value).MarshalText()
	if err != nil {
		return protoreflect.Value{}, err
	}
	if err := path.countBytes(len(text)); err != nil {
		return protoreflect.Value{}, err
	}
	if !utf8.Valid(text) {
		return protoreflect.Value{}, fmt.Errorf("invalid UTF-8 string")
	}
	return protoreflect.ValueOfString(string(text)), nil
}
