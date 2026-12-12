package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"

	"golang.org/x/tools/go/packages"
)

// Keep only the most recently loaded package. Its syntax and type information
// can be shared by all file transforms for the same on-disk revision.
type packageLoader struct {
	dir, revision string
	pkg           *packageAnalysis
}

func (s *packageLoader) load(config *packages.Config, revision string) (*packageAnalysis, error) {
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
	analysis := newPackageAnalysis(pkg)
	if revision != "" && config.Overlay == nil && reusable(pkg) {
		*s = packageLoader{config.Dir, revision, analysis}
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

func serveEditor(input io.Reader, output io.Writer) error {
	decoder, encoder := json.NewDecoder(input), json.NewEncoder(output)
	var session packageLoader
	for {
		var req struct {
			File     string
			Content  *string
			Revision string
		}
		if err := decoder.Decode(&req); err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}
		result, err := session.analyze(request{File: req.File, Content: req.Content}, req.Revision)
		if err != nil {
			result = map[string]string{"error": err.Error()}
		}
		if err := encoder.Encode(result); err != nil {
			return err
		}
	}
}
