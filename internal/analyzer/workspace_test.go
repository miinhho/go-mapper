package analyzer

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func TestWorkspaceSourceSelection(t *testing.T) {
	root := t.TempDir()
	t.Setenv("GOWORK", "")
	t.Setenv("GOPROXY", "off")
	writeInput(t, root, "go.work", "go 1.26.0\nuse ./app\nreplace example.org/lib => ./local\n")
	writeInput(t, root, "app/go.mod", "module example.org/app\ngo 1.26.0\nrequire example.org/lib v1.0.0\n")
	file := writeInput(t, root, "app/api.go", "package app\nimport \"example.org/lib\"\nconst Value = lib.Value\n")
	writeInput(t, root, "local/go.mod", "module example.org/lib\ngo 1.26.0\n")
	lib := writeInput(t, root, "local/lib.go", "package lib\nconst Value = 42\n")

	if _, _, err := new(Loader).Load(file, nil, ""); err != nil {
		t.Fatal(err)
	}
	deps, err := LoadDependencies(file, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(deps.Files, lib) {
		t.Fatalf("missing local replacement %s in %v", lib, deps.Files)
	}
}

func TestRebaseWorkspacePreservesChecksums(t *testing.T) {
	root, dir := t.TempDir(), t.TempDir()
	work := writeInput(t, root, "custom.work", "go 1.26.0\nuse ./app\n")
	const sums = "example.org/lib v1.0.0 h1:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=\n"
	writeInput(t, root, "custom.work.sum", sums)
	if _, err := RebaseWorkspace(work, dir); err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(filepath.Join(dir, "go.work.sum"))
	if err != nil || string(got) != sums {
		t.Fatalf("rebased checksums = %q, %v", got, err)
	}
}
