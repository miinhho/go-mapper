package analyzer

import (
	"fmt"
	"maps"
	"path/filepath"
	"slices"

	"golang.org/x/tools/go/packages"
)

type Dependencies struct {
	Directories      []string            `json:"directories"`
	Files            []string            `json:"files"`
	EmbedDirectories []string            `json:"embedDirectories"`
	EmbedPatterns    map[string][]string `json:"embedPatterns,omitempty"`
}

func LoadDependencies(path string, content *string) (Dependencies, error) {
	config := sourceConfig(path, content)
	// Load the import graph as metadata. Type checking is only needed for the imported package.
	config.Mode = packages.LoadFiles | packages.NeedImports | packages.NeedDeps |
		packages.NeedModule | packages.NeedEmbedFiles | packages.NeedEmbedPatterns
	roots, err := loadSource(config)
	if err != nil {
		return Dependencies{}, fmt.Errorf("load Go build dependencies: %w", err)
	}

	directories := make(map[string]struct{})
	files := make(map[string]struct{})
	embedPatterns := make(map[string][]string)
	embedDirectories := make(map[string]struct{})
	var embedErr error
	isRoot := make(map[*packages.Package]bool)
	for _, root := range roots {
		isRoot[root] = true
	}
	packages.Visit(roots, func(pkg *packages.Package) bool {
		module := pkg.Module
		if module != nil && module.Replace != nil {
			module = module.Replace
		}
		if embedErr != nil {
			return false
		}
		if !isRoot[pkg] && (module == nil || module.Version != "") {
			return true
		}
		for _, file := range pkg.GoFiles {
			directories[filepath.Dir(file)] = struct{}{}
			files[file] = struct{}{}
		}
		for _, file := range pkg.OtherFiles {
			files[file] = struct{}{}
		}
		for _, file := range pkg.EmbedFiles {
			files[file] = struct{}{}
		}
		if len(pkg.EmbedPatterns) > 0 {
			embedPatterns[pkg.Dir] = pkg.EmbedPatterns
		}
		if err := collectEmbedInputs(pkg.Dir, pkg.EmbedPatterns, embedDirectories, nil); err != nil {
			embedErr = fmt.Errorf("watch embedded inputs in %s: %w", pkg.PkgPath, err)
			return false
		}
		if module != nil && module.GoMod != "" {
			files[module.GoMod] = struct{}{}
			files[filepath.Join(filepath.Dir(module.GoMod), "go.sum")] = struct{}{}
		}
		return true
	}, nil)

	if embedErr != nil {
		return Dependencies{}, embedErr
	}
	return Dependencies{
		Directories:      sortedPaths(directories),
		Files:            sortedPaths(files),
		EmbedDirectories: sortedPaths(embedDirectories),
		EmbedPatterns:    embedPatterns,
	}, nil
}

func sortedPaths(paths map[string]struct{}) []string {
	result := slices.AppendSeq(make([]string, 0, len(paths)), maps.Keys(paths))
	slices.Sort(result)
	return result
}
