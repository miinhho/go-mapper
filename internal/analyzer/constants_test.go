package analyzer

import (
	"strings"
	"testing"
)

func TestConstantExports(t *testing.T) {
	mod := analyzeSource(t, "status", `package status
type State int32
const (
	Pending State = iota
	_
	Active
	private
)
const Yes, No = true, false
const Label = "ok\"\n"
const Rune = '한'
const Tiny int64 = 3
const Big uint64 = 1<<64 - 1
const Safe = -(1<<53 - 1)
const Limit = 1<<53
const Larger = -1<<100
const Exact = 1.125
const Typed float64 = 0.1
const Inexact = 0.1
const Invalid = "\xff"
const Complex = 1i
const Pointer uintptr = 0
`)
	want := map[string]string{
		"Pending": "0", "Active": "2", "Yes": "true", "No": "false", "Label": `"ok\"\n"`, "Rune": "54620",
		"Tiny": "3n", "Big": "18446744073709551615n", "Safe": "-9007199254740991",
		"Limit": "9007199254740992n", "Larger": "-1267650600228229401496703205376n",
		"Exact": "1.125", "Typed": "0.1",
	}
	if len(mod.Constants) != len(want) || len(mod.Functions) != 0 {
		t.Fatalf("unexpected exports: %+v, %+v", mod.Constants, mod.Unsupported)
	}
	for _, item := range mod.Constants {
		if item.Literal != want[item.Name] {
			t.Errorf("%s = %s, want %s", item.Name, item.Literal, want[item.Name])
		}
	}
	if mod.Constants[1].Value.ScalarID != "status.State" {
		t.Fatal("implicit iota expression lost its declared type")
	}
	reasons := map[string]string{"Inexact": "exactly", "Invalid": "UTF-8", "Complex": "unsupported", "Pointer": "uintptr"}
	if len(mod.Unsupported) != len(reasons) {
		t.Fatalf("unexpected unsupported exports: %+v", mod.Unsupported)
	}
	for _, item := range mod.Unsupported {
		if reason := reasons[item.Name]; reason == "" || !strings.Contains(item.Reason, reason) {
			t.Errorf("unexpected diagnostic: %+v", item)
		}
	}
}
