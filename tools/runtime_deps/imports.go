package main

import (
	"bytes"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// Read import literals without evaluating build constraints or loading packages.
// The private packages may not exist yet.
func goFiles(dir string, visit func(string) error) error {
	return filepath.WalkDir(dir, func(file string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if file == filepath.Join(dir, "third_party") {
			return filepath.SkipDir
		}
		if entry.Type().IsRegular() && filepath.Ext(file) == ".go" {
			return visit(file)
		}
		return nil
	})
}

func rewriteImports(file string, resolve func(string) string) ([]byte, error) {
	src, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	files := token.NewFileSet()
	parsed, err := parser.ParseFile(files, file, src, parser.ImportsOnly)
	if err != nil {
		return nil, err
	}

	// Keep everything outside import literals byte-for-byte, including descriptors.
	var out bytes.Buffer
	offset := 0
	for _, spec := range parsed.Imports {
		path, err := strconv.Unquote(spec.Path.Value)
		if err != nil {
			return nil, err
		}
		replacement := resolve(path)
		if replacement == path {
			continue
		}
		start := files.PositionFor(spec.Path.Pos(), false).Offset
		out.Write(src[offset:start])
		out.WriteString(strconv.Quote(replacement))
		offset = start + len(spec.Path.Value)
	}
	if offset == 0 {
		return nil, nil
	}
	out.Write(src[offset:])
	return out.Bytes(), nil
}

func runtimeImports(dir, module string) (map[string]bool, map[string][]byte, error) {
	imports := make(map[string]bool)
	edits := make(map[string][]byte)
	prefix := module + "/third_party/"
	err := goFiles(dir, func(file string) error {
		data, err := rewriteImports(file, func(path string) string {
			upstream := strings.TrimPrefix(path, prefix)
			first, _, _ := strings.Cut(upstream, "/")
			if !strings.Contains(first, ".") || upstream == module || strings.HasPrefix(upstream, module+"/") {
				return path
			}
			imports[upstream] = true
			return prefix + upstream
		})
		if data != nil {
			edits[file] = data
		}
		return err
	})
	return imports, edits, err
}

func readPackages(path string) (map[string]bool, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}

	packages := make(map[string]bool)
	for line := range strings.Lines(string(data)) {
		line = strings.TrimSpace(line)
		if line != "" && !strings.HasPrefix(line, "#") {
			packages[line] = true
		}
	}
	return packages, nil
}

func privatize(dir, prefix string) error {
	packages, err := readPackages(filepath.Join(dir, "modules.txt"))
	if err != nil {
		return err
	}

	return goFiles(dir, func(file string) error {
		pkg, err := filepath.Rel(dir, filepath.Dir(file))
		if err != nil {
			return err
		}
		if !packages[filepath.ToSlash(pkg)] {
			return nil
		}
		data, err := rewriteImports(file, func(path string) string {
			if packages[path] {
				return prefix + path
			}
			return path
		})
		if err != nil || data == nil {
			return err
		}
		return os.WriteFile(file, data, 0644)
	})
}
