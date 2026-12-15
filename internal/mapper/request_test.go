package mapper_test

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"

	"github.com/miinhho/go-mapper/internal/analyzer"
	"github.com/miinhho/go-mapper/internal/mapper"
)

func TestRuntimeAndDependencyScanTrackTheSameEmbeddedInputs(t *testing.T) {
	t.Setenv("GOWORK", "off")
	root := t.TempDir()
	put := func(name, content string) {
		t.Helper()
		path := filepath.Join(root, name)
		if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	put("go.mod", "module example.org/assets\ngo 1.26.0\n")
	put("assets.go", `package assets
import "embed"
//go:embed public all:private
var assets embed.FS
func Read(name string) ([]byte, error) { return assets.ReadFile(name) }
`)
	put("public/en/title.txt", "Hello")
	put("public/_draft/title.txt", "Draft")
	put("private/.config/title.txt", "Settings")

	file := filepath.Join(root, "assets.go")
	var scan analyzer.Dependencies
	var runtime struct {
		Names        []string
		Dependencies analyzer.Dependencies
	}
	run := func(mode string, result any) {
		t.Helper()
		var input, output bytes.Buffer
		if err := json.NewEncoder(&input).Encode(map[string]any{"file": file, mode: true}); err != nil {
			t.Fatal(err)
		}
		if err := mapper.Run(&input, &output); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal(output.Bytes(), result); err != nil {
			t.Fatal(err)
		}
	}
	run("dependenciesOnly", &scan)
	run("runtime", &runtime)
	if !slices.Equal(runtime.Names, []string{"Read"}) {
		t.Fatalf("runtime exports = %v, want [Read]", runtime.Names)
	}
	if !reflect.DeepEqual(scan, runtime.Dependencies) {
		t.Fatalf("runtime dependencies %+v disagree with scan %+v", runtime.Dependencies, scan)
	}
	for dir, want := range map[string]bool{"public/en": true, "public/_draft": false, "private/.config": true} {
		path := filepath.Join(root, dir)
		if got := slices.Contains(scan.EmbedDirectories, path); got != want {
			t.Errorf("watch directory %s = %t, want %t", dir, got, want)
		}
		if got := slices.Contains(scan.Files, filepath.Join(path, "title.txt")); got != want {
			t.Errorf("watch file in %s = %t, want %t", dir, got, want)
		}
	}
}
