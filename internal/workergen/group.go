package workergen

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/mod/modfile"

	"github.com/miinhho/go-mapper/internal/analyzer"
	"github.com/miinhho/go-mapper/internal/contract"
)

type Entry struct {
	File           string               `json:"file"`
	Package        string               `json:"package"`
	Schema         string               `json:"schema"`
	Signatures     []contract.Signature `json:"signatures"`
	ConstantDigest string               `json:"constantDigest,omitempty"`
}

type Group struct {
	Prefix    string `json:"prefix"`
	Worker    string `json:"worker"`
	Workspace string `json:"workspace"`
}

// The generated importer must be inside every enclosing internal parent.
// Public packages from unrelated modules impose no such constraint.
func workerPrefix(entries []Entry) (string, error) {
	if len(entries) == 0 {
		return "", errors.New("missing Go worker packages")
	}
	var prefix string
	seen := make(map[string]bool)
	for _, entry := range entries {
		if !filepath.IsAbs(entry.File) || entry.Package == "" {
			return "", fmt.Errorf("invalid Go worker entry %q", entry.File)
		}
		if seen[entry.Package] {
			return "", fmt.Errorf("duplicate package %s; isolate %s if it belongs to a different module", entry.Package, entry.File)
		}
		seen[entry.Package] = true
		i := strings.LastIndex(entry.Package+"/", "/internal/")
		if i < 0 {
			continue
		}
		parent := entry.Package[:i]
		if prefix == "" || strings.HasPrefix(parent, prefix+"/") {
			prefix = parent
			continue
		}
		if prefix != parent && !strings.HasPrefix(prefix, parent+"/") {
			return "", fmt.Errorf("incompatible Go internal parents %s and %s; isolate %s", prefix, parent, entry.File)
		}
	}
	if prefix == "" {
		prefix = entries[0].Package
	}
	return prefix, nil
}

func BuildGroup(entries []Entry, tools string) (Group, error) {
	prefix, err := workerPrefix(entries)
	if err != nil {
		return Group{}, err
	}
	files := make([]string, len(entries))
	dirs := make([]string, len(entries))
	for i, entry := range entries {
		files[i] = entry.File
		dirs[i] = filepath.Dir(entry.File)
	}
	work, err := workspace(dirs)
	if err != nil {
		return Group{}, err
	}
	workspaceText := includeWorker(work)
	sources, err := loadGroup(workspaceText, files, tools, prefix)
	if err != nil {
		return Group{}, fmt.Errorf("cannot combine %s; isolate packages with conflicting Go dependencies: %w", strings.Join(dirs, ", "), err)
	}

	targets := make([]target, len(entries))
	for i, entry := range entries {
		result, structs, err := analyze(sources[i].Package, sources[i].File)
		if err != nil {
			return Group{}, err
		}
		if err := entry.check(result); err != nil {
			return Group{}, err
		}
		targets[i] = target{result.Package, result.Signatures, structs, result.Schema}
	}
	worker, err := render(prefix, targets)
	if err != nil {
		return Group{}, err
	}
	return Group{prefix, worker, workspaceText}, nil
}

// Check the public contract in dispatch order. Identical protobuf schemas
// can hide differences such as int8 vs int32, or renamed Go functions.
func (e Entry) check(result Module) error {
	if e.ConstantDigest != result.ConstantDigest {
		return fmt.Errorf("constant exports changed for %s in the worker workspace; align Go dependency versions and rebuild %s", e.Package, e.File)
	}
	expected, err := json.Marshal(e.Signatures)
	if err != nil {
		return err
	}
	actual, err := json.Marshal(result.Signatures)
	if err != nil {
		return err
	}
	if e.Package != result.Package || e.Schema != result.Schema || !bytes.Equal(actual, expected) {
		return fmt.Errorf("worker contract changed for %s in worker workspace; rebuild or isolate %s", e.Package, e.File)
	}
	return nil
}

func loadGroup(work string, files []string, tools, prefix string) ([]analyzer.Source, error) {
	dir, err := os.MkdirTemp("", "go-mapper-group-")
	if err != nil {
		return nil, err
	}
	defer func() { _ = os.RemoveAll(dir) }()
	// The worker is itself a main module. Its requirements can change
	// version selection even for a single imported package.
	for _, name := range []string{"go.mod", "go.sum"} {
		data, err := os.ReadFile(filepath.Join(tools, name))
		if err != nil {
			return nil, err
		}
		if name == "go.mod" {
			mod, err := modfile.Parse(name, data, nil)
			if err != nil {
				return nil, err
			}
			if err := mod.AddModuleStmt(prefix + "/gomapperworker"); err != nil {
				return nil, err
			}
			data = modfile.Format(mod.Syntax)
		}
		if err := os.WriteFile(filepath.Join(dir, name), data, 0600); err != nil {
			return nil, err
		}
	}
	path := filepath.Join(dir, "go.work")
	if err := os.WriteFile(path, []byte(work), 0600); err != nil {
		return nil, err
	}
	return analyzer.LoadWorkspace(path, files)
}
