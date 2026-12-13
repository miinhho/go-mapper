package analyzer

import "go/types"

// Only opaque records opt into text conversion. Promoted methods could
// serialize a single embedded field and silently discard its siblings.
func opaqueText(named *types.Named) bool {
	record, ok := named.Underlying().(*types.Struct)
	if !ok || named.NumMethods() < 2 {
		return false
	}
	for i := range record.NumFields() {
		if field := record.Field(i); field.Exported() || field.Embedded() {
			return false
		}
	}

	// Inspect declared methods rather than the promoted method set of *T.
	bytes := types.NewSlice(types.Typ[types.Byte])
	errType := types.Universe.Lookup("error").Type()
	var marshal, unmarshal bool
	for i := range named.NumMethods() {
		method := named.Method(i)
		sig := method.Signature()
		params, results := sig.Params(), sig.Results()
		switch method.Name() {
		case "MarshalText":
			marshal = params.Len() == 0 && results.Len() == 2 &&
				types.Identical(results.At(0).Type(), bytes) && types.Identical(results.At(1).Type(), errType)
		case "UnmarshalText":
			_, pointer := sig.Recv().Type().(*types.Pointer)
			unmarshal = pointer && !sig.Variadic() && params.Len() == 1 && results.Len() == 1 &&
				types.Identical(params.At(0).Type(), bytes) && types.Identical(results.At(0).Type(), errType)
		}
	}
	return marshal && unmarshal
}
