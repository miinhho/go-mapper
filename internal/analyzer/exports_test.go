package analyzer

import (
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"strings"
	"testing"

	"golang.org/x/tools/go/packages"
)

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
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "orders.go", source, parser.SkipObjectResolution)
	if err != nil {
		t.Fatal(err)
	}
	pkg, err := new(types.Config).Check("orders", fset, []*ast.File{file}, nil)
	if err != nil {
		t.Fatal(err)
	}
	result := New(&packages.Package{Fset: fset, Types: pkg, Syntax: []*ast.File{file}}).Analyze(file)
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
