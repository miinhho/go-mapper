package workergen

import (
	"encoding/json"
	"fmt"
	"go/parser"
	"go/token"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/mod/modfile"

	"github.com/miinhho/go-mapper/internal/analyzer"
)

func write(t *testing.T, dir, name, body string) string {
	t.Helper()
	path := filepath.Join(dir, name)
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(body), 0600); err != nil {
		t.Fatal(err)
	}
	return path
}

func analyzeEntry(t *testing.T, path string) Entry {
	t.Helper()
	pkg, f, err := new(analyzer.Loader).Load(path, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	result, _, err := analyze(pkg, f)
	if err != nil {
		t.Fatal(err)
	}
	return Entry{
		File: path, Package: result.Package, Schema: result.Schema,
		Signatures: result.Signatures, ConstantDigest: result.ConstantDigest,
	}
}

const testRuntimeModule = "mapper.test/internal/alternate"

func testRuntime(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	write(t, dir, "go.mod", "module "+testRuntimeModule+"\ngo 1.26.0\n")
	return dir
}

func testBuild(t *testing.T) buildWorkspace {
	t.Helper()
	build, err := newBuildWorkspace(os.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		if err := build.close(); err != nil {
			t.Error(err)
		}
	})
	return build
}

func TestGroupWorkspace(t *testing.T) {
	root := t.TempDir()
	t.Setenv("GOWORK", "off")
	const src = `package parser

const Version = "stable"
type Summary struct { Name string }
func Parse(x Summary) Summary { return x }
`
	write(t, root, "z/go.mod", "module z.test/parser\ngo 1.26.0\n")
	write(t, root, "a/go.mod", "module a.test/parser\ngo 1.26.0\n")
	first := analyzeEntry(t, write(t, root, "z/parser.go", src))
	second := analyzeEntry(t, write(t, root, "a/internal/csv/parser.go", src))
	payload, err := json.Marshal([]Entry{first, second})
	if err != nil {
		t.Fatal(err)
	}
	var entries []Entry
	if err = json.Unmarshal(payload, &entries); err != nil {
		t.Fatal(err)
	}

	check := func(t *testing.T) *modfile.WorkFile {
		t.Helper()
		build := testBuild(t)
		dir := build.dir
		if err := build.prepare(entries, testRuntime(t)); err != nil {
			t.Fatal(err)
		}
		main := filepath.Join(dir, "main.go")
		source, err := parser.ParseFile(token.NewFileSet(), main, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		imports := make(map[string]bool)
		for _, spec := range source.Imports {
			imports[strings.Trim(spec.Path.Value, "\"")] = true
		}
		for _, sub := range []string{"binding", "contract", "worker"} {
			if !imports[testRuntimeModule+"/"+sub] {
				t.Errorf("missing runtime import %s/%s", testRuntimeModule, sub)
			}
		}
		manifest, err := os.ReadFile(filepath.Join(dir, "go.mod"))
		if err != nil {
			t.Fatal(err)
		}
		if modfile.ModulePath(manifest) != testRuntimeModule+"/gomapperworker" {
			t.Fatalf("worker module outside runtime namespace:\n%s", manifest)
		}

		data, err := os.ReadFile(filepath.Join(dir, "go.work"))
		if err != nil {
			t.Fatal(err)
		}
		work, err := modfile.ParseWork("go.work", data, nil)
		if err != nil {
			t.Fatal(err)
		}
		if len(work.Use) != 5 { // Both consumers, runtime, worker and private adapter.
			t.Fatalf("unexpected workspace:\n%s", data)
		}
		return work
	}
	t.Run("standalone modules", func(t *testing.T) { check(t) })
	t.Run("shared workspace", func(t *testing.T) {
		path := write(t, root, "go.work", "go 1.26.0\nuse ./a\nuse ./z\nreplace dep.test/lib => ./local\n")
		t.Setenv("GOWORK", path)
		work := check(t)
		if len(work.Replace) != 1 || work.Replace[0].New.Path != filepath.Join(root, "local") {
			t.Fatal("lost local replacement")
		}
	})
	t.Run("independent workspaces", func(t *testing.T) {
		t.Setenv("GOWORK", "")
		for _, module := range []string{"a", "z"} {
			write(t, root, module+"/go.work", "go 1.26.0\nuse .\n")
		}
		if err := testBuild(t).prepare(entries, testRuntime(t)); err == nil || !strings.Contains(err.Error(), "shared go.work") || !strings.Contains(err.Error(), "isolate") {
			t.Fatalf("expected conflicting workspaces with isolation hint, got %v", err)
		}
	})
	t.Run("incompatible replacements", func(t *testing.T) {
		for _, module := range []string{"a", "z"} {
			write(t, root, module+"/go.mod", "module "+module+".test/parser\ngo 1.26.0\nreplace dep.test/lib => ./local\n")
		}
		if err := testBuild(t).prepare(entries, testRuntime(t)); err == nil || !strings.Contains(err.Error(), "isolate") || !strings.Contains(err.Error(), "dep.test/lib") {
			t.Fatalf("expected replacement conflict with isolation hint, got %v", err)
		}
	})
}

func TestGroupImportsPrivatePackagesAcrossModules(t *testing.T) {
	root := t.TempDir()
	t.Setenv("GOWORK", "off")
	var entries []Entry
	for _, module := range []string{"a.test", "b.test"} {
		write(t, root, module+"/go.mod", "module "+module+"\ngo 1.26.0\n")
		// The first private adapter used to collide with this public sibling.
		for _, path := range []string{"internal/csv", "gomapperadapter0", "internal/json/internal"} {
			file := write(t, root, module+"/"+path+"/read.go", "package data\nfunc Read() int32 { return 7 }\n")
			entries = append(entries, analyzeEntry(t, file))
		}
	}

	build := testBuild(t)
	dir := build.dir
	if err := build.prepare(entries, testRuntime(t)); err != nil {
		t.Fatal(err)
	}
	main, err := parser.ParseFile(token.NewFileSet(), filepath.Join(dir, "main.go"), nil, parser.ImportsOnly)
	if err != nil {
		t.Fatal(err)
	}

	// Compile the actual imports without requiring native IPC to link a worker.
	var imports []string
	for _, spec := range main.Imports {
		if spec.Name != nil && strings.HasPrefix(spec.Name.Name, "target") {
			imports = append(imports, strings.Trim(spec.Path.Value, "\""))
		}
	}
	if len(imports) != len(entries) {
		t.Fatalf("expected one import per package, got %v", imports)
	}
	var probe strings.Builder
	probe.WriteString("package probe\n")
	for i, path := range imports {
		if !strings.Contains(entries[i].Package, "/internal/") && entries[i].Package != path {
			t.Errorf("expected direct import of %q, got %q", entries[i].Package, path)
		}
		fmt.Fprintf(&probe, "import target%d %q\n", i, path)
	}
	for i := range imports {
		fmt.Fprintf(&probe, "var _ = target%d.Read\n", i)
	}
	write(t, dir, "main.go", probe.String())
	if err := build.compile(); err != nil {
		t.Fatal(err)
	}
}

func TestGroupRejectsRuntimeModuleCollision(t *testing.T) {
	root := t.TempDir()
	t.Setenv("GOWORK", "off")
	write(t, root, "go.mod", "module "+testRuntimeModule+"\ngo 1.26.0\n")
	entry := analyzeEntry(t, write(t, root, "app.go", "package app\nfunc Read() int32 { return 7 }\n"))
	err := testBuild(t).prepare([]Entry{entry}, testRuntime(t))
	if err == nil || !strings.Contains(err.Error(), testRuntimeModule) {
		t.Fatalf("expected conflicting runtime module, got %v", err)
	}
}

func TestEntryRejectsChangedSchema(t *testing.T) {
	entry := Entry{Package: "app.test/lib", Schema: "original"}
	result := Module{Package: entry.Package, Schema: "changed"}
	if err := entry.check(result); err == nil || !strings.Contains(err.Error(), "contract changed") {
		t.Fatalf("expected schema mismatch with unchanged signatures, got %v", err)
	}
}

func TestGroupChecksScalarIdentity(t *testing.T) {
	root := t.TempDir()
	t.Setenv("GOWORK", "off")
	write(t, root, "go.mod", "module changed.test/lib\ngo 1.26.0\n")
	const src = `package lib
type UserID int64
type ProductID int64
type ID = UserID
func Read() []ID { return nil }
`
	entry := analyzeEntry(t, write(t, root, "lib.go", src))
	payload, err := json.Marshal(entry)
	if err != nil {
		t.Fatal(err)
	}
	var decoded Entry
	if err := json.Unmarshal(payload, &decoded); err != nil {
		t.Fatal(err)
	}
	if err := testBuild(t).prepare([]Entry{decoded}, testRuntime(t)); err != nil {
		t.Fatalf("round-trip changed a matching entry: %v", err)
	}
	write(t, root, "lib.go", strings.Replace(src, "= UserID", "= ProductID", 1))
	if err := testBuild(t).prepare([]Entry{decoded}, testRuntime(t)); err == nil || !strings.Contains(err.Error(), "contract changed") {
		t.Fatalf("expected stale scalar identity error, got %v", err)
	}
}

func TestGroupRejectsChangedSignature(t *testing.T) {
	root := t.TempDir()
	t.Setenv("GOWORK", "off")
	write(t, root, "go.mod", "module changed.test/lib\ngo 1.26.0\n")
	entry := analyzeEntry(t, write(t, root, "lib.go", "package lib\nfunc Read() int32 {return 1}"))
	write(t, root, "lib.go", "package lib\nfunc Read() int8 {return 1}")
	if err := testBuild(t).prepare([]Entry{entry}, testRuntime(t)); err == nil || !strings.Contains(err.Error(), "contract changed") {
		t.Fatalf("expected stale entry error, got %v", err)
	}
}

func TestGroupRejectsChangedSiblingConstant(t *testing.T) {
	root := t.TempDir()
	t.Setenv("GOWORK", "off")
	t.Setenv("GOPROXY", "off")
	for _, version := range []string{"v1.0.0", "v1.1.0"} {
		write(t, root, version+"/go.mod", "module dep.test/lib\ngo 1.26.0\n")
		write(t, root, version+"/lib.go", "package lib\nconst Version = \""+version+"\"\n")
	}
	module := func(name, version string) Entry {
		write(t, root, name+"/go.mod", "module app.test/"+name+"\ngo 1.26.0\n"+
			"require dep.test/lib "+version+"\nreplace dep.test/lib "+version+" => ../"+version+"\n")
		write(t, root, name+"/version.go", "package app\nimport \"dep.test/lib\"\nconst Version = lib.Version\n")
		return analyzeEntry(t, write(t, root, name+"/api.go", "package app\nfunc Read() string { return Version }\n"))
	}
	first := module("first", "v1.0.0")
	second := module("second", "v1.1.0")
	// The combined workspace selects v1.1.0 for both packages. Read's
	// signature and the app sources stay unchanged.
	if err := testBuild(t).prepare([]Entry{first, second}, testRuntime(t)); err == nil || !strings.Contains(err.Error(), "constant exports changed for app.test/first") {
		t.Fatalf("expected stale sibling constant error, got %v", err)
	}

	// Neither consumer requires the upgrade. Only the worker does.
	tools := testRuntime(t)
	write(t, tools, "go.mod", "module "+testRuntimeModule+"\ngo 1.26.0\nrequire dep.test/lib v1.1.0\nreplace dep.test/lib v1.1.0 => "+modfile.AutoQuote(filepath.Join(root, "v1.1.0"))+"\n")
	write(t, root, "other/go.mod", "module app.test/other\ngo 1.26.0\n")
	other := analyzeEntry(t, write(t, root, "other/api.go", "package other\nfunc Answer() int32 { return 42 }\n"))
	for _, entries := range [][]Entry{{first}, {first, other}} {
		if err := testBuild(t).prepare(entries, tools); err == nil || !strings.Contains(err.Error(), "constant exports changed for app.test/first") {
			t.Fatalf("expected worker dependency drift with %d packages, got %v", len(entries), err)
		}
	}
}
