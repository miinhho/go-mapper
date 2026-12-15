package workergen

import "testing"

func TestPromotedRecursiveRecords(t *testing.T) {
	root := t.TempDir()
	t.Setenv("GOWORK", "off")
	write(t, root, "go.mod", "module example.org/records\ngo 1.26.0\n")
	entry := analyzeEntry(t, write(t, root, "records.go", `package records

type A struct { Next *A; Link *B }
type B struct { A }
type C struct { A }
func Echo(x C) C { return x }
`))
	if len(entry.Signatures) != 1 || entry.Signatures[0].Name != "Echo" {
		t.Fatalf("expected Echo in the generated schema, got %v", entry.Signatures)
	}
}
