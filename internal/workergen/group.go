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

func BuildGroup(entries []Entry) (Group, error) {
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
	sources, err := loadGroup(work, files)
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
	return Group{prefix, worker, includeWorker(work)}, nil
}

// Check the public contract in dispatch order. Identical protobuf schemas
// can hide differences such as int8 vs int32, or renamed Go functions.
func (e Entry) check(result Module) error {
	if e.ConstantDigest != result.ConstantDigest {
		return fmt.Errorf("constant exports changed for %s in combined workspace; rebuild or isolate %s", e.Package, e.File)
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
		return fmt.Errorf("worker contract changed for %s in combined workspace; rebuild or isolate %s", e.Package, e.File)
	}
	return nil
}

func loadGroup(work *modfile.WorkFile, files []string) ([]analyzer.Source, error) {
	dir, err := os.MkdirTemp("", "go-mapper-group-")
	if err != nil {
		return nil, err
	}
	defer func() { _ = os.RemoveAll(dir) }()
	path := filepath.Join(dir, "go.work")
	if err := os.WriteFile(path, modfile.Format(work.Syntax), 0600); err != nil {
		return nil, err
	}
	return analyzer.LoadWorkspace(path, files)
}
