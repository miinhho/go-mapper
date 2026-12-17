package main

import (
	"maps"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func write(t *testing.T, dir, path, text string) string {
	t.Helper()
	file := filepath.Join(dir, path)
	if err := os.MkdirAll(filepath.Dir(file), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(text), 0644); err != nil {
		t.Fatal(err)
	}
	return file
}

func TestRuntimeImports(t *testing.T) {
	dir := t.TempDir()
	const module = "example.org/runtime"
	const src = `//go:build custom

package worker
import (
    "C"
    "reflect"
    "example.org/runtime/codec"
    "example.org/runtime/third_party/foo.org/old"
    bar "bar.org/new"
)
`
	file := write(t, dir, "worker/extra_test.go", src)
	write(t, dir, "third_party/stale/dep.go", `package stale; import "stale.org/transitive"`)

	imports, edits, err := runtimeImports(dir, module)
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]bool{"foo.org/old": true, "bar.org/new": true}
	if !maps.Equal(imports, want) {
		t.Fatalf("imports: %v", imports)
	}
	updated := strings.Replace(src, "bar.org/new", module+"/third_party/bar.org/new", 1)
	if len(edits) != 1 || string(edits[file]) != updated {
		t.Fatalf("updated imports:\n%s", edits[file])
	}

	write(t, dir, "worker/extra_test.go", updated)
	imports, edits, err = runtimeImports(dir, module)
	if err != nil {
		t.Fatal(err)
	}
	if !maps.Equal(imports, want) || len(edits) != 0 {
		t.Fatalf("second pass: %v, %d edits", imports, len(edits))
	}
}

func TestPrivateImportsPreserveData(t *testing.T) {
	dir := t.TempDir()
	const modules = "# a.org/lib v1.0.0\n## explicit\na.org/lib\n# b.org/child v1.2.0\nb.org/child\n"
	manifest := write(t, dir, "modules.txt", modules)
	const src = `package lib
import (
    alias "b.org/child"
    _ "b.org/child/other"
)

//go:embed data
var data string
const descriptor = "b.org/child"
`
	file := write(t, dir, "a.org/lib/lib.go", src)
	asset := write(t, dir, "a.org/lib/data/asset.go", "not Go source")
	license := write(t, dir, "a.org/LICENSE", "b.org/child")
	if err := privatize(dir, "private/"); err != nil {
		t.Fatal(err)
	}
	for path, want := range map[string]string{
		manifest: modules,
		file:     strings.Replace(src, "b.org/child", "private/b.org/child", 1),
		asset:    "not Go source",
		license:  "b.org/child",
	} {
		got, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if string(got) != want {
			t.Errorf("%s:\n%s", path, got)
		}
	}
}
