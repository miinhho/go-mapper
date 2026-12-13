package analyzer

import (
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"slices"
	"strings"
	"testing"

	"golang.org/x/tools/go/packages"
)

func TestEmbeddedFieldPaths(t *testing.T) {
	const source = `package records
type hidden struct { skip string; ID int32 "json:\"id\"" }
type Base struct { hidden; Status string }
type Label struct { ID string "json:\"label\"" }
type Extra struct { Flag bool }
type Empty struct{}
type internal struct{ data chan int }
type Row struct {
	*internal
	Count int32
	Base
	Label
	*Extra
	Empty "json:\"details\""
}
type Collision struct { Base; Other int "json:\"id\"" }
type Ambiguous struct { Base; hidden }
type HiddenPointer struct { *hidden; Count int }
type Ignored struct { *hidden "json:\"-\""; Count int }
type PrivateTagged struct { hidden "json:\"embedded\"" }
`
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "records.go", source, parser.SkipObjectResolution)
	if err != nil {
		t.Fatal(err)
	}
	pkg, err := new(types.Config).Check("records", fset, []*ast.File{file}, nil)
	if err != nil {
		t.Fatal(err)
	}
	analysis := New(&packages.Package{Fset: fset, Types: pkg, Syntax: []*ast.File{file}})
	for _, test := range []struct {
		name  string
		keys  []string
		paths [][]int
	}{
		{"Row", []string{"Count", "id", "Status", "label", "Extra", "details"}, [][]int{{1}, {2, 0, 1}, {2, 1}, {3, 0}, {4}, {5}}},
		// Prefixing a path for Row must not mutate the cached child.
		{"Base", []string{"id", "Status"}, [][]int{{0, 1}, {1}}},
		{"hidden", []string{"id"}, [][]int{{1}}},
		{"Ignored", []string{"Count"}, [][]int{{1}}},
	} {
		value, err := analysis.Value(pkg.Scope().Lookup(test.name).Type())
		if err != nil {
			t.Fatal(err)
		}
		if len(value.Fields) != len(test.keys) {
			t.Fatalf("%s fields = %v", test.name, value.Fields)
		}
		for i, field := range value.Fields {
			if field.Name != test.keys[i] || !slices.Equal(field.Index, test.paths[i]) {
				t.Errorf("%s field %d = %+v", test.name, i, field)
			}
		}
	}

	for name, reason := range map[string]string{
		"Collision":     "repeats property name",
		"Ambiguous":     "repeats property name",
		"HiddenPointer": "cannot set unexported embedded field",
		"PrivateTagged": "cannot set unexported embedded field",
	} {
		_, err := analysis.Value(pkg.Scope().Lookup(name).Type())
		if err == nil || !strings.Contains(err.Error(), reason) {
			t.Errorf("%s got %v, want %s", name, err, reason)
		}
	}
}
