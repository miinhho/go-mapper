package workergen

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"golang.org/x/mod/modfile"

	"github.com/miinhho/go-mapper/internal/analyzer"
	"github.com/miinhho/go-mapper/internal/runtime/contract"
)

type Entry struct {
	File           string               `json:"file"`
	Package        string               `json:"package"`
	Schema         string               `json:"schema"`
	Signatures     []contract.Signature `json:"signatures"`
	ConstantDigest string               `json:"constantDigest,omitempty"`
}

// Compile uses one module graph for contract validation and compilation.
// Only the executable outlives this workspace. The caller owns its directory.
func Compile(entries []Entry, runtimeDir, output string, trimpath bool) (err error) {
	build, err := newBuildWorkspace(os.TempDir())
	if err != nil {
		return err
	}
	defer func() {
		if cleanup := build.close(); cleanup != nil {
			err = errors.Join(err, cleanup)
		}
	}()

	if err := build.prepare(entries, runtimeDir); err != nil {
		return err
	}

	var args []string
	if trimpath {
		args = append(args, "-trimpath")
	}
	return build.compile(append(args, "-o", output)...)
}

func (b buildWorkspace) prepare(entries []Entry, runtimeDir string) error {
	dir := b.dir
	if len(entries) == 0 {
		return errors.New("missing Go worker packages")
	}
	files := make([]string, len(entries))
	dirs := make([]string, len(entries))
	seen := make(map[string]bool)
	for i, entry := range entries {
		if !filepath.IsAbs(entry.File) || entry.Package == "" {
			return fmt.Errorf("invalid Go worker entry %q", entry.File)
		}
		if seen[entry.Package] {
			return fmt.Errorf("duplicate package %s; isolate %s if it belongs to a different module", entry.Package, entry.File)
		}
		seen[entry.Package] = true
		files[i] = entry.File
		dirs[i] = filepath.Dir(entry.File)
	}

	work, runtimeModule, err := workspace(dirs, runtimeDir, dir)
	if err != nil {
		return err
	}
	if err := addModule(work, dir, runtimeModule+"/gomapperworker"); err != nil {
		return err
	}
	targets := make([]target, len(entries))
	for i, entry := range entries {
		path, err := targetImport(work, dir, i, entry)
		if err != nil {
			return err
		}
		targets[i].Import = path
	}

	path := b.workFile()
	if err := os.WriteFile(path, modfile.Format(work.Syntax), 0600); err != nil {
		return err
	}
	sources, err := analyzer.LoadWorkspace(path, files)
	if err != nil {
		return fmt.Errorf("cannot combine %s; isolate packages with conflicting Go dependencies: %w", strings.Join(dirs, ", "), err)
	}
	for i, source := range sources {
		result, structs, err := analyze(source.Package, source.File)
		if err != nil {
			return err
		}
		if err := entries[i].check(result); err != nil {
			return err
		}
		targets[i].Package = result.Package
		targets[i].Functions = result.Signatures
		targets[i].Structs = structs
		targets[i].Schema = result.Schema
	}
	worker, err := render(runtimeModule, targets)
	if err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "main.go"), []byte(worker), 0600)
}

// Each internal boundary needs an importer inside its parent. Re-export the
// original functions as values so the adapter never names private Go types.
func targetImport(work *modfile.WorkFile, dir string, index int, entry Entry) (string, error) {
	path := entry.Package
	if len(entry.Signatures) == 0 {
		return path, nil
	}
	for depth := 0; ; depth++ {
		i := strings.LastIndex(path+"/", "/internal/")
		if i < 0 {
			return path, nil
		}
		adapter := filepath.Join(dir, fmt.Sprintf("adapter%d_%d", index, depth))
		// A positional name can shadow a real sibling package. Derive a stable
		// namespace from the target so rebuilding keeps the same import paths.
		module := fmt.Sprintf("%s/gomapperadapter-%x", path[:i], sha256.Sum256([]byte(entry.Package)))
		if err := addModule(work, adapter, module); err != nil {
			return "", err
		}
		var src strings.Builder
		fmt.Fprintf(&src, "package adapter\n\nimport target %q\n\n", path)
		for _, fn := range entry.Signatures {
			fmt.Fprintf(&src, "var %s = target.%s\n", fn.Name, fn.Name)
		}
		if err := os.WriteFile(filepath.Join(adapter, "adapter.go"), []byte(src.String()), 0600); err != nil {
			return "", err
		}
		path = module
	}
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
