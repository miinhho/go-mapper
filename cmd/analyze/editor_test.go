package main

import (
	"os"
	"path/filepath"
	"testing"

	"golang.org/x/tools/go/packages"
)

func TestEditorSession(t *testing.T) {
	dir := t.TempDir()
	put := func(name, source string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(source), 0600); err != nil {
			t.Fatal(err)
		}
	}
	put("go.mod", "module example.org/editor\n\ngo 1.26.0\n")
	put("a.go", "package editor\nimport \"strings\"\nfunc A(s string) string {return strings.TrimSpace(s)}")
	put("b.go", "package editor\nfunc B() int32 {return 1}")
	var session packageLoader
	config := &packages.Config{Dir: dir, Mode: packages.LoadSyntax | packages.NeedModule}
	load := func(version string) *packages.Package {
		t.Helper()
		pkg, err := session.load(config, version)
		if err != nil {
			t.Fatal(err)
		}
		return pkg
	}
	first := load("v1")
	if load("v1") != first {
		t.Fatal("unchanged package reloaded")
	}
	config.Overlay = map[string][]byte{filepath.Join(dir, "b.go"): []byte("package editor\nfunc C() int32 {return 2}")}
	if load("v1").Types.Scope().Lookup("C") == nil {
		t.Fatal("stale overlay")
	}
	config.Overlay = nil
	if load("v1").Types.Scope().Lookup("C") != nil {
		t.Fatal("overlay leaked")
	}
	if load("v2") == first {
		t.Fatal("stale revision")
	}
	if err := os.Mkdir(filepath.Join(dir, "other"), 0700); err != nil {
		t.Fatal(err)
	}
	put("other/lib.go", "package other\nconst N=1")
	put("b.go", "package editor\nimport \"example.org/editor/other\"\nfunc B() int32 {return other.N}")
	withImport := load("v3")
	if load("v3") == withImport {
		t.Fatal("reused package with external inputs")
	}
	put("value.txt", "first")
	put("b.go", "package editor\nimport _ \"embed\"\n//go:embed value.txt\nvar data string\n")
	load("v4")
	if err := os.Remove(filepath.Join(dir, "value.txt")); err != nil {
		t.Fatal(err)
	}
	if _, err := session.load(config, "v4"); err == nil {
		t.Fatal("missing embed input was hidden by a stale package")
	}
}
