package workergen

import (
	"encoding/json"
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

func workerTools(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	write(t, dir, "go.mod", "module mapper.test/tools\ngo 1.26.0\n")
	write(t, dir, "go.sum", "")
	return dir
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
		group, err := BuildGroup(entries, workerTools(t))
		if err != nil {
			t.Fatal(err)
		}
		if group.Prefix != "a.test/parser" {
			t.Fatal(group.Prefix)
		}
		if _, err = parser.ParseFile(token.NewFileSet(), "worker.go", group.Worker, 0); err != nil {
			t.Fatal(err)
		}
		work, err := modfile.ParseWork("go.work", []byte(group.Workspace), nil)
		if err != nil {
			t.Fatal(err)
		}
		if len(work.Use) != 3 || work.Use[2].Path != "." {
			t.Fatal(group.Workspace)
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
		if _, err := BuildGroup(entries, workerTools(t)); err == nil || !strings.Contains(err.Error(), "shared go.work") || !strings.Contains(err.Error(), "isolate") {
			t.Fatalf("expected conflicting workspaces with isolation hint, got %v", err)
		}
	})
	t.Run("incompatible replacements", func(t *testing.T) {
		for _, module := range []string{"a", "z"} {
			write(t, root, module+"/go.mod", "module "+module+".test/parser\ngo 1.26.0\nreplace dep.test/lib => ./local\n")
		}
		if _, err := BuildGroup(entries, workerTools(t)); err == nil || !strings.Contains(err.Error(), "isolate") || !strings.Contains(err.Error(), "dep.test/lib") {
			t.Fatalf("expected replacement conflict with isolation hint, got %v", err)
		}
	})
}

func TestInternalPaths(t *testing.T) {
	root := t.TempDir()
	outer := Entry{Package: "a.test/internal/csv", File: filepath.Join(root, "one.go")}
	inner := Entry{Package: "a.test/internal/json/internal", File: filepath.Join(root, "two.go")}
	sibling := Entry{Package: "a.test/internal/yaml", File: filepath.Join(root, "three.go")}

	for _, tc := range []struct {
		first, second Entry
		want          string
	}{
		{outer, inner, "a.test/internal/json"},
		{inner, outer, "a.test/internal/json"},
		{outer, sibling, "a.test"},
	} {
		prefix, err := workerPrefix([]Entry{tc.first, tc.second})
		if err != nil || prefix != tc.want {
			t.Errorf("workerPrefix(%s, %s) = %q, %v; want %q", tc.first.Package, tc.second.Package, prefix, err, tc.want)
		}
	}

	other := Entry{Package: "b.test/internal/json", File: filepath.Join(root, "two.go")}
	if _, err := workerPrefix([]Entry{outer, other}); err == nil || !strings.Contains(err.Error(), "isolate") || !strings.Contains(err.Error(), "two.go") {
		t.Fatalf("expected actionable isolation error, got %v", err)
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
	if _, err := BuildGroup([]Entry{decoded}, workerTools(t)); err != nil {
		t.Fatalf("round-trip changed a matching entry: %v", err)
	}
	write(t, root, "lib.go", strings.Replace(src, "= UserID", "= ProductID", 1))
	if _, err := BuildGroup([]Entry{decoded}, workerTools(t)); err == nil || !strings.Contains(err.Error(), "contract changed") {
		t.Fatalf("expected stale scalar identity error, got %v", err)
	}
}

func TestGroupRejectsChangedSignature(t *testing.T) {
	root := t.TempDir()
	t.Setenv("GOWORK", "off")
	write(t, root, "go.mod", "module changed.test/lib\ngo 1.26.0\n")
	entry := analyzeEntry(t, write(t, root, "lib.go", "package lib\nfunc Read() int32 {return 1}"))
	write(t, root, "lib.go", "package lib\nfunc Read() int8 {return 1}")
	if _, err := BuildGroup([]Entry{entry}, workerTools(t)); err == nil || !strings.Contains(err.Error(), "contract changed") {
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
	if _, err := BuildGroup([]Entry{first, second}, workerTools(t)); err == nil || !strings.Contains(err.Error(), "constant exports changed for app.test/first") {
		t.Fatalf("expected stale sibling constant error, got %v", err)
	}

	// Neither consumer requires the upgrade. Only the worker does.
	tools := workerTools(t)
	write(t, tools, "go.mod", "module mapper.test/tools\ngo 1.26.0\nrequire dep.test/lib v1.1.0\nreplace dep.test/lib v1.1.0 => "+modfile.AutoQuote(filepath.Join(root, "v1.1.0"))+"\n")
	write(t, root, "other/go.mod", "module app.test/other\ngo 1.26.0\n")
	other := analyzeEntry(t, write(t, root, "other/api.go", "package other\nfunc Answer() int32 { return 42 }\n"))
	for _, entries := range [][]Entry{{first}, {first, other}} {
		if _, err := BuildGroup(entries, tools); err == nil || !strings.Contains(err.Error(), "constant exports changed for app.test/first") {
			t.Fatalf("expected worker dependency drift with %d packages, got %v", len(entries), err)
		}
	}
}
