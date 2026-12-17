package analyzer

import (
	"fmt"
	"go/types"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
)

// Count each serialized use, including cached subtrees and back references.
const (
	maxExpandedValues = 8192
	maxTypeDepth      = contract.MaxValueDepth
)

type mappedType struct {
	value    contract.Value
	size     int
	depth    int
	excluded bool // every field was explicitly excluded by JSON tags
}

type typeFrame struct {
	typ        types.Type
	promoted   bool
	referenced bool
}

type typeWalk struct {
	path       []typeFrame
	cache      map[types.Type]mappedType
	count      int
	references int
}

// Reuse successful subtrees, but keep recursion state and expansion budgets
// independent for each exported signature or declaration.
func (pkg *Package) newWalk() *typeWalk {
	return &typeWalk{cache: pkg.cache}
}

func (w *typeWalk) visit(typ types.Type, qualify types.Qualifier) (contract.Value, error) {
	mapped, err := w.subtree(typ, qualify)
	return mapped.value, err
}

func (w *typeWalk) subtree(typ types.Type, qualify types.Qualifier) (mappedType, error) {
	mapped, err := w.resolve(typ, qualify, false)
	if mapped.excluded {
		return mappedType{}, fmt.Errorf("type %s has no mapped Go fields", types.TypeString(typ, qualify))
	}
	return mapped, err
}

// Close cycles at structs. A path that starts at a named collection may
// revisit the collection before reaching the struct a second time.
func (w *typeWalk) reference(typ types.Type, qualify types.Qualifier) (int, error) {
	throughStruct := false
	for i := len(w.path) - 1; i >= 0; i-- {
		if w.path[i].promoted {
			continue
		}
		parent := w.path[i].typ
		_, record := parent.Underlying().(*types.Struct)
		if parent == typ {
			if record {
				w.path[i].referenced = true
				return i + 1, nil
			}
			if !throughStruct {
				return 0, fmt.Errorf("recursive Go type %s requires a struct", types.TypeString(typ, qualify))
			}
			break
		}
		throughStruct = throughStruct || record
	}
	return 0, nil
}

func (w *typeWalk) resolve(typ types.Type, qualify types.Qualifier, promoted bool) (mappedType, error) {
	goType := types.Unalias(typ)
	cached, ok := w.cache[goType]
	var ref int
	// Promotion removes the wrapper from the wire shape. Its fields must
	// expand in place and only records that survive can be link targets.
	if !ok && !promoted {
		var err error
		ref, err = w.reference(goType, qualify)
		if err != nil {
			return mappedType{}, err
		}
	}
	if len(w.path)+max(1, cached.depth) > maxTypeDepth {
		return mappedType{}, fmt.Errorf("type exceeds %d levels of nesting, simplify the exported type", maxTypeDepth)
	}
	if w.count+max(1, cached.size) > maxExpandedValues {
		return mappedType{}, fmt.Errorf("type exceeds %d expanded values, simplify the exported type", maxExpandedValues)
	}
	if ok {
		w.count += cached.size
		return cached, nil
	}
	start := w.count
	w.count++
	if ref != 0 {
		w.references++
		return mappedType{value: contract.Value{Kind: "ref", Ref: ref}, size: 1, depth: 1}, nil
	}

	depth, refs := len(w.path), w.references
	w.path = append(w.path, typeFrame{typ: goType, promoted: promoted})
	value, err := w.mapType(typ, qualify)
	if w.path[depth].referenced {
		value.value.Ref = depth + 1
	}
	w.path = w.path[:depth]
	if err != nil {
		return mappedType{}, err
	}
	value.size = w.count - start
	// Reference numbers are local to the enclosing path. Reusing such a
	// subtree at a new root would silently bind it to a different record.
	if refs == w.references {
		w.cache[goType] = value
	}
	return value, nil
}

func (w *typeWalk) mapType(typ types.Type, qualify types.Qualifier) (mappedType, error) {
	// Resolve aliases before inspecting the underlying struct or integer.
	// Unrelated packages may export types named Time and Duration too.
	if named, ok := types.Unalias(typ).(*types.Named); ok {
		object := named.Obj()
		if object.Pkg() != nil && object.Pkg().Path() == "time" {
			switch object.Name() {
			case "Time":
				return mappedType{value: contract.Value{Kind: "time"}, depth: 1}, nil
			case "Duration":
				return mappedType{value: contract.Value{Kind: "duration"}, depth: 1}, nil
			}
		}
		// With jsonv2, encoding/json.RawMessage aliases jsontext.Value.
		if object.Pkg() != nil && object.Pkg().Path() == "encoding/json/jsontext" && object.Name() == "Value" {
			return mappedType{value: contract.Value{Kind: "rawJSON"}, depth: 1}, nil
		}
		if object.Pkg() != nil && object.Pkg().Path() == "encoding/json" {
			switch object.Name() {
			case "RawMessage":
				return mappedType{value: contract.Value{Kind: "rawJSON"}, depth: 1}, nil
			case "Number":
				return mappedType{value: contract.Value{Kind: "jsonNumber"}, depth: 1}, nil
			}
		}
		if kind := opaqueEncoding(named); kind != "" {
			return mappedType{value: contract.Value{Kind: kind}, depth: 1}, nil
		}
	}
	switch underlying := typ.Underlying().(type) {
	case *types.Interface:
		if underlying.Empty() {
			return mappedType{value: contract.Value{Kind: "dynamic"}, depth: 1}, nil
		}
	case *types.Basic:
		kind := types.Typ[underlying.Kind()].Name()
		if _, ok := contract.Lookup(kind); ok {
			value := contract.Value{Kind: kind}
			if named, ok := types.Unalias(typ).(*types.Named); ok {
				id, err := scalarIdentity(named)
				if err != nil {
					return mappedType{}, err
				}
				value.ScalarID = id
			}
			return mappedType{value: value, depth: 1}, nil
		}
	case *types.Slice:
		element, err := w.subtree(underlying.Elem(), qualify)
		if err != nil {
			return mappedType{}, fmt.Errorf("slice element: %w", err)
		}
		if types.Identical(underlying.Elem(), types.Typ[types.Uint8]) {
			return mappedType{value: contract.Value{Kind: "bytes"}, depth: 1 + element.depth}, nil
		}
		return containerType("slice", element), nil
	case *types.Array:
		element, err := w.subtree(underlying.Elem(), qualify)
		if err != nil {
			return mappedType{}, fmt.Errorf("array element: %w", err)
		}
		array := containerType("array", element)
		length := underlying.Len()
		array.value.Length = &length
		return array, nil
	case *types.Pointer:
		element, err := w.subtree(underlying.Elem(), qualify)
		if err != nil {
			return mappedType{}, fmt.Errorf("pointer target: %w", err)
		}
		if !element.value.Nullable() {
			return containerType("pointer", element), nil
		}
	case *types.Map:
		key, err := w.visit(underlying.Key(), qualify)
		if err != nil || !key.IsMapKey() {
			return mappedType{}, fmt.Errorf("unsupported map key %s: use string, bool or an integer other than uintptr", types.TypeString(underlying.Key(), qualify))
		}
		element, err := w.subtree(underlying.Elem(), qualify)
		if err != nil {
			return mappedType{}, fmt.Errorf("map value: %w", err)
		}
		dictionary := containerType("map", element)
		dictionary.value.Key = &key
		return dictionary, nil
	case *types.Struct:
		mapped, err := w.structType(underlying, qualify)
		if err != nil {
			return mappedType{}, err
		}
		if underlying.NumFields() != 0 && len(mapped.value.Fields) == 0 && !mapped.excluded {
			return mappedType{}, fmt.Errorf("type %s has no mapped Go fields", types.TypeString(typ, qualify))
		}
		return mapped, nil
	}
	return mappedType{}, fmt.Errorf("unsupported Go type %s", types.TypeString(typ, qualify))
}

func containerType(kind string, element mappedType) mappedType {
	return mappedType{value: contract.Value{Kind: kind, Element: &element.value}, depth: 1 + element.depth}
}
