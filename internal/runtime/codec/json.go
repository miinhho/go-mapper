package codec

import (
	"encoding/json"
	"errors"
	"reflect"
	"regexp"
	"unicode/utf8"

	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
)

func validateJSON(data []byte) error {
	if !utf8.Valid(data) || !json.Valid(data) {
		return errors.New("invalid UTF-8 JSON document")
	}
	return nil
}

// Validate without unmarshaling so whitespace, duplicate keys and number
// spellings survive. The byte codec retains its usual ownership policy.
func rawJSON(bytes conversion) conversion {
	return conversion{
		decode: func(in protoreflect.Value, out reflect.Value, depth int) error {
			if err := validateJSON(in.Bytes()); err != nil {
				return err
			}
			return bytes.decode(in, out, depth)
		},
		encode: func(value reflect.Value, path encodePath) (protoreflect.Value, error) {
			if err := validateJSON(value.Bytes()); err != nil {
				return protoreflect.Value{}, err
			}
			return bytes.encode(value, path)
		},
	}
}

// Check the JSON number grammar without converting to a bounded numeric type.
var jsonNumber = regexp.MustCompile(`^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$`)

func decodeJSONNumber(input protoreflect.Value, out reflect.Value, _ int) error {
	if !jsonNumber.MatchString(input.String()) {
		return errors.New("invalid JSON number")
	}
	out.SetString(input.String())
	return nil
}

func encodeJSONNumber(value reflect.Value, path encodePath) (protoreflect.Value, error) {
	if err := path.countBytes(value.Len()); err != nil {
		return protoreflect.Value{}, err
	}
	if !jsonNumber.MatchString(value.String()) {
		return protoreflect.Value{}, errors.New("invalid JSON number")
	}
	return protoreflect.ValueOfString(value.String()), nil
}

type jsonCodec interface {
	json.Marshaler
	json.Unmarshaler
}

func supportsJSON(target reflect.Type) bool {
	return target.Kind() == reflect.Struct && target.Name() != "" &&
		reflect.PointerTo(target).Implements(reflect.TypeFor[jsonCodec]()) &&
		!target.Implements(reflect.TypeFor[json.Unmarshaler]())
}

func decodeJSON(input protoreflect.Value, out reflect.Value, _ int) error {
	data := []byte(input.String())
	if err := validateJSON(data); err != nil {
		return err
	}
	return out.Addr().Interface().(json.Unmarshaler).UnmarshalJSON(data)
}

func encodeJSON(value reflect.Value, path encodePath) (protoreflect.Value, error) {
	data, err := marshalerFor[json.Marshaler](value).MarshalJSON()
	if err != nil {
		return protoreflect.Value{}, err
	}
	if err := path.countBytes(len(data)); err != nil {
		return protoreflect.Value{}, err
	}
	if err := validateJSON(data); err != nil {
		return protoreflect.Value{}, err
	}
	return protoreflect.ValueOfString(string(data)), nil
}
