package typescript

import (
	"go/ast"
	"go/importer"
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
	config := types.Config{Importer: importer.ForCompiler(fset, "source", nil)}
	checked, err := config.Check("rows", fset, []*ast.File{file}, nil)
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
	if !strings.Contains(result.Text, `{ "X": $go.Numeric<"int32", _$Mode>; "label": string; };`) || !strings.Contains(result.Text, ` = (_$Mode extends "output" ? Row : RowInput);`) || !strings.Contains(result.Text, `Promise<Alias>`) {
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
	if !strings.Contains(result.Text, " = string;\ntype ID = _$Shape$ID<\"output\">;\ntype IDInput = $go.GoType<_$Shape$ID<\"input\">, ID>;\nexport type { IDInput as ID }") ||
		!strings.Contains(result.Text, `function Echo(id: import("./rows.go").ID): globalThis.Promise<ID>`) {
		t.Fatal(result.Text)
	}
}

func TestDefinedScalarIdentity(t *testing.T) {
	result := Render(analyzeSource(t, `package rows
type UserID int64
type ID = UserID
type ProductID int64
type order struct { Customer ID; Products []ProductID }
func Echo(o order) order { return o }
`))
	for _, want := range []string{
		`$go.Defined<$go.int64, "rows.UserID", _$Mode>`,
		`$go.Defined<$go.int64, "rows.ProductID", _$Mode>`,
		` = (_$Mode extends "output" ? UserID : UserIDInput);`,
		`"Customer": ID; "Products": globalThis.Array<ProductID> | null;`,
	} {
		if !strings.Contains(result.Text, want) {
			t.Fatalf("missing %q in %s", want, result.Text)
		}
	}
}

func TestContextAndResultPositions(t *testing.T) {
	const source = `package rows
import "context"
type request = context.Context
type Count = int32
func Read(arg0 request, _ string, data ...byte) (Count, *int64, error) { return 0, nil, nil }
func Ready(context.Context) error { return nil }
`
	result := Render(analyzeSource(t, source))
	if !strings.Contains(result.Text, "function Read(arg0: string, ...data: globalThis.Array<number>): globalThis.Promise<[Count, $go.int64 | null]>") ||
		!strings.Contains(result.Text, "function Ready(): globalThis.Promise<void>") {
		t.Fatal(result.Text)
	}

	mapped := false
	for _, span := range result.Mappings {
		if span[2] == strings.Index(source, "arg0 request") {
			t.Fatal("generated arg0 points to the hidden context")
		}
		if result.Text[span[0]:span[0]+span[1]] == "data" && span[2] == strings.Index(source, "data ...byte") {
			mapped = true
		}
	}
	if !mapped {
		t.Fatal("missing rest parameter mapping after context")
	}
}

func TestRecursiveDeclarations(t *testing.T) {
	const source = `package rows
type Left struct { Right *Right }
type Right struct { Left *Left }
type private struct { Next *private }
func Tree(p *private) *private { return p }
func Pair(l Left, r Right) (Right, Left) { return r,l }
`
	result := Render(analyzeSource(t, source))
	for _, want := range []string{
		`"Right": (_$Mode extends "output" ? Right : RightInput) | null`,
		`"Left": (_$Mode extends "output" ? Left : LeftInput) | null`,
		`function Tree(p: _$Record0 | null): globalThis.Promise<_$Record0<"output"> | null>`,
		`"Next": _$Record0<_$Mode | "output"> | null`,
	} {
		if !strings.Contains(result.Text, want) {
			t.Fatalf("missing %q in %s", want, result.Text)
		}
	}
}

func TestGenericScalarAliasesAcrossAnalyses(t *testing.T) {
	// Separate files may choose different spellings for the same type
	// argument. Analyze them separately to avoid shared go/types instances.
	identity := func(arg string) string {
		t.Helper()
		file := analyzeSource(t, `package rows
type ID[T any] int64
type Octet = byte
type Code = rune
type Other uint8
type Payload = map[string][]Octet
func Read() ID[`+arg+`] { return 0 }
`)
		if len(file.Functions) != 1 || file.Functions[0].Result.ScalarID == "" {
			t.Fatalf("missing scalar identity for %s: %v", arg, file.Unsupported)
		}
		id := file.Functions[0].Result.ScalarID
		if declared := Render(file).Text; !strings.Contains(declared, quoteTS(id)) {
			t.Fatalf("missing brand %q for ID[%s] in %s", id, arg, declared)
		}
		return id
	}

	for _, pair := range [][2]string{
		{"byte", "uint8"},
		{"Octet", "uint8"},
		{"rune", "int32"},
		{"Code", "int32"},
		{"ID[Payload]", "ID[map[string][]uint8]"},
		{"struct{ Value *Octet }", "struct{ Value *uint8 }"},
		{"func(x Code) Octet", "func(int32) uint8"},
		{"interface{ Read() Octet }", "interface{ Read() uint8 }"},
	} {
		if a, b := identity(pair[0]), identity(pair[1]); a != b {
			t.Errorf("different brands for identical Go types: %q and %q", a, b)
		}
	}
	for _, arg := range []string{"int8", "Other", "[]byte", "ID[byte]"} {
		if identity("byte") == identity(arg) {
			t.Errorf("ID[byte] and ID[%s] share a brand", arg)
		}
	}
}
