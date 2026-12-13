package analyzer

import (
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"slices"
	"strconv"
	"strings"
	"testing"

	"golang.org/x/tools/go/packages"
	"pgregory.net/rapid"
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
type Skipped struct { Ignored chan int "json:\"-\"" }
type Layer struct { Skipped }
type Promoted struct { Layer; Count int32 }
type Named struct { Skipped "json:\"group\"" }
type Pointer struct { *Skipped }
type Opaque struct { data int }
type Unsafe struct { Opaque; Count int32 }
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
		{"Promoted", []string{"Count"}, [][]int{{1}}},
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
		// Promoted cached Skipped and Layer. Neither is a standalone value.
		"Skipped": "no mapped Go fields",
		"Layer":   "no mapped Go fields",
		"Named":   "no mapped Go fields",
		"Pointer": "no mapped Go fields",
		"Unsafe":  "no mapped Go fields",
	} {
		_, err := analysis.Value(pkg.Scope().Lookup(name).Type())
		if err == nil || !strings.Contains(err.Error(), reason) {
			t.Errorf("%s got %v, want %s", name, err, reason)
		}
	}
}

// Moving fields into an untagged value embed changes their index paths, but
// not the public keys, collision checks, or values visible to TypeScript.
func TestPromotedJSONFields(t *testing.T) {
	tags := rapid.SampledFrom([]string{"-", "", ",omitempty", "item,omitzero", "ID", "__proto__", "a.b", "한글"})
	rapid.Check(t, func(t *rapid.T) {
		names := rapid.SliceOfN(tags, 1, 6).Draw(t, "names")
		fields := make([]*types.Var, len(names))
		labels := make([]string, len(names))
		for i, name := range names {
			fields[i] = types.NewField(token.NoPos, nil, "Field"+strconv.Itoa(i), types.Typ[types.Int32], false)
			labels[i] = "json:" + strconv.Quote(name)
		}
		id := types.NewField(token.NoPos, nil, "ID", types.Typ[types.String], false)
		flat := types.NewStruct(append([]*types.Var{id}, fields...), append([]string{""}, labels...))
		group := types.NewNamed(types.NewTypeName(token.NoPos, nil, "Group", nil), types.NewStruct(fields, labels), nil)
		embed := types.NewField(token.NoPos, nil, "Group", group, true)
		nested := types.NewStruct([]*types.Var{id, embed}, nil)

		want, flatErr := valueType(flat, nil, make(map[types.Type]bool))
		got, err := valueType(nested, nil, make(map[types.Type]bool))
		if flatErr != nil {
			if err == nil || !strings.Contains(err.Error(), "repeats property name") {
				t.Fatalf("flat error %v, promoted error %v", flatErr, err)
			}
			return
		}
		if err != nil || len(got.Fields) != len(want.Fields) {
			t.Fatalf("flat fields %v, promoted fields %v, error %v", want.Fields, got.Fields, err)
		}
		for i, field := range want.Fields {
			path := field.Index
			if i > 0 {
				path = []int{1, field.Index[0] - 1}
			}
			actual := got.Fields[i]
			if actual.Name != field.Name || actual.Value.Kind != field.Value.Kind || !slices.Equal(actual.Index, path) {
				t.Fatalf("promoted field %d = %+v, want %q at %v", i, actual, field.Name, path)
			}
		}
	})
}
