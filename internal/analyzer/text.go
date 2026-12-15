package analyzer

import "go/types"

// Only opaque records opt into custom conversion. Promoted methods could
// serialize a single embedded field and silently discard its siblings.
func opaqueEncoding(named *types.Named) string {
	record, ok := named.Underlying().(*types.Struct)
	if !ok || named.NumMethods() < 2 {
		return ""
	}
	for i := range record.NumFields() {
		if field := record.Field(i); field.Exported() || field.Embedded() {
			return ""
		}
	}

	// Keep the text representation of types that implement both pairs.
	if hasEncodingPair(named, "MarshalText", "UnmarshalText") {
		return "text"
	}
	if hasEncodingPair(named, "MarshalJSON", "UnmarshalJSON") {
		return "json"
	}
	return ""
}

func hasEncodingPair(named *types.Named, marshalName, unmarshalName string) bool {
	// Inspect declared methods rather than the promoted method set of *T.
	bytes := types.NewSlice(types.Typ[types.Byte])
	errType := types.Universe.Lookup("error").Type()
	var marshal, unmarshal bool
	for i := range named.NumMethods() {
		method := named.Method(i)
		sig := method.Signature()
		params, results := sig.Params(), sig.Results()
		switch method.Name() {
		case marshalName:
			marshal = params.Len() == 0 && results.Len() == 2 &&
				types.Identical(results.At(0).Type(), bytes) && types.Identical(results.At(1).Type(), errType)
		case unmarshalName:
			_, pointer := sig.Recv().Type().(*types.Pointer)
			unmarshal = pointer && !sig.Variadic() && params.Len() == 1 && results.Len() == 1 &&
				types.Identical(params.At(0).Type(), bytes) && types.Identical(results.At(0).Type(), errType)
		}
	}
	return marshal && unmarshal
}
