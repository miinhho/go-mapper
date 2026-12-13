package typescript

import (
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"strings"
	"testing"

	"golang.org/x/tools/go/packages"

	"github.com/miinhho/go-mapper/internal/analyzer"
)

func analyzeSource(t *testing.T, source string) analyzer.File {
	t.Helper()
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "rows.go", source, parser.SkipObjectResolution)
	if err != nil {
		t.Fatal(err)
	}
	checked, err := new(types.Config).Check("rows", fset, []*ast.File{file}, nil)
	if err != nil {
		t.Fatal(err)
	}
	pkg := analyzer.New(&packages.Package{Fset: fset, Types: checked, Syntax: []*ast.File{file}})
	return pkg.Analyze(file)
}

func TestDeclarationPositionsAndSharedTypes(t *testing.T) {
	const source = "package rows\ntype (\nRow struct { private int; X int32; Hidden int32 `json:\"-\"`; Name string `json:\"label\"` }\nAlias = Row\n)\nfunc First() Row {return Row{}}\nfunc Second() Alias {return Row{}}"
	analysis := analyzeSource(t, source)
	if len(analysis.Functions) != 2 || &analysis.Functions[0].Result.Fields[0] != &analysis.Functions[1].Result.Fields[0] {
		t.Fatal("alias and original should share field analysis")
	}
	result := Render(analysis)
	if !strings.Contains(result.Text, `{ "X": $go.Numeric<"int32", _$Mode>; "label": string; };`) || !strings.Contains(result.Text, ` = RowInput<_$Mode>;`) || !strings.Contains(result.Text, `Promise<Alias>`) {
		t.Fatal(result.Text)
	}
	for _, span := range result.Mappings {
		if result.Text[span[0]:span[0]+span[1]] == "\"label\"" && source[span[2]:span[2]+span[3]] == "Name" {
			return
		}
	}
	t.Fatal("missing mapping after skipped fields")
}

func TestPromotedFieldPositions(t *testing.T) {
	const source = "package rows\ntype inner[T any] struct { hidden bool; Value T `json:\"value\"` }\ntype Row struct { inner[int64] }"
	result := Render(analyzeSource(t, source))
	if !strings.Contains(result.Text, `{ "value": $go.Numeric<"int64", _$Mode>; }`) {
		t.Fatal(result.Text)
	}

	for _, span := range result.Mappings {
		if result.Text[span[0]:span[0]+span[1]] == `"value"` && span[2] == strings.Index(source, "Value") && span[3] == len("Value") {
			return
		}
	}
	t.Fatal("missing mapping to the embedded generic field")
}

func TestOpaqueTextDeclaration(t *testing.T) {
	const source = `package rows
type ID struct { raw string }
func (id ID) MarshalText() ([]byte, error) { return []byte(id.raw), nil }
func (id *ID) UnmarshalText(b []byte) error { id.raw = string(b); return nil }
func Echo(id ID) ID { return id }
`
	result := Render(analyzeSource(t, source))
	if !strings.Contains(result.Text, " = string;\nexport type { IDInput as ID }") ||
		!strings.Contains(result.Text, "function Echo(id: IDInput): globalThis.Promise<ID>") {
		t.Fatal(result.Text)
	}
}
