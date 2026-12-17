package mapper_test

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/miinhho/go-mapper/internal/analyzer"
	"github.com/miinhho/go-mapper/internal/mapper"
)

func TestFailedAnalysisRetainsWatchInputsOnlyOnRequest(t *testing.T) {
	t.Setenv("GOWORK", "off")
	root := t.TempDir()
	file := filepath.Join(root, "api.go")
	for name, content := range map[string]string{
		"go.mod":    "module example.org/broken\ngo 1.26.0\n",
		"api.go":    "package api\nconst Label = prefix\n",
		"helper.go": "package api\nconst prefix =\n",
	} {
		if err := os.WriteFile(filepath.Join(root, name), []byte(content), 0600); err != nil {
			t.Fatal(err)
		}
	}
	run := func(watch bool) ([]byte, error) {
		t.Helper()
		var input, output bytes.Buffer
		if err := json.NewEncoder(&input).Encode(map[string]any{"file": file, "runtime": true, "watch": watch}); err != nil {
			t.Fatal(err)
		}
		err := mapper.Run(&input, &output)
		return output.Bytes(), err
	}
	plain, diagnostic := run(false)
	if diagnostic == nil || len(plain) != 0 {
		t.Fatalf("ordinary analysis should fail without output, got %s, %v", plain, diagnostic)
	}
	data, err := run(true)
	if err != nil {
		t.Fatal(err)
	}
	var failure struct {
		Diagnostic   string
		Stamp        string
		Dependencies analyzer.Dependencies
	}
	if err := json.Unmarshal(data, &failure); err != nil {
		t.Fatal(err)
	}
	snapshot, err := analyzer.Snapshot(file, failure.Dependencies)
	if err != nil {
		t.Fatal(err)
	}
	if failure.Diagnostic != diagnostic.Error() || failure.Stamp != snapshot.Stamp {
		t.Fatalf("unexpected failure response %s", data)
	}
}

func TestBuildCheckTracksRuntimeEmbeddedInputs(t *testing.T) {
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

	var runtime struct {
		Names        []string
		Stamp        string
		File         string
		Dependencies analyzer.Dependencies
	}
	var input, output bytes.Buffer
	if err := json.NewEncoder(&input).Encode(map[string]any{"file": file, "runtime": true}); err != nil {
		t.Fatal(err)
	}
	if err := mapper.Run(&input, &output); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(output.Bytes(), &runtime); err != nil {
		t.Fatal(err)
	}
	runtime.File = file
	scan := runtime.Dependencies
	if !slices.Equal(runtime.Names, []string{"Read"}) {
		t.Fatalf("runtime exports = %v, want [Read]", runtime.Names)
	}
	check := func() error {
		var request bytes.Buffer
		if err := json.NewEncoder(&request).Encode(runtime); err != nil {
			t.Fatal(err)
		}
		return mapper.Check(&request, io.Discard)
	}
	if err := check(); err != nil {
		t.Fatal(err)
	}
	put("public/en/title.txt", "World")
	if err := check(); !errors.Is(err, mapper.ErrStale) {
		t.Fatalf("changed asset: %v", err)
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
