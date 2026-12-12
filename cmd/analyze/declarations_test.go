package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"strings"
	"testing"

	"golang.org/x/tools/go/packages"
)

func TestDeclarationPositionsAndSharedTypes(t *testing.T) {
	const source = "package rows\ntype (\nRow struct { private int; X int32; Hidden int32 `json:\"-\"`; Name string `json:\"label\"` }\nAlias = Row\n)\nfunc First() Row {return Row{}}\nfunc Second() Alias {return Row{}}"
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "rows.go", source, parser.SkipObjectResolution)
	if err != nil {
		t.Fatal(err)
	}
	checked, err := new(types.Config).Check("rows", fset, []*ast.File{file}, nil)
	if err != nil {
		t.Fatal(err)
	}
	pkg := newPackageAnalysis(&packages.Package{Fset: fset, Types: checked, Syntax: []*ast.File{file}})
	functions, unsupported := exports(pkg, file)
	if len(functions) != 2 || &functions[0].Result.Fields[0] != &functions[1].Result.Fields[0] {
		t.Fatal("alias and original should share field analysis")
	}
	result := renderModule(pkg, "rows.go", functions, unsupported)
	if !strings.Contains(result.Text, `{ "X": $go.Numeric<"int32", _$Mode>; "label": string; };`) || !strings.Contains(result.Text, ` = Row<_$Mode>;`) || !strings.Contains(result.Text, `Promise<Alias<"output">>`) {
		t.Fatal(result.Text)
	}
	for _, span := range result.Mappings {
		if result.Text[span[0]:span[0]+span[1]] == "\"label\"" && source[span[2]:span[2]+span[3]] == "Name" {
			return
		}
	}
	t.Fatal("missing mapping after skipped fields")
}
