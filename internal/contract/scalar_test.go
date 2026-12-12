package contract

import (
	"strconv"
	"testing"
)

func TestScalarContract(t *testing.T) {
	for name, s := range scalars {
		if s.Family != "integer" && s.Family != "float" {
			continue
		}
		if s.Native {
			if name != "int" && name != "uint" || s.Bits != 64 {
				t.Fatal(name)
			}
			continue
		}
		if name == "duration" {
			if s != scalars["int64"] {
				t.Fatal(name)
			}
			continue
		}
		prefix := "int"
		if s.Unsigned {
			prefix = "uint"
		}
		if s.Family == "float" {
			prefix = "float"
		}
		if name != prefix+strconv.Itoa(s.Bits) {
			t.Fatal(name)
		}
	}
	if _, ok := Lookup("uintptr"); ok {
		t.Fatal("unsupported kind accepted")
	}
}
