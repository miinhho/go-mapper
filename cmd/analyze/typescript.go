package main

import (
	"encoding/json"
	"fmt"
	"go/ast"
	"go/token"
	"go/types"
	"maps"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/miinhho/go-mapper/internal/contract"
)

const (
	verbatimSpan   = 0
	atomSpan       = 1
	definition     = 1 << 3
	typeDefinition = 1 << 4
)

type moduleWriter struct {
	strings.Builder
	pkg      *packageAnalysis
	file     string
	mode     string
	results  map[string]string
	mappings [][6]int
}

func renderModule(pkg *packageAnalysis, file string, functions []function, unsupported []unsupportedExport) module {
	result := module{Names: exportNames(functions), Unsupported: unsupported}
	writer := moduleWriter{
		pkg: pkg, file: file, mappings: [][6]int{}, results: make(map[string]string),
	}
	scope := pkg.Types.Scope()
	var local []string
	for _, decl := range pkg.files[file].Decls {
		group, ok := decl.(*ast.GenDecl)
		if !ok || group.Tok != token.TYPE {
			continue
		}
		for _, spec := range group.Specs {
			if name := spec.(*ast.TypeSpec).Name; name.IsExported() {
				local = append(local, name.Name)
			}
		}
	}
	slices.Sort(local)
	writer.WriteString(`import type * as $go from "go-content-mapper/types";` + "\n")
	writer.mode = "_$Mode"
	for _, name := range local {
		object := scope.Lookup(name).(*types.TypeName)
		if typeObject(object.Type()) == nil {
			continue
		}
		wire, err := pkg.newWalk().visit(object.Type(), types.RelativeTo(pkg.Types))
		if err != nil {
			continue
		}
		// Keep the generic input shape importable by its original Go name.
		// A separate local result alias gives the language service a concrete
		// name for the branded instantiation without duplicating field mappings.
		input := writer.inputName(name)
		writer.WriteString("type ")
		writer.name(input, object)
		writer.WriteString(`<_$Mode extends "input" | "output" = "input" | "output"> = `)
		typ := object.Type().Underlying()
		if alias, ok := object.Type().(*types.Alias); ok {
			typ = alias.Rhs()
		}
		writer.writeType(typ, wire)
		writer.WriteString(";\nexport type { " + input + " as ")
		writer.name(name, object)
		writer.WriteString(" };\n")
	}
	for _, fn := range functions {
		writer.function(fn)
	}
	for _, item := range unsupported {
		writer.WriteString("export declare const ")
		writer.name(item.Name, item.object)
		writer.WriteString(": { readonly unsupportedGoExport: " + quoteTS(item.Reason) + " };\n")
	}
	for _, name := range slices.Sorted(maps.Keys(writer.results)) {
		writer.WriteString("type " + name + " = " + writer.results[name] + ";\n")
	}
	result.Text = writer.String()
	result.Mappings = writer.mappings
	return result
}

func (w *moduleWriter) inputName(name string) string {
	input := name + "Input"
	for w.pkg.Types.Scope().Lookup(input) != nil {
		input += "$"
	}
	return input
}

func (w *moduleWriter) function(fn function) {
	sig := fn.object.Signature()
	w.mode = ""
	w.WriteString("export declare function ")
	w.name(fn.Name, fn.object)
	w.WriteByte('(')
	names := paramNames(sig.Params())
	for i, wire := range fn.Params {
		if i > 0 {
			w.WriteString(", ")
		}
		rest := fn.Variadic && i == len(fn.Params)-1
		if rest {
			w.WriteString("...")
		}
		param := sig.Params().At(i)
		if names[i] == param.Name() {
			w.name(names[i], param)
		} else {
			w.WriteString(names[i])
		}
		w.WriteString(": ")
		if rest {
			w.WriteString("globalThis.Array<")
			w.writeType(param.Type().(*types.Slice).Elem(), *wire.Element)
			w.WriteString(">")
		} else {
			w.writeType(param.Type(), wire)
		}
	}
	w.mode = `"output"`
	w.WriteString("): globalThis.Promise<")
	if fn.Result.Kind == "void" {
		w.WriteString("void")
	} else {
		w.writeType(sig.Results().At(0).Type(), fn.Result)
	}
	w.WriteString(">;\n")
}

func (w *moduleWriter) writeType(typ types.Type, wire contract.Value) {
	if object := typeObject(typ); object != nil && object.Exported() && object.Pkg() == w.pkg.Types {
		path := w.pkg.Fset.PositionFor(object.Pos(), false).Filename
		if filepath.Dir(path) == filepath.Dir(w.file) && strings.HasSuffix(path, ".go") {
			name := object.Name()
			ref := w.inputName(name)
			if path != w.file {
				ref = "import(" + quoteTS("./"+filepath.Base(path)) + ")." + name
			}
			switch w.mode {
			case `"output"`:
				w.results[name] = ref + `<"output">`
				w.WriteString(name)
			case "":
				w.WriteString(ref)
			default:
				w.WriteString(ref + "<" + w.mode + ">")
			}
			return
		}
	}
	switch wire.Kind {
	case "time", "duration":
		switch w.mode {
		case "":
			w.WriteString(contract.Primitive(wire.Kind))
		case `"output"`:
			if wire.Kind == "time" {
				w.WriteString("$go.Time")
			} else {
				w.WriteString("$go.Duration")
			}
		default:
			w.WriteString("$go.Temporal<" + quoteTS(wire.Kind) + ", " + w.mode + ">")
		}
	case "bytes":
		w.WriteString("globalThis.Uint8Array | null")
	case "pointer":
		w.writeType(typ.Underlying().(*types.Pointer).Elem(), *wire.Element)
		w.WriteString(" | null")
	case "map":
		w.WriteString("globalThis.Record<string, ")
		w.writeType(typ.Underlying().(*types.Map).Elem(), *wire.Element)
		w.WriteString("> | null")
	case "array":
		w.WriteString("globalThis.Array<")
		w.writeType(typ.Underlying().(*types.Array).Elem(), *wire.Element)
		w.WriteString("> & { length: " + strconv.FormatInt(*wire.Length, 10) + " }")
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
		// Mapped fields preserve declaration order, omitting only skipped fields.
		record := typ.Underlying().(*types.Struct)
		index := 0
		for _, field := range wire.Fields {
			for record.Field(index).Name() != field.GoName {
				index++
			}
			goField := record.Field(index)
			index++
			w.name(quoteTS(field.Name), goField)
			w.WriteString(": ")
			w.writeType(goField.Type(), field.Value)
			w.WriteString("; ")
		}
		w.WriteString("}")
	default:
		primitive := contract.Primitive(wire.Kind)
		if w.mode == "" || (primitive != "number" && primitive != "bigint") {
			w.WriteString(primitive)
		} else if w.mode == `"output"` {
			w.WriteString("$go." + wire.Kind)
		} else {
			w.WriteString("$go.Numeric<" + quoteTS(wire.Kind) + ", " + w.mode + ">")
		}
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
