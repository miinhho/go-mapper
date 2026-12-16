package analyzer

import (
	"fmt"
	"go/ast"
	"go/token"
	"go/types"
	"slices"
	"strconv"
	"strings"

	"github.com/miinhho/go-mapper/internal/contract"
)

type Function struct {
	contract.Signature
	Object *types.Func `json:"-"`
}

type Unsupported struct {
	Name   string       `json:"name"`
	Reason string       `json:"reason"`
	Object types.Object `json:"-"`
}

func ExportNames(functions []Function) []string {
	names := make([]string, len(functions))
	for i, fn := range functions {
		names[i] = fn.Name
	}
	return names
}

func (pkg *Package) Functions(file *ast.File) ([]Function, []Unsupported) {
	var functions []Function
	var unsupported []Unsupported
	for _, decl := range file.Decls {
		declaration, ok := decl.(*ast.FuncDecl)
		if !ok || declaration.Recv != nil || !declaration.Name.IsExported() {
			continue
		}
		object := pkg.Types.Scope().Lookup(declaration.Name.Name).(*types.Func)
		fn, err := analyzeFunction(pkg, object)
		if err != nil {
			unsupported = append(unsupported, Unsupported{Name: object.Name(), Reason: err.Error(), Object: object})
			continue
		}
		functions = append(functions, fn)
	}
	return functions, unsupported
}

func isContext(typ types.Type) bool {
	named, ok := types.Unalias(typ).(*types.Named)
	if !ok {
		return false
	}
	object := named.Obj()
	return object.Pkg() != nil && object.Pkg().Path() == "context" && object.Name() == "Context"
}

func (w *typeWalk) results(results *types.Tuple, qualifier types.Qualifier) (contract.Value, error) {
	count := results.Len()
	if count > 0 && types.Identical(results.At(count-1).Type(), types.Universe.Lookup("error").Type()) {
		count--
	}

	switch count {
	case 0:
		return contract.Value{Kind: "void"}, nil
	case 1:
		result, err := w.visit(results.At(0).Type(), qualifier)
		if err != nil {
			return contract.Value{}, fmt.Errorf("return type: %w", err)
		}
		return result, nil
	}

	// Positional keys keep named and unnamed Go returns wire-compatible.
	result := contract.Value{Kind: "tuple"}
	for i := range count {
		value, err := w.visit(results.At(i).Type(), qualifier)
		if err != nil {
			return contract.Value{}, fmt.Errorf("return value #%d: %w", i+1, err)
		}
		result.Fields = append(result.Fields, contract.Field{Name: strconv.Itoa(i), Value: value})
	}
	return result, nil
}

func iteratorItem(typ types.Type) (types.Type, error) {
	seq, ok := types.Unalias(typ).(*types.Named)
	if !ok || seq.Obj().Pkg() == nil || seq.Obj().Pkg().Path() != "iter" {
		return nil, nil
	}
	args := seq.TypeArgs()
	switch seq.Obj().Name() {
	case "Seq":
	case "Seq2":
		if !types.Identical(args.At(1), types.Universe.Lookup("error").Type()) {
			return nil, fmt.Errorf("iter.Seq2 requires error as its second type argument")
		}
	default:
		return nil, nil
	}
	return args.At(0), nil
}

func iteratorResult(results *types.Tuple) (types.Type, error) {
	if results.Len() == 0 {
		return nil, nil
	}
	item, err := iteratorItem(results.At(0).Type())
	if err != nil || item == nil {
		return nil, err
	}
	if results.Len() > 1 && (results.Len() != 2 || !types.Identical(results.At(1).Type(), types.Universe.Lookup("error").Type())) {
		return nil, fmt.Errorf("only an error may follow an iterator result")
	}
	return item, nil
}

func analyzeFunction(pkg *Package, object *types.Func) (Function, error) {
	sig := object.Signature()
	if sig.TypeParams().Len() > 0 {
		return Function{}, fmt.Errorf("generic functions are unsupported")
	}

	qualifier := types.RelativeTo(pkg.Types)
	walk := pkg.newWalk()
	item, err := iteratorResult(sig.Results())
	if err != nil {
		return Function{}, err
	}

	fn := Function{
		Signature: contract.Signature{
			Name:     object.Name(),
			Variadic: sig.Variadic(),
			Params:   []contract.Value{},
			File:     pkg.Fset.PositionFor(object.Pos(), false).Filename,
		},
		Object: object,
	}
	if item != nil {
		value, err := walk.visit(item, qualifier)
		if err != nil {
			return Function{}, fmt.Errorf("iterator item: %w", err)
		}
		fn.Iterator = &value
		fn.Result = contract.Value{Kind: "void"}
	} else {
		fn.Result, err = walk.results(sig.Results(), qualifier)
		if err != nil {
			return Function{}, err
		}
	}
	for i := range sig.Params().Len() {
		param := sig.Params().At(i)
		if isContext(param.Type()) {
			if i != 0 {
				return Function{}, fmt.Errorf("parameter #%d: context.Context must be the first parameter", i+1)
			}
			fn.Context = true
			continue
		}

		if item, err := iteratorItem(param.Type()); err != nil {
			return Function{}, fmt.Errorf("parameter #%d: %w", i+1, err)
		} else if item != nil {
			element, err := walk.visit(item, qualifier)
			if err != nil {
				return Function{}, fmt.Errorf("parameter #%d iterator item: %w", i+1, err)
			}
			fn.Params = append(fn.Params, contract.Value{Kind: "iterator", Element: &element})
			continue
		}
		if callback, ok := param.Type().Underlying().(*types.Signature); ok {
			if callback.Variadic() {
				return Function{}, fmt.Errorf("parameter #%d: callbacks must have fixed parameters", i+1)
			}
			wire := contract.Value{Kind: "callback"}
			if callback.Results().Len() > 0 {
				result, err := walk.results(callback.Results(), qualifier)
				if err != nil {
					return Function{}, fmt.Errorf("parameter #%d callback: %w", i+1, err)
				}
				wire.Element = &result
			}
			for j := range callback.Params().Len() {
				value, err := walk.visit(callback.Params().At(j).Type(), qualifier)
				if err != nil {
					return Function{}, fmt.Errorf("parameter #%d callback argument #%d: %w", i+1, j+1, err)
				}
				wire.Fields = append(wire.Fields, contract.Field{Value: value})
			}
			fn.Params = append(fn.Params, wire)
			continue
		}
		wire, err := walk.visit(param.Type(), qualifier)
		if err != nil {
			name := fmt.Sprintf("#%d", i+1)
			if param.Name() != "" && param.Name() != "_" {
				name = param.Name()
			}
			return Function{}, fmt.Errorf("parameter %s: %w", name, err)
		}
		if sig.Variadic() && i == sig.Params().Len()-1 && wire.Kind == "bytes" {
			// A byte rest parameter accepts separate numbers, not a binary buffer.
			wire = contract.Value{Kind: "slice", Element: &contract.Value{Kind: "uint8"}}
		}
		fn.Params = append(fn.Params, wire)
	}
	return fn, nil
}

// File retains declaration objects for source positions without exposing
// the package loader, syntax tree, or type-walk cache to a renderer.
type File struct {
	Path         string
	Types        *types.Package
	Fset         *token.FileSet
	Declarations []Declaration
	Functions    []Function
	Constants    []Constant
	Unsupported  []Unsupported
}

type Declaration struct {
	Object *types.TypeName
	Value  contract.Value
}

// Analyze declarations only for an editor request. Worker generation needs
// function signatures but should not walk every unrelated exported type.
func (pkg *Package) Analyze(file *ast.File) File {
	result := File{Path: pkg.Fset.PositionFor(file.Pos(), false).Filename, Types: pkg.Types, Fset: pkg.Fset}
	result.Functions, result.Constants, result.Unsupported = pkg.Exports(file)
	for _, decl := range file.Decls {
		group, ok := decl.(*ast.GenDecl)
		if !ok || group.Tok != token.TYPE {
			continue
		}
		for _, spec := range group.Specs {
			name := spec.(*ast.TypeSpec).Name
			if !name.IsExported() {
				continue
			}
			object := pkg.Types.Scope().Lookup(name.Name).(*types.TypeName)
			if TypeObject(object.Type()) == nil {
				continue
			}
			value, err := pkg.Value(object.Type())
			if err == nil {
				result.Declarations = append(result.Declarations, Declaration{Object: object, Value: value})
			}
		}
	}
	slices.SortFunc(result.Declarations, func(a, b Declaration) int { return strings.Compare(a.Object.Name(), b.Object.Name()) })
	return result
}

// Value maps one independent root with the package's shared subtree cache.
func (pkg *Package) Value(typ types.Type) (contract.Value, error) {
	return pkg.newWalk().visit(typ, types.RelativeTo(pkg.Types))
}

func TypeObject(typ types.Type) *types.TypeName {
	switch typ := typ.(type) {
	case *types.Named:
		if typ.TypeParams().Len() == 0 {
			return typ.Obj()
		}
	case *types.Alias:
		if typ.TypeParams().Len() == 0 {
			return typ.Obj()
		}
	}
	return nil
}
