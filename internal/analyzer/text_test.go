package analyzer

import (
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"testing"
)

func TestOpaqueText(t *testing.T) {
	const src = `package example
type Code struct { data string }
func (Code) MarshalText() ([]byte,error) { return nil,nil }
func (*Code) UnmarshalText([]byte) error { return nil }
type OneWay struct { data string }
func (OneWay) MarshalText() ([]byte,error) { return nil,nil }
type Outer struct { Code; Public string }
type Copy struct { data string }
func (Copy) MarshalText() ([]byte,error) { return nil,nil }
func (Copy) UnmarshalText([]byte) error { return nil }
type Wrong struct { data string }
func (Wrong) MarshalText() ([]byte,error) { return nil,nil }
func (*Wrong) UnmarshalText(...byte) error { return nil }
`
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, "example.go", src, parser.SkipObjectResolution)
	if err != nil {
		t.Fatal(err)
	}
	pkg, err := new(types.Config).Check("example", fset, []*ast.File{file}, nil)
	if err != nil {
		t.Fatal(err)
	}

	for _, name := range pkg.Scope().Names() {
		named := pkg.Scope().Lookup(name).Type().(*types.Named)
		if opaqueText(named) != (name == "Code") {
			t.Errorf("unexpected text mapping for %s", name)
		}
	}
}
