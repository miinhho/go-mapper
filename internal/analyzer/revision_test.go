package analyzer

import (
	"os"
	"path/filepath"
	"slices"
	"testing"
)

func writeInput(t *testing.T, root, name, content string) string {
	t.Helper()
	file := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(file), 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
	return file
}

func snapshot(t *testing.T, file string, deps Dependencies) Revision {
	t.Helper()
	revision, err := Snapshot(file, deps)
	if err != nil {
		t.Fatal(err)
	}
	return revision
}

func TestSnapshotLocalDependencies(t *testing.T) {
	t.Setenv("GOWORK", "off")
	root := t.TempDir()
	file := writeInput(t, root, "api.go", "package api")
	writeInput(t, root, "go.mod", "module example.org/api")
	dep := writeInput(t, root, "lib/sub/dep.go", "package sub")
	deps := Dependencies{Directories: []string{root, filepath.Dir(dep)}, Files: []string{file, dep}}
	initial := snapshot(t, file, deps)

	for _, name := range []string{"lib/sub/_draft.go", "lib/sub/.preview.go", "api_test.go", "notes.txt"} {
		writeInput(t, root, name, "ignored")
	}
	if snapshot(t, file, deps).Stamp != initial.Stamp {
		t.Fatal("unrelated inputs invalidated package")
	}
	for _, name := range []string{"lib/sub/new.go", "lib/sub/algo.sx"} {
		added := writeInput(t, root, name, "new")
		if snapshot(t, file, deps).Stamp == initial.Stamp {
			t.Errorf("missed addition of %s", name)
		}
		if err := os.Remove(added); err != nil {
			t.Fatal(err)
		}
		if snapshot(t, file, deps).Stamp != initial.Stamp {
			t.Errorf("unexpected revision after removal of %s", name)
		}
	}
}

func TestWorkerIgnoresModuleAndWorkspaceChanges(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("GOWORK", "off")
	writeInput(t, root, "go.mod", "module example.org/app\ngo 1.26.0\n")
	file := writeInput(t, root, "api/api.go", "package api")
	deps, err := LoadDependencies(file, nil)
	if err != nil {
		t.Fatal(err)
	}
	initial := snapshot(t, file, deps)
	if !slices.Equal(initial.WatchFiles, []string{file}) || !slices.Equal(initial.WatchDirs, []string{filepath.Dir(file)}) {
		t.Fatalf("unexpected worker watch inputs: %+v", initial)
	}

	t.Setenv("GOWORK", filepath.Join(root, "go.work"))
	for _, name := range []string{"go.mod", "go.sum", "go.work", "go.work.sum", "api/go.mod"} {
		writeInput(t, root, name, "changed")
	}
	if snapshot(t, file, deps).Stamp != initial.Stamp {
		t.Fatal("configuration change invalidated running worker")
	}
}

func TestSnapshotEmbeddedFiles(t *testing.T) {
	t.Setenv("GOWORK", "off")
	root := t.TempDir()
	file := writeInput(t, root, "api.go", "package api")
	embedded := writeInput(t, root, "_template.go", "old")
	assets := filepath.Join(root, "assets")
	writeInput(t, assets, "one.txt", "one")
	deps := Dependencies{
		Files:            []string{embedded},
		EmbedDirectories: []string{root, assets},
		EmbedPatterns:    map[string][]string{root: {filepath.Join(assets, "*.txt")}},
	}
	initial := snapshot(t, file, deps)
	writeInput(t, assets, "notes.md", "ignored")
	if snapshot(t, file, deps).Stamp != initial.Stamp {
		t.Fatal("unmatched asset invalidated the package")
	}

	writeInput(t, root, "_template.go", "new")
	edited := snapshot(t, file, deps)
	if edited.Stamp == initial.Stamp {
		t.Fatal("missed an explicitly embedded input with an ignored source name")
	}
	added := writeInput(t, assets, "two.txt", "two")
	next := snapshot(t, file, deps)
	if next.Stamp == edited.Stamp || !slices.Contains(next.WatchFiles, added) {
		t.Fatal("missed a new match for an embed pattern")
	}
}

func TestEditorRevisionUsesNearestModuleAndWorkspace(t *testing.T) {
	t.Setenv("GOWORK", "auto")
	root := t.TempDir()
	file := writeInput(t, root, "app/api.go", "package api")
	writeInput(t, root, "go.mod", "outer")
	writeInput(t, root, "go.work", "outer")
	read := func() string {
		t.Helper()
		stamp, err := EditorRevision(file)
		if err != nil {
			t.Fatal(err)
		}
		return stamp
	}

	outer := read()
	writeInput(t, root, "app/go.mod", "inner")
	writeInput(t, root, "app/go.work", "inner")
	inner := read()
	if inner == outer {
		t.Fatal("missed new module and workspace")
	}
	writeInput(t, root, "go.mod", "edited")
	writeInput(t, root, "go.work.sum", "edited")
	if read() != inner {
		t.Fatal("shadowed parent config affected revision")
	}
	writeInput(t, root, "app/go.work.sum", "active")
	if read() == inner {
		t.Fatal("missed selected workspace checksum")
	}

	work := writeInput(t, root, "external/go.work", "explicit")
	t.Setenv("GOWORK", work)
	explicit := read()
	writeInput(t, root, "external/go.work", "changed")
	if read() == explicit {
		t.Fatal("missed explicit workspace")
	}
	explicit = read()
	writeInput(t, root, "external/go.work.sum", "edited")
	if read() == explicit {
		t.Fatal("missed explicit workspace checksum")
	}
}
