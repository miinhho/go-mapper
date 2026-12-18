package mapper

import (
	"encoding/json"
	"fmt"
	"io"

	"github.com/miinhho/go-mapper/internal/analyzer"
	"github.com/miinhho/go-mapper/internal/typescript"
	"github.com/miinhho/go-mapper/internal/workergen"
)

type request struct {
	File       string
	Content    *string
	Runtime    bool
	Watch      bool
	WatchPaths bool
}

type runtimeAnalysis struct {
	workergen.Module
	Stamp      string   `json:"stamp"`
	WatchFiles []string `json:"watchFiles,omitempty"`
	WatchDirs  []string `json:"watchDirs,omitempty"`
}

// A failed import has no executable module, but the development host still
// needs to know when the sources that produced the diagnostic change.
type failedAnalysis struct {
	Diagnostic   string                 `json:"diagnostic"`
	Dependencies *analyzer.Dependencies `json:"dependencies,omitempty"`
	Stamp        string                 `json:"stamp"`
}

func (req request) failure(err error, deps analyzer.Dependencies, stamp string) (any, error) {
	if !req.Watch {
		return nil, err
	}
	if stamp == "" {
		// Dependency discovery itself can fail. The package directory can
		// still be watched without a complete import graph.
		local, scanErr := analyzer.Snapshot(req.File, analyzer.Dependencies{})
		if scanErr != nil {
			return nil, err
		}
		return failedAnalysis{Diagnostic: err.Error(), Stamp: local.Stamp}, nil
	}
	return failedAnalysis{Diagnostic: err.Error(), Dependencies: &deps, Stamp: stamp}, nil
}

func Run(input io.Reader, output io.Writer) error {
	var req request
	if err := json.NewDecoder(input).Decode(&req); err != nil {
		return fmt.Errorf("decode analysis request: %w", err)
	}
	if req.File == "" {
		return fmt.Errorf("analysis requires file")
	}
	if req.Watch && !req.Runtime {
		return fmt.Errorf("watch requires runtime analysis")
	}

	result, err := respond(req)
	if err != nil {
		return err
	}
	return json.NewEncoder(output).Encode(result)
}

func respond(req request) (any, error) {
	if !req.Runtime {
		if req.WatchPaths {
			return nil, fmt.Errorf("watchPaths requires runtime analysis")
		}
		return declarations(new(analyzer.Loader), req.File, req.Content)
	}
	for range 3 {
		deps, err := analyzer.LoadDependencies(req.File, req.Content)
		if err != nil {
			return req.failure(err, deps, "")
		}
		before, err := analyzer.Snapshot(req.File, deps)
		if err != nil {
			return req.failure(err, deps, "")
		}

		pkg, file, err := new(analyzer.Loader).Load(req.File, req.Content, "")
		if err != nil {
			return req.failure(err, deps, before.Stamp)
		}
		module, err := workergen.Build(pkg, file, deps)
		if err != nil {
			return req.failure(err, deps, before.Stamp)
		}

		// Discover the graph again in case imports changed during the initial scan.
		current, err := analyzer.LoadDependencies(req.File, req.Content)
		if err != nil {
			return req.failure(err, deps, before.Stamp)
		}
		after, err := analyzer.Snapshot(req.File, current)
		if err != nil {
			return req.failure(err, deps, before.Stamp)
		}
		if before.Stamp == after.Stamp {
			result := runtimeAnalysis{Module: module, Stamp: after.Stamp}
			if req.WatchPaths {
				result.WatchFiles, result.WatchDirs = after.WatchFiles, after.WatchDirs
			}
			return result, nil
		}
	}
	return nil, fmt.Errorf("sources kept changing during analysis of %s", req.File)
}

func declarations(session *analyzer.Loader, path string, content *string) (typescript.Module, error) {
	if path == "" {
		return typescript.Module{}, fmt.Errorf("editor requires file")
	}
	var revision string
	if content == nil {
		stamp, err := analyzer.EditorRevision(path)
		if err != nil {
			return typescript.Module{}, err
		}
		revision = stamp
	}
	pkg, file, err := session.Load(path, content, revision)
	if err != nil {
		return typescript.Module{}, err
	}
	return typescript.Render(pkg.Analyze(file)), nil
}

func Watch(input io.Reader, output io.Writer) error {
	return analyzer.ServeWatch(input, output)
}
