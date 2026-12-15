package mapper

import (
	"encoding/json"
	"io"

	"github.com/miinhho/go-mapper/internal/analyzer"
	"github.com/miinhho/go-mapper/internal/typescript"
	"github.com/miinhho/go-mapper/internal/workergen"
)

type request struct {
	File             string
	Content          *string
	Runtime          bool
	DependenciesOnly bool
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
	if req.DependenciesOnly {
		return analyzer.LoadDependencies(req.File, req.Content)
	}
	return analyze(new(analyzer.Loader), req, "")
}

func analyze(session *analyzer.Loader, req request, revision string) (any, error) {
	pkg, file, err := session.Load(req.File, req.Content, revision)
	if err != nil {
		return nil, err
	}
	if !req.Runtime {
		return typescript.Render(pkg.Analyze(file)), nil
	}
	dependencies, err := analyzer.LoadDependencies(req.File, req.Content)
	if err != nil {
		return nil, err
	}
	return workergen.Build(pkg, file, dependencies)
}

func WorkerGroup(input io.Reader, output io.Writer) error {
	var req struct {
		Entries []workergen.Entry
		Tools   string
	}
	if err := json.NewDecoder(input).Decode(&req); err != nil {
		return err
	}
	group, err := workergen.BuildGroup(req.Entries, req.Tools)
	if err != nil {
		return err
	}
	return json.NewEncoder(output).Encode(group)
}
