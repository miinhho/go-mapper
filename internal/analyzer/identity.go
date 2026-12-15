package analyzer

import (
	"fmt"
	"go/types"
	"strconv"
	"strings"
)

// A brand must compare equal across independent analyses. TypeString keeps
// source spellings inside type arguments, including aliases and parameter
// names. Neither affects the identity of an instantiated Go type.
func scalarIdentity(named *types.Named) (string, error) {
	if named.TypeArgs().Len() == 0 {
		return types.TypeString(named, nil), nil
	}
	var id identityWriter
	id.write(named, 0)
	if id.err != nil {
		return "", id.err
	}
	return id.String(), nil
}

type identityWriter struct {
	strings.Builder
	count int
	err   error
}

func (id *identityWriter) write(typ types.Type, depth int) {
	if id.err != nil {
		return
	}
	id.count++
	if depth >= maxTypeDepth || id.count > maxExpandedValues {
		id.err = fmt.Errorf("generic scalar type arguments exceed the type expansion limit")
		return
	}
	child := func(t types.Type) { id.write(t, depth+1) }
	switch t := types.Unalias(typ).(type) {
	case *types.Basic:
		id.WriteString(types.Typ[t.Kind()].Name())
	case *types.Named:
		obj := t.Obj()
		if obj.Pkg() != nil {
			id.WriteString(obj.Pkg().Path())
			id.WriteByte('.')
		}
		id.WriteString(obj.Name())
		if args := t.TypeArgs(); args.Len() != 0 {
			id.WriteByte('[')
			for i := range args.Len() {
				if i > 0 {
					id.WriteByte(',')
				}
				child(args.At(i))
			}
			id.WriteByte(']')
		}
	case *types.Array:
		id.WriteString("[" + strconv.FormatInt(t.Len(), 10) + "]")
		child(t.Elem())
	case *types.Slice:
		id.WriteString("[]")
		child(t.Elem())
	case *types.Map:
		id.WriteString("map[")
		child(t.Key())
		id.WriteByte(']')
		child(t.Elem())
	case *types.Pointer:
		id.WriteByte('*')
		child(t.Elem())
	case *types.Chan:
		id.WriteString("chan" + strconv.Itoa(int(t.Dir())) + "(")
		child(t.Elem())
		id.WriteByte(')')
	case *types.Struct:
		id.WriteString("struct{")
		for i := range t.NumFields() {
			f := t.Field(i)
			if f.Embedded() {
				id.WriteByte('~')
			}
			id.WriteString(f.Id() + " ")
			child(f.Type())
			id.WriteString(strconv.Quote(t.Tag(i)) + ";")
		}
		id.WriteByte('}')
	case *types.Interface:
		// Method enumerates the complete, ordered method set, even when
		// some methods come from embedded interfaces.
		id.WriteString("interface{")
		for i := range t.NumMethods() {
			m := t.Method(i)
			id.WriteString(m.Id() + " ")
			child(m.Type())
			id.WriteByte(';')
		}
		id.WriteByte('}')
	case *types.Signature:
		id.WriteString("func")
		if t.Variadic() {
			id.WriteString("...")
		}
		child(t.Params())
		child(t.Results())
	case *types.Tuple:
		id.WriteByte('(')
		for i := range t.Len() {
			if i > 0 {
				id.WriteByte(',')
			}
			child(t.At(i).Type())
		}
		id.WriteByte(')')
	default:
		id.err = fmt.Errorf("unsupported generic scalar type argument %T", t)
	}
}
