package analyzer

import (
	"go/token"
	"go/types"
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/miinhho/go-mapper/internal/runtime/contract"
)

func valueType(typ types.Type, qualify types.Qualifier) (contract.Value, error) {
	walk := typeWalk{cache: make(map[types.Type]mappedType)}
	return walk.visit(typ, qualify)
}

func TestValueTypeBoundaries(t *testing.T) {
	integer := types.Typ[types.Int32]
	key := types.NewNamed(types.NewTypeName(token.NoPos, nil, "Key", nil), types.Typ[types.String], nil)
	tests := []struct {
		name string
		typ  types.Type
		kind string
		err  string
	}{
		{name: "alias", typ: types.NewAlias(types.NewTypeName(token.NoPos, nil, "Count", nil), integer), kind: "int32"},
		{name: "native integer", typ: types.Typ[types.Int], kind: "int"},
		{name: "empty struct", typ: types.NewStruct(nil, nil), kind: "struct"},
		{name: "any", typ: types.Universe.Lookup("any").Type(), kind: "dynamic"},
		{name: "empty interface", typ: types.NewInterfaceType(nil, nil).Complete(), kind: "dynamic"},
		{name: "interface with methods", typ: types.Universe.Lookup("error").Type(), err: "unsupported Go type"},
		{name: "slice", typ: types.NewSlice(integer), kind: "slice"},
		{name: "nested slice", typ: types.NewSlice(types.NewSlice(integer)), kind: "slice"},
		{name: "pointer", typ: types.NewPointer(integer), kind: "pointer"},
		{name: "map", typ: types.NewMap(types.Typ[types.String], integer), kind: "map"},
		{name: "defined string key", typ: types.NewMap(key, integer), kind: "map"},
		{name: "nullable target", typ: types.NewPointer(types.NewSlice(integer)), err: "unsupported Go type"},
		{name: "integer key", typ: types.NewMap(integer, integer), kind: "map"},
		{name: "boolean key", typ: types.NewMap(types.Typ[types.Bool], integer), kind: "map"},
		{name: "float key", typ: types.NewMap(types.Typ[types.Float64], integer), err: "unsupported map key float64"},
		{name: "pointer key", typ: types.NewMap(types.NewPointer(integer), integer), err: "unsupported map key *int32"},
		{name: "address key", typ: types.NewMap(types.Typ[types.Uintptr], integer), err: "unsupported map key uintptr"},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got, err := valueType(test.typ, nil)
			if test.err != "" {
				if err == nil || !strings.Contains(err.Error(), test.err) {
					t.Fatalf("valueType error = %v, want %q", err, test.err)
				}
				return
			}
			if err != nil || got.Kind != test.kind {
				t.Fatalf("valueType = %v, %v, want kind %q", got, err, test.kind)
			}
		})
	}
}

func FuzzStructPropertyNames(f *testing.F) {
	for _, seed := range []string{"", "-", "First", "Second", "some,name", ",omitempty", "alias,omitzero", "alias,omitzero,omitempty", ",string", "-,omitempty", "__proto__", "한글", "\xff"} {
		f.Add(seed)
	}
	f.Fuzz(func(t *testing.T, name string) {
		typ := types.NewStruct([]*types.Var{
			types.NewField(token.NoPos, nil, "First", types.Typ[types.Int32], false),
			types.NewField(token.NoPos, nil, "Second", types.Typ[types.Int32], false),
		}, []string{"", "json:" + strconv.Quote(name)})
		got, err := valueType(typ, nil)
		ignored := name == "-"
		parts := strings.Split(name, ",")
		name = parts[0]
		unsupported := false
		for _, option := range parts[1:] {
			if option != "omitzero" && option != "omitempty" {
				unsupported = true
			}
		}
		if name == "First" || unsupported || !utf8.ValidString(name) {
			if err == nil {
				t.Fatalf("accepted unsupported property %q", name)
			}
			return
		}
		if err != nil {
			t.Fatal(err)
		}
		if ignored {
			if len(got.Fields) != 1 {
				t.Fatalf("ignored property appears in %v", got.Fields)
			}
			return
		}
		if name == "" {
			name = "Second"
		}
		if len(got.Fields) != 2 || got.Fields[1].Name != name {
			t.Fatalf("properties = %v, want First and %q", got.Fields, name)
		}
	})
}
