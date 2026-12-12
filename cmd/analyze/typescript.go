package main

import (
	"encoding/json"
	"fmt"
	"go/types"
	"path/filepath"
	"regexp"
	"strings"

	"golang.org/x/tools/go/packages"

	"github.com/miinhho/go-mapper/internal/bridge"
)

const (
	verbatimSpan   = 0
	atomSpan       = 1
	definition     = 1 << 3
	typeDefinition = 1 << 4
)

type typeDeclaration struct {
	object *types.TypeName
	file   string
	wire   bridge.Value
}

type moduleWriter struct {
	strings.Builder
	pkg      *packages.Package
	file     string
	types    map[*types.TypeName]typeDeclaration
	mappings [][6]int
}

func renderModule(pkg *packages.Package, file string, functions []function, unsupported []unsupportedExport) module {
	result := module{Names: []string{}, Unsupported: unsupported}
	writer := moduleWriter{
		pkg: pkg, file: file, mappings: [][6]int{},
		types: make(map[*types.TypeName]typeDeclaration),
	}
	scope := pkg.Types.Scope()
	var local []typeDeclaration
	for _, name := range scope.Names() {
		object, ok := scope.Lookup(name).(*types.TypeName)
		if !ok || !object.Exported() || typeObject(object.Type()) == nil {
			continue
		}
		path := pkg.Fset.PositionFor(object.Pos(), false).Filename
		if filepath.Dir(path) != filepath.Dir(file) || !strings.HasSuffix(path, ".go") {
			continue
		}
		wire, err := valueType(object.Type(), types.RelativeTo(pkg.Types), make(map[types.Type]bool))
		if err != nil {
			continue
		}
		declaration := typeDeclaration{object: object, file: path, wire: wire}
		writer.types[object] = declaration
		if path == file {
			local = append(local, declaration)
		}
	}
	writer.WriteString("export {};\n")
	for _, declaration := range local {
		writer.WriteString("export type ")
		writer.name(declaration.object.Name(), declaration.object)
		writer.WriteString(" = ")
		typ := declaration.object.Type().Underlying()
		if alias, ok := declaration.object.Type().(*types.Alias); ok {
			typ = alias.Rhs()
		}
		writer.writeType(typ, declaration.wire)
		writer.WriteString(";\n")
	}
	for _, fn := range functions {
		writer.function(fn)
		result.Names = append(result.Names, fn.Name)
	}
	for _, item := range unsupported {
		writer.WriteString("export declare const ")
		writer.name(item.Name, item.object)
		fmt.Fprintf(&writer, ": { readonly unsupportedGoExport: %s };\n", quoteTS(item.Reason))
	}
	result.Text = writer.String()
	result.Mappings = writer.mappings
	return result
}

func (w *moduleWriter) function(fn function) {
	sig := fn.object.Signature()
	w.WriteString("export declare function ")
	w.name(fn.Name, fn.object)
	w.WriteByte('(')
	names := paramNames(sig.Params())
	for i, wire := range fn.Params {
		if i > 0 {
			w.WriteString(", ")
		}
		param := sig.Params().At(i)
		if names[i] == param.Name() {
			w.name(names[i], param)
		} else {
			w.WriteString(names[i])
		}
		w.WriteString(": ")
		w.writeType(param.Type(), wire)
	}
	w.WriteString("): globalThis.Promise<")
	w.writeType(sig.Results().At(0).Type(), fn.Result)
	w.WriteString(">;\n")
}

func (w *moduleWriter) writeType(typ types.Type, wire bridge.Value) {
	if declaration, ok := w.types[typeObject(typ)]; ok {
		if declaration.file != w.file {
			fmt.Fprintf(w, "import(%s).", quoteTS("./"+filepath.Base(declaration.file)))
		}
		w.WriteString(declaration.object.Name())
		return
	}
	switch wire.Kind {
	case "slice":
		w.WriteString("globalThis.Array<")
		w.writeType(typ.Underlying().(*types.Slice).Elem(), *wire.Element)
		w.WriteString("> | null")
	case "struct":
		if len(wire.Fields) == 0 {
			w.WriteString("globalThis.Record<string, never>")
			return
		}
		w.WriteString("{ ")
		for _, field := range wire.Fields {
			goField, _, _ := types.LookupFieldOrMethod(typ, false, w.pkg.Types, field.GoName)
			w.name(quoteTS(field.Name), goField)
			w.WriteString(": ")
			w.writeType(goField.Type(), field.Value)
			w.WriteString("; ")
		}
		w.WriteString("}")
	default:
		w.WriteString(tsScalars[wire.Kind])
	}
}

func typeObject(typ types.Type) *types.TypeName {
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

func (w *moduleWriter) name(text string, object types.Object) {
	pos := w.pkg.Fset.PositionFor(object.Pos(), false)
	if pos.IsValid() && pos.Filename == w.file {
		kind := verbatimSpan
		if text != object.Name() {
			kind = atomSpan
		}
		w.mappings = append(w.mappings, [6]int{
			w.Len(), len(text), pos.Offset, len(object.Name()), kind, definition | typeDefinition,
		})
	}
	w.WriteString(text)
}

func quoteTS(text string) string {
	quoted, _ := json.Marshal(text)
	return string(quoted)
}

var tsIdentifier = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

const reservedParamNames = " await break case catch class const continue debugger default delete do else enum eval export extends false finally for function if implements import in instanceof interface let new null package private protected public return static super switch this throw true try typeof var void while with yield arguments "

func paramNames(params *types.Tuple) []string {
	names := make([]string, params.Len())
	used := make(map[string]bool)
	for i := range names {
		name := params.At(i).Name()
		if name != "_" && tsIdentifier.MatchString(name) && !strings.Contains(reservedParamNames, " "+name+" ") {
			names[i] = name
			used[name] = true
		}
	}
	for i, name := range names {
		if name != "" {
			continue
		}
		name = fmt.Sprintf("arg%d", i)
		for used[name] {
			name = "_" + name
		}
		names[i] = name
		used[name] = true
	}
	return names
}
