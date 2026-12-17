package codec

import (
	"fmt"
	"math"
	"reflect"
	"unicode/utf8"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/reflect/protoreflect"
	"github.com/miinhho/go-mapper/internal/runtime/third_party/google.golang.org/protobuf/types/known/structpb"
)

func compileDynamic(target reflect.Type, field protoreflect.FieldDescriptor) (conversion, error) {
	if target.Kind() != reflect.Interface || target.NumMethod() != 0 || field.Message() != (&structpb.Value{}).ProtoReflect().Descriptor() {
		return conversion{}, fmt.Errorf("expected empty Go interface and google.protobuf.Value, got %v and %v", target, field.Kind())
	}
	return conversion{
		decode: func(input protoreflect.Value, out reflect.Value, depth int) error {
			value, err := readDynamic(input.Message(), depth)
			if err != nil {
				return err
			}
			if value != nil {
				out.Set(reflect.ValueOf(value))
			}
			return nil
		},
		encode: func(value reflect.Value, path encodePath) (protoreflect.Value, error) {
			result, err := writeDynamic(value.Interface(), path)
			if err != nil {
				return protoreflect.Value{}, err
			}
			return protoreflect.ValueOfMessage(result.ProtoReflect()), nil
		},
	}, nil
}

// Beyond the safe integer range even a rounded number may look integral.
// Reject that entire range in both directions, including infinities.
func checkDynamicNumber(n float64) error {
	if math.IsNaN(n) || math.Abs(n) >= 1<<53 {
		return fmt.Errorf("dynamic number must be finite and within the safe integer range")
	}
	return nil
}

// The request contains dynamicpb messages, even for imported well-known
// types. Read the active oneof directly to avoid re-serializing the request.
func readDynamic(msg protoreflect.Message, depth int) (any, error) {
	kind := msg.WhichOneof(msg.Descriptor().Oneofs().Get(0))
	if kind == nil {
		return nil, fmt.Errorf("missing dynamic value")
	}
	value := msg.Get(kind)
	switch kind.Name() {
	case "null_value":
		if value.Enum() != 0 {
			return nil, fmt.Errorf("invalid dynamic null")
		}
		return nil, nil
	case "bool_value", "string_value":
		return value.Interface(), nil
	case "number_value":
		return value.Float(), checkDynamicNumber(value.Float())
	case "list_value":
		if depth >= contract.MaxValueDepth {
			return nil, errDepth
		}
		list := value.Message()
		items := list.Get(list.Descriptor().Fields().ByName("values")).List()
		result := make([]any, items.Len())
		for i := range items.Len() {
			item, err := readDynamic(items.Get(i).Message(), depth+1)
			if err != nil {
				return nil, fmt.Errorf("element %d: %w", i, err)
			}
			result[i] = item
		}
		return result, nil
	case "struct_value":
		if depth >= contract.MaxValueDepth {
			return nil, errDepth
		}
		obj := value.Message()
		fields := obj.Get(obj.Descriptor().Fields().ByName("fields")).Map()
		result := make(map[string]any, fields.Len())
		var err error
		fields.Range(func(key protoreflect.MapKey, field protoreflect.Value) bool {
			result[key.String()], err = readDynamic(field.Message(), depth+1)
			if err != nil {
				err = fmt.Errorf("property %q: %w", key.String(), err)
			}
			return err == nil
		})
		return result, err
	default:
		return nil, fmt.Errorf("unknown dynamic value %q", kind.Name())
	}
}

// structpb.NewValue also accepts []byte and json.Number, which would silently
// turn into base64 strings or rounded doubles. Check each concrete type first.
func writeDynamic(input any, path encodePath) (*structpb.Value, error) {
	switch value := input.(type) {
	case nil, bool:
		return structpb.NewValue(value)
	case string:
		if err := path.countBytes(len(value)); err != nil {
			return nil, err
		}
		return structpb.NewValue(value)
	case int, int8, int16, int32, int64, uint, uint8, uint16, uint32, uint64, float32, float64:
		n := reflect.ValueOf(value).Convert(reflect.TypeFor[float64]()).Float()
		if err := checkDynamicNumber(n); err != nil {
			return nil, err
		}
		return structpb.NewNumberValue(n), nil
	case []any:
		if value == nil {
			return structpb.NewNullValue(), nil
		}
		if path.depth >= contract.MaxValueDepth {
			return nil, errDepth
		}
		if err := path.countRecord(); err != nil {
			return nil, err
		}
		if err := path.countSlots(len(value)); err != nil {
			return nil, err
		}
		items := make([]*structpb.Value, len(value))
		for i, item := range value {
			entry, err := writeDynamic(item, path.child())
			if err != nil {
				return nil, fmt.Errorf("element %d: %w", i, err)
			}
			items[i] = entry
		}
		return structpb.NewListValue(&structpb.ListValue{Values: items}), nil
	case map[string]any:
		if value == nil {
			return structpb.NewNullValue(), nil
		}
		if path.depth >= contract.MaxValueDepth {
			return nil, errDepth
		}
		if err := path.countRecord(); err != nil {
			return nil, err
		}
		if err := path.countSlots(len(value)); err != nil {
			return nil, err
		}
		fields := make(map[string]*structpb.Value, len(value))
		for key, item := range value {
			if err := path.countBytes(len(key)); err != nil {
				return nil, err
			}
			if !utf8.ValidString(key) {
				return nil, fmt.Errorf("invalid UTF-8 dynamic key")
			}
			field, err := writeDynamic(item, path.child())
			if err != nil {
				return nil, fmt.Errorf("property %q: %w", key, err)
			}
			fields[key] = field
		}
		return structpb.NewStructValue(&structpb.Struct{Fields: fields}), nil
	default:
		return nil, fmt.Errorf("unsupported dynamic Go value %T", input)
	}
}
