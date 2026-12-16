package typescript

import (
	"encoding/json"
	"fmt"
	"go/types"
	"maps"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"github.com/miinhho/go-mapper/internal/analyzer"
	"github.com/miinhho/go-mapper/internal/contract"
)

const (
	verbatimSpan   = 0
	atomSpan       = 1
	definition     = 1 << 3
	typeDefinition = 1 << 4
)

type Module struct {
	Text        string                 `json:"text"`
	Mappings    [][6]int               `json:"mappings"`
	Names       []string               `json:"names"`
	Unsupported []analyzer.Unsupported `json:"unsupported,omitempty"`
}

type recursiveRecord struct {
	name   string
	record *types.Struct
	wire   contract.Value
	refs   map[int]string
}

const modeParameter = `<_$Mode extends "input" | "output" = "input" | "output"> = `

type moduleWriter struct {
	refs        map[int]string
	records     []recursiveRecord
	recordNames map[*types.Struct]string
	strings.Builder
	source   *analyzer.File
	mode     string
	results  map[string]string
	mappings [][6]int
}

func Render(source analyzer.File) Module {
	result := Module{Names: analyzer.ExportNames(source.Functions), Unsupported: source.Unsupported}
	writer := moduleWriter{
		source:      &source,
		refs:        make(map[int]string),
		recordNames: make(map[*types.Struct]string),
		mappings:    [][6]int{},
		results:     make(map[string]string),
	}
	writer.WriteString(`import type * as $go from "go-content-mapper/types";` + "\n")
	writer.mode = "_$Mode"
	for _, decl := range source.Declarations {
		object := decl.Object
		name := object.Name()
		// Render field mappings once. Only the private shape needs a mode.
		shape := "_$Shape$" + name
		writer.WriteString("type ")
		writer.name(shape, object)
		writer.WriteString(modeParameter)
		typ := object.Type().Underlying()
		if alias, ok := object.Type().(*types.Alias); ok {
			typ = alias.Rhs()
		}
		if decl.Value.Ref != 0 {
			writer.refs[decl.Value.Ref] = shape
		}
		writer.writeType(typ, decl.Value)
		delete(writer.refs, decl.Value.Ref)
		writer.WriteString(";\n")
		writer.WriteString("type " + name + " = ")
		if decl.Value.ScalarID != "" {
			// A concrete intersection keeps the Go name in editor hovers.
			writer.WriteString(scalarBase(decl.Value) + " & $go.Definition<" + quoteTS(decl.Value.ScalarID) + ">")
		} else {
			writer.WriteString(shape + `<"output">`)
		}
		writer.WriteString(";\n")
		input := writer.inputName(name)
		writer.WriteString("type ")
		writer.name(input, object)
		writer.WriteString(" = $go.GoType<" + shape + `<"input">, ` + name + ">;\nexport type { " + input + " as ")
		writer.name(name, object)
		writer.WriteString(" };\n")
	}
	for _, fn := range source.Functions {
		writer.function(fn)
	}
	for _, item := range source.Constants {
		if item.Value.Kind != "" {
			writer.WriteString("type " + item.Name + " = " + item.Literal + " & ")
			writer.mode = `"output"`
			writer.writeType(item.Object.Type(), item.Value)
			writer.WriteString(";\n")
		}
		writer.WriteString("export declare const ")
		writer.name(item.Name, item.Object)
		if item.Value.Kind == "" {
			writer.WriteString(": " + item.Literal)
		} else {
			writer.WriteString(": " + item.Name)
		}
		writer.WriteString(";\n")
	}
	for _, item := range source.Unsupported {
		writer.WriteString("export declare const ")
		writer.name(item.Name, item.Object)
		writer.WriteString(": { readonly unsupportedGoExport: " + quoteTS(item.Reason) + " };\n")
	}
	// Recursive private and imported structs have no exported alias in
	// this module. Emit a local name for each such record and its children.
	writer.mode = "_$Mode"
	for i := 0; i < len(writer.records); i++ {
		r := writer.records[i]
		writer.refs = r.refs
		writer.refs[r.wire.Ref] = r.name
		writer.WriteString("type " + r.name + modeParameter)
		writer.writeStruct(r.record, r.wire.Fields)
		writer.WriteString(";\n")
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
	for w.source.Types.Scope().Lookup(input) != nil {
		input += "$"
	}
	return input
}

func (w *moduleWriter) function(fn analyzer.Function) {
	sig := fn.Object.Signature()
	w.mode = ""
	w.WriteString("export declare function ")
	w.name(fn.Name, fn.Object)
	w.WriteByte('(')
	first := 0
	if fn.Context {
		first = 1
	}
	names := paramNames(sig.Params(), first)
	for i := range names {
		if i > 0 {
			w.WriteString(", ")
		}
		rest := fn.Variadic && i == len(names)-1
		if rest {
			w.WriteString("...")
		}
		param := sig.Params().At(first + i)
		if names[i] == param.Name() {
			w.name(names[i], param)
		} else {
			w.WriteString(names[i])
		}
		w.WriteString(": ")
		wire := fn.Params[i]
		if wire.Kind == "iterator" {
			w.WriteString("globalThis.AsyncIterable<")
			seq := types.Unalias(param.Type()).(*types.Named)
			w.writeType(seq.TypeArgs().At(0), *wire.Element)
			w.WriteString(">")
			continue
		}
		if wire.Kind == "callback" {
			callback := param.Type().Underlying().(*types.Signature)
			params := callback.Params()
			w.mode = `"output"`
			w.WriteString("(")
			for j, name := range paramNames(params, 0) {
				if j > 0 {
					w.WriteString(", ")
				}
				w.WriteString(name + ": ")
				w.writeType(params.At(j).Type(), wire.Fields[j].Value)
			}
			w.mode = ""
			w.WriteString(") => ")
			if wire.Element == nil || wire.Element.Kind == "void" {
				w.WriteString("void")
			} else {
				results := callback.Results()
				w.writeResult(results, *wire.Element)
				w.WriteString(" | globalThis.Promise<")
				w.writeResult(results, *wire.Element)
				w.WriteString(">")
			}
			continue
		}
		if rest {
			w.WriteString("globalThis.Array<")
			w.writeType(param.Type().(*types.Slice).Elem(), *wire.Element)
			w.WriteString(">")
		} else {
			w.writeType(param.Type(), wire)
		}
	}
	w.mode = `"output"`
	if fn.Iterator != nil {
		w.WriteString("): globalThis.AsyncIterable<")
		seq := types.Unalias(sig.Results().At(0).Type()).(*types.Named)
		w.writeType(seq.TypeArgs().At(0), *fn.Iterator)
		w.WriteString(">;\n")
		return
	}
	w.WriteString("): globalThis.Promise<")
	w.writeResult(sig.Results(), fn.Result)
	w.WriteString(">;\n")
}

func (w *moduleWriter) writeResult(results *types.Tuple, result contract.Value) {
	switch result.Kind {
	case "void":
		w.WriteString("void")
	case "tuple":
		// The contract omits the trailing Go error, which rejects the promise.
		w.WriteByte('[')
		for i, field := range result.Fields {
			if i > 0 {
				w.WriteString(", ")
			}
			w.writeType(results.At(i).Type(), field.Value)
		}
		w.WriteByte(']')
	default:
		w.writeType(results.At(0).Type(), result)
	}
}

func primitiveName(kind string) string {
	s, ok := contract.Lookup(kind)
	if !ok {
		panic("unsupported scalar " + kind)
	}
	switch s.Family {
	case "integer":
		if s.Bits == 64 {
			return "bigint"
		}
		return "number"
	case "float":
		return "number"
	case "bytes":
		return "globalThis.Uint8Array"
	default:
		return s.Family
	}
}

func scalarBase(wire contract.Value) string {
	primitive := primitiveName(wire.Kind)
	if primitive == "number" || primitive == "bigint" {
		return "$go." + wire.Kind
	}
	return primitive
}

func (w *moduleWriter) writeType(typ types.Type, wire contract.Value) {
	if object := analyzer.TypeObject(typ); object != nil && object.Exported() && object.Pkg() == w.source.Types {
		path := w.source.Fset.PositionFor(object.Pos(), false).Filename
		if filepath.Dir(path) == filepath.Dir(w.source.Path) && strings.HasSuffix(path, ".go") {
			name := object.Name()
			input, output := w.inputName(name), name
			// Refer to the public export in signatures, including same-file inputs.
			if path != w.source.Path || w.mode == "" {
				input = "import(" + quoteTS("./"+filepath.Base(path)) + ")." + name
				output = "$go.FromGo<" + input + ">"
				if w.mode == `"output"` {
					w.results[name] = output
					output = name
				}
			}
			switch w.mode {
			case `"output"`:
				w.WriteString(output)
			case "":
				w.WriteString(input)
			default:
				w.WriteString("(" + w.mode + ` extends "output" ? ` + output + " : " + input + ")")
			}
			return
		}
	}
	switch wire.Kind {
	case "dynamic":
		w.WriteString("$go.DynamicValue")
		return
	case "time", "duration":
		switch w.mode {
		case "":
			w.WriteString(primitiveName(wire.Kind))
		case `"output"`:
			if wire.Kind == "time" {
				w.WriteString("$go.Time")
			} else {
				w.WriteString("$go.Duration")
			}
		default:
			w.WriteString("$go.Temporal<" + quoteTS(wire.Kind) + ", " + w.mode + ">")
		}
	case "pointer":
		w.writeType(typ.Underlying().(*types.Pointer).Elem(), *wire.Element)
	case "map":
		dictionary := typ.Underlying().(*types.Map)
		if wire.Key.Kind == "string" || wire.Key.Kind == "jsonNumber" {
			w.WriteString("globalThis.Record<string, ")
		} else {
			w.WriteString("globalThis.Map<")
			w.writeType(dictionary.Key(), *wire.Key)
			w.WriteString(", ")
		}
		w.writeType(dictionary.Elem(), *wire.Element)
		w.WriteString(">")
	case "array":
		w.WriteString("globalThis.Array<")
		w.writeType(typ.Underlying().(*types.Array).Elem(), *wire.Element)
		w.WriteString("> & { length: " + strconv.FormatInt(*wire.Length, 10) + " }")
	case "slice":
		w.WriteString("globalThis.Array<")
		w.writeType(typ.Underlying().(*types.Slice).Elem(), *wire.Element)
		w.WriteString(">")
	case "ref":
		w.writeRecordName(w.refs[wire.Ref])
	case "struct":
		record := typ.Underlying().(*types.Struct)
		if wire.Ref != 0 && w.refs[wire.Ref] == "" {
			name, found := w.recordNames[record]
			if !found {
				name = fmt.Sprintf("_$Record%d", len(w.records))
				w.recordNames[record] = name
				w.records = append(w.records, recursiveRecord{name, record, wire, maps.Clone(w.refs)})
			}
			w.writeRecordName(name)
		} else {
			w.writeStruct(record, wire.Fields)
		}
	default:
		primitive := primitiveName(wire.Kind)
		switch {
		case wire.ScalarID != "":
			mode := w.mode
			if mode == "" {
				mode = `"input"`
			}
			w.WriteString("$go.Defined<" + scalarBase(wire) + ", " + quoteTS(wire.ScalarID) + ", " + mode + ">")
		case w.mode == "" || (primitive != "number" && primitive != "bigint"):
			w.WriteString(primitive)
		case w.mode == `"output"`:
			w.WriteString("$go." + wire.Kind)
		default:
			w.WriteString("$go.Numeric<" + quoteTS(wire.Kind) + ", " + w.mode + ">")
		}
	}
	if wire.Nullable() {
		w.WriteString(" | null")
	}
}

func (w *moduleWriter) writeRecordName(name string) {
	w.WriteString(name)
	switch w.mode {
	case `"output"`:
		w.WriteString(`<"output">`)
	case "_$Mode":
		// A private recursive record has no public alias. Its input must
		// accept results even when TypeScript compares the mode directly.
		w.WriteString(`<_$Mode | "output">`)
	}
}

func (w *moduleWriter) writeStruct(record *types.Struct, fields []contract.Field) {
	if len(fields) == 0 {
		w.WriteString("globalThis.Record<string, never>")
		return
	}

	w.WriteString("{ ")
	for _, field := range fields {
		// Follow the worker's index path to preserve the leaf's source
		// position and instantiated type through embedded value fields.
		member := record.Field(field.Index[0])
		for _, index := range field.Index[1:] {
			member = member.Type().Underlying().(*types.Struct).Field(index)
		}

		w.name(quoteTS(field.Name), member)
		w.WriteString(": ")
		w.writeType(member.Type(), field.Value)
		w.WriteString("; ")
	}
	w.WriteString("}")
}

func (w *moduleWriter) name(text string, object types.Object) {
	pos := w.source.Fset.PositionFor(object.Pos(), false)
	if pos.IsValid() && pos.Filename == w.source.Path {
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

func paramNames(params *types.Tuple, first int) []string {
	names := make([]string, params.Len()-first)
	used := make(map[string]bool)
	for i := range names {
		name := params.At(first + i).Name()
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
