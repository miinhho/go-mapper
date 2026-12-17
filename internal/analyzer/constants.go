package analyzer

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/constant"
	"go/token"
	"go/types"
	"strconv"
	"unicode/utf8"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
)

type Constant struct {
	Name    string         `json:"name"`
	Literal string         `json:"literal"`
	Object  *types.Const   `json:"-"`
	Value   contract.Value `json:"-"`
}

// Use the type checker's evaluated values so iota and implicit expressions
// in grouped declarations follow the same rules as the compiled Go package.
func (pkg *Package) Exports(file *ast.File) ([]Function, []Constant, []Unsupported) {
	functions, unsupported := pkg.Functions(file)
	var constants []Constant
	for _, decl := range file.Decls {
		group, ok := decl.(*ast.GenDecl)
		if !ok || group.Tok != token.CONST {
			continue
		}
		for _, spec := range group.Specs {
			for _, name := range spec.(*ast.ValueSpec).Names {
				if !name.IsExported() {
					continue
				}
				object := pkg.Types.Scope().Lookup(name.Name).(*types.Const)
				item, err := pkg.mapConstant(object)
				if err != nil {
					unsupported = append(unsupported, Unsupported{Name: name.Name, Object: object, Reason: err.Error()})
					continue
				}
				constants = append(constants, item)
			}
		}
	}
	return functions, constants, unsupported
}

func (pkg *Package) mapConstant(object *types.Const) (Constant, error) {
	item := Constant{Name: object.Name(), Object: object}
	if object.Type().Underlying().(*types.Basic).Info()&types.IsUntyped == 0 {
		value, err := pkg.Value(object.Type())
		if err != nil {
			return Constant{}, err
		}
		item.Value = value
	}

	value := object.Val()
	switch value.Kind() {
	case constant.Bool:
		item.Literal = value.ExactString()
	case constant.String:
		s := constant.StringVal(value)
		if !utf8.ValidString(s) {
			return Constant{}, fmt.Errorf("constant string contains invalid UTF-8")
		}
		literal, err := json.Marshal(s)
		if err != nil {
			return Constant{}, err
		}
		item.Literal = string(literal)
	case constant.Int:
		item.Literal = value.ExactString()
		scalar, typed := contract.Lookup(item.Value.Kind)
		if scalar.Bits == 64 || (!typed && constant.BitLen(value) > 53) {
			item.Literal += "n"
		}
	case constant.Float:
		number, exact := constant.Float64Val(value)
		if !exact {
			return Constant{}, fmt.Errorf("constant cannot be represented exactly as a JavaScript number")
		}
		item.Literal = strconv.FormatFloat(number, 'g', -1, 64)
	default:
		return Constant{}, fmt.Errorf("unsupported Go constant of type %s", object.Type())
	}
	return item, nil
}
