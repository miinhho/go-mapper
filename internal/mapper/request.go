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
	File    string
	Content *string
	Runtime bool
}

func Run(input io.Reader, output io.Writer) error {
	var req request
	if err := json.NewDecoder(input).Decode(&req); err != nil {
		return err
	}

	result, err := respond(req)
	if err != nil {
		return err
	}
	return json.NewEncoder(output).Encode(result)
}

func respond(req request) (any, error) {
	if !req.Runtime {
		return declarations(new(analyzer.Loader), req.File, req.Content)
	}
	for range 3 {
		deps, err := analyzer.LoadDependencies(req.File, req.Content)
		if err != nil {
			return nil, err
		}
		before, err := analyzer.Snapshot(req.File, deps)
		if err != nil {
			return nil, err
		}

		pkg, file, err := new(analyzer.Loader).Load(req.File, req.Content, "")
		if err != nil {
			return nil, err
		}
		module, err := workergen.Build(pkg, file, deps)
		if err != nil {
			return nil, err
		}

		// Discover the graph again in case imports changed during the initial scan.
		current, err := analyzer.LoadDependencies(req.File, req.Content)
		if err != nil {
			return nil, err
		}
		after, err := analyzer.Snapshot(req.File, current)
		if err != nil {
			return nil, err
		}
		if before.Stamp == after.Stamp {
			return struct {
				workergen.Module
				analyzer.Revision
			}{module, after}, nil
		}
	}
	return nil, fmt.Errorf("sources kept changing during analysis of %s", req.File)
}

func declarations(session *analyzer.Loader, path string, content *string) (any, error) {
	var revision string
	if content == nil {
		stamp, err := analyzer.EditorRevision(path)
		if err != nil {
			return nil, err
		}
		revision = stamp
	}
	pkg, file, err := session.Load(path, content, revision)
	if err != nil {
		return nil, err
	}
	return typescript.Render(pkg.Analyze(file)), nil
}

func Watch(input io.Reader, output io.Writer) error {
	return analyzer.ServeWatch(input, output)
}
