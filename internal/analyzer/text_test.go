package analyzer

import (
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"testing"
)

func TestOpaqueEncoding(t *testing.T) {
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

type StringResult struct { data string }
func (StringResult) MarshalText() (string, error) { return "", nil }
func (*StringResult) UnmarshalText([]byte) error { return nil }

type ExtraArgument struct { data string }
func (ExtraArgument) MarshalJSON(bool) ([]byte, error) { return nil, nil }
func (*ExtraArgument) UnmarshalJSON([]byte) error { return nil }

type Payload struct { data string }
func (*Payload) MarshalJSON() ([]byte,error) { return nil,nil }
func (*Payload) UnmarshalJSON([]byte) error { return nil }
type Promoted struct { Payload; Public string }
type Public struct { Value string }
func (Public) MarshalJSON() ([]byte,error) { return nil,nil }
func (*Public) UnmarshalJSON([]byte) error { return nil }
type Both struct { data string }
func (Both) MarshalJSON() ([]byte,error) { return nil,nil }
func (*Both) UnmarshalJSON([]byte) error { return nil }
func (Both) MarshalText() ([]byte,error) { return nil,nil }
func (*Both) UnmarshalText([]byte) error { return nil }
type Asymmetric struct { data string }
func (Asymmetric) MarshalJSON() ([]byte,error) { return nil,nil }
func (*Asymmetric) UnmarshalText([]byte) error { return nil }
type ValueReceiver struct { data string }
func (ValueReceiver) MarshalJSON() ([]byte,error) { return nil,nil }
func (ValueReceiver) UnmarshalJSON([]byte) error { return nil }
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

	want := map[string]string{"Code": "text", "Both": "text", "Payload": "json"}
	for _, name := range pkg.Scope().Names() {
		named := pkg.Scope().Lookup(name).Type().(*types.Named)
		if got := opaqueEncoding(named); got != want[name] {
			t.Errorf("%s mapped to %q, want %q", name, got, want[name])
		}
	}
}
