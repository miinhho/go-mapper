package analyzer

import (
	"fmt"
	"go/ast"
	"go/types"
	"os"
	"path/filepath"
	"slices"

	"golang.org/x/tools/go/packages"
)

// Package-scope objects are enough for exported signatures. Avoid retaining
// expression types, uses and selections for every function body.
const analysisMode = packages.LoadSyntax&^packages.NeedTypesInfo | packages.NeedModule

type Package struct {
	*packages.Package
	files map[string]*ast.File
	cache map[types.Type]mappedType
}

func New(pkg *packages.Package) *Package {
	files := make(map[string]*ast.File, len(pkg.Syntax))
	for _, file := range pkg.Syntax {
		files[pkg.Fset.PositionFor(file.Pos(), false).Filename] = file
	}
	return &Package{pkg, files, make(map[types.Type]mappedType)}
}

// Keep only the most recently loaded package. Its syntax and type information
// can be shared by all file transforms for the same on-disk revision.
type Loader struct {
	dir, revision string
	pkg           *Package
}

func (s *Loader) load(config *packages.Config, revision string) (*Package, error) {
	if s.pkg != nil && s.dir == config.Dir && s.revision == revision && config.Overlay == nil {
		return s.pkg, nil
	}
	loaded, err := packages.Load(config, ".")
	if err != nil {
		return nil, err
	}
	if len(loaded) != 1 {
		return nil, fmt.Errorf("expected one Go package in %s", config.Dir)
	}
	pkg := loaded[0]
	if len(pkg.Errors) > 0 {
		return nil, pkg.Errors[0]
	}
	analysis := New(pkg)
	if revision != "" && config.Overlay == nil && reusable(pkg) {
		*s = Loader{config.Dir, revision, analysis}
	}
	return analysis, nil
}

// A source stamp cannot validate other modules, replacements, or embedded assets.
func reusable(pkg *packages.Package) bool {
	// A valid go:embed directive requires a direct import, including blank imports.
	if pkg.Imports["embed"] != nil {
		return false
	}
	if pkg.Module == nil || len(pkg.OtherFiles) != 0 || !slices.Equal(pkg.GoFiles, pkg.CompiledGoFiles) {
		return false
	}
	for _, dep := range pkg.Imports {
		if dep.Module != nil || dep.Dir == "" {
			return false
		}
	}
	return true
}

func sourceConfig(path string, content *string) *packages.Config {
	config := &packages.Config{Dir: filepath.Dir(path), Mode: analysisMode}
	if content != nil {
		config.Overlay = map[string][]byte{path: []byte(*content)}
	}
	return config
}

// Load selects the imported file within its package's active Go build.
func (s *Loader) Load(path string, content *string, revision string) (*Package, *ast.File, error) {
	pkg, err := s.load(sourceConfig(path, content), revision)
	if err != nil {
		return nil, nil, err
	}
	file, err := pkg.entry(path)
	return pkg, file, err
}

func (pkg *Package) entry(path string) (*ast.File, error) {
	if pkg.Name == "main" {
		return nil, fmt.Errorf("cannot import a Go main package: %s", path)
	}
	file := pkg.files[path]
	if file == nil {
		return nil, fmt.Errorf("file is excluded from the active Go build: %s", path)
	}
	return file, nil
}

type Source struct {
	Package *Package
	File    *ast.File
}

// LoadWorkspace resolves all input packages in a single go/packages invocation.
// A combined module graph may select a different dependency version, so using
// the original per-file syntax trees here would not describe the final build.
func LoadWorkspace(workfile string, files []string) ([]Source, error) {
	paths := make([]string, len(files))
	for i, file := range files {
		paths[i] = filepath.Dir(file)
	}
	loaded, err := packages.Load(&packages.Config{
		Dir:  filepath.Dir(workfile),
		Mode: analysisMode,
		Env:  append(os.Environ(), "GOWORK="+workfile),
	}, paths...)
	if err != nil {
		return nil, err
	}
	byDir := make(map[string]*Package, len(loaded))
	for _, p := range loaded {
		if len(p.Errors) > 0 {
			return nil, p.Errors[0]
		}
		byDir[p.Dir] = New(p)
	}
	result := make([]Source, len(files))
	for i, path := range files {
		pkg := byDir[paths[i]]
		if pkg == nil {
			return nil, fmt.Errorf("missing Go package for %s in worker workspace", path)
		}
		file, err := pkg.entry(path)
		if err != nil {
			return nil, err
		}
		result[i] = Source{pkg, file}
	}
	return result, nil
}
