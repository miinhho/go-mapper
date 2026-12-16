package analyzer

import (
	"go/ast"
	"go/importer"
	"go/parser"
	"go/token"
	"go/types"
	"strings"
	"testing"

	"golang.org/x/tools/go/packages"
)

func analyzeSource(t *testing.T, name, source string) File {
	t.Helper()
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, name+".go", source, parser.SkipObjectResolution)
	if err != nil {
		t.Fatal(err)
	}

	config := types.Config{Importer: importer.ForCompiler(fset, "source", nil)}
	pkg, err := config.Check(name, fset, []*ast.File{file}, nil)
	if err != nil {
		t.Fatal(err)
	}
	return New(&packages.Package{Fset: fset, Types: pkg, Syntax: []*ast.File{file}}).Analyze(file)
}

func TestContextAndResults(t *testing.T) {
	const source = `package calls
import "context"

type Request = context.Context
type Failure = error
type Context string
type Other context.Context

func Pair(ctx Request, prefix []byte, values ...byte) (id int32, ok bool, err Failure) { return }
func Lookup() (string, *int) { return "", nil }
func Single(context.Context) (int64, error) { return 1, nil }
func Ping(context.Context) error { return nil }
func Plain(Context) {}
func Misplaced(string, context.Context) {}
func Repeated(context.Context, Request) {}
func Distinct(Other) {}
func WrongOrder() (int32, error, bool) { return 0, nil, false }
func DoubleError() (error, error) { return nil, nil }
`
	analysis := analyzeSource(t, "calls", source)
	functions := make(map[string]Function)
	for _, fn := range analysis.Functions {
		functions[fn.Name] = fn
	}

	pair := functions["Pair"]
	if !pair.Context || !pair.Variadic || len(pair.Params) != 2 {
		t.Fatalf("unexpected parameters after context injection: %+v", pair.Signature)
	}
	if pair.Params[0].Kind != "bytes" || pair.Params[1].Kind != "slice" || pair.Params[1].Element.Kind != "uint8" {
		t.Fatalf("expected a binary prefix followed by individual bytes: %+v", pair.Params)
	}
	if pair.Result.Kind != "tuple" || len(pair.Result.Fields) != 2 {
		t.Fatalf("wrong tuple result: %+v", pair.Result)
	}
	first, second := pair.Result.Fields[0], pair.Result.Fields[1]
	if first.Name != "0" || first.Value.Kind != "int32" || second.Name != "1" || second.Value.Kind != "bool" {
		t.Fatalf("wrong tuple positions: %+v", pair.Result)
	}

	lookup := functions["Lookup"]
	if lookup.Context || lookup.Result.Kind != "tuple" || len(lookup.Result.Fields) != 2 || !lookup.Result.Fields[1].Value.Nullable() {
		t.Fatalf("wrong tuple without trailing error: %+v", lookup.Signature)
	}
	for name, expected := range map[string]string{"Single": "int64", "Ping": "void"} {
		fn := functions[name]
		if !fn.Context || fn.Params == nil || len(fn.Params) != 0 || fn.Result.Kind != expected {
			t.Fatalf("wrong context-only signature: %+v", fn.Signature)
		}
	}
	plain := functions["Plain"]
	if plain.Context || len(plain.Params) != 1 || plain.Params[0].Kind != "string" {
		t.Fatalf("unrelated Context type treated as injected: %+v", plain.Signature)
	}

	reasons := map[string]string{
		"Misplaced":   "context.Context must be the first parameter",
		"Repeated":    "context.Context must be the first parameter",
		"Distinct":    "unsupported Go type Other",
		"WrongOrder":  "return value #2",
		"DoubleError": "return type: unsupported Go type error",
	}
	if len(analysis.Unsupported) != len(reasons) {
		t.Fatalf("unexpected diagnostics %v", analysis.Unsupported)
	}
	for _, item := range analysis.Unsupported {
		if want := reasons[item.Name]; want == "" || !strings.Contains(item.Reason, want) {
			t.Errorf("%s diagnostic %q, want %q", item.Name, item.Reason, want)
		}
	}
}

func TestAnalyzeFile(t *testing.T) {
	const source = `package orders
type row struct{ Count int32 }
type Box[T any] struct{ Value T }
type Payload = Box[row]
func Accept(p Payload, rest ...byte) (row, error) { return p.Value, nil }
func Reject(payload chan int) {}
func Excluded[T any](value T) {}
func (row) Method() {}
func hidden() {}
`
	result := analyzeSource(t, "orders", source)
	if len(result.Declarations) != 1 || result.Declarations[0].Object.Name() != "Payload" {
		t.Fatalf("declarations: %v", result.Declarations)
	}
	if len(result.Functions) != 1 {
		t.Fatalf("unexpected exports: %v", ExportNames(result.Functions))
	}
	fn := result.Functions[0]
	if fn.Name != "Accept" || !fn.Variadic || fn.File != "orders.go" || len(fn.Params) != 2 {
		t.Fatalf("wrong signature: %+v", fn.Signature)
	}
	if fn.Params[0].Fields[0].Value.Fields[0].Value.Kind != "int32" || fn.Result.Fields[0].Name != "Count" {
		t.Fatal("lost concrete nested type")
	}
	if tail := fn.Params[1]; tail.Kind != "slice" || tail.Element.Kind != "uint8" {
		t.Fatal("byte rest argument is not a numeric list")
	}
	if len(result.Unsupported) != 2 || result.Unsupported[0].Name != "Reject" || !strings.Contains(result.Unsupported[0].Reason, "parameter payload") || result.Unsupported[1].Name != "Excluded" {
		t.Fatalf("wrong diagnostics: %v", result.Unsupported)
	}
}

func TestReverseParameters(t *testing.T) {
	source := analyzeSource(t, "reverse", `package reverse
import "iter"
type Record struct { ID int32 }
type Stream = iter.Seq2[Record, error]
type Lookup func(int32) (*Record, string, error)
func Read(Stream, Lookup, func() error) {}
func InvalidStream(iter.Seq2[int32, string]) {}
func InvalidCallback(func() (error, int32)) {}
func UnsupportedReply(func() chan string) {}
`)
	if len(source.Functions) != 1 || len(source.Unsupported) != 3 {
		t.Fatalf("unexpected exports: %+v, unsupported: %+v", source.Functions, source.Unsupported)
	}
	params := source.Functions[0].Params
	if params[0].Kind != "iterator" || params[0].Element.Kind != "struct" {
		t.Fatalf("unexpected input stream: %+v", params[0])
	}
	reply := params[1].Element
	if params[1].Kind != "callback" || reply.Kind != "tuple" || len(reply.Fields) != 2 || reply.Fields[0].Value.Kind != "pointer" || reply.Fields[1].Value.Kind != "string" {
		t.Fatalf("unexpected callback reply: %+v", reply)
	}
	if params[2].Element != nil {
		t.Fatal("error-only callbacks must have no value payload")
	}
}
