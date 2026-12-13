package main

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"go/ast"
	"os"
	"slices"
	"strings"
	"text/template"
	"time"

	"github.com/miinhho/go-mapper/internal/analyzer"
	"github.com/miinhho/go-mapper/internal/contract"
	"github.com/miinhho/go-mapper/internal/protobuf"
	"github.com/miinhho/go-mapper/internal/typescript"
)

//go:embed worker.go.tmpl
var workerSource string

var workerTemplate = template.Must(template.New("worker").Parse(workerSource))

type request struct {
	File             string
	Content          *string
	Runtime          bool
	DependenciesOnly bool
}

type runtimeModule struct {
	Rules        contract.Rules         `json:"rules"`
	Names        []string               `json:"names"`
	Unsupported  []analyzer.Unsupported `json:"unsupported,omitempty"`
	Signatures   []contract.Signature   `json:"signatures"`
	Package      string                 `json:"package"`
	Workspace    string                 `json:"workspace"`
	Worker       string                 `json:"worker"`
	Schema       string                 `json:"schema"`
	SchemaNs     int64                  `json:"schemaNs"`
	Dependencies analyzer.Dependencies  `json:"dependencies"`
}

func main() {
	if len(os.Args) == 2 && os.Args[1] == "--editor" {
		if err := serveEditor(os.Stdin, os.Stdout); err != nil {
			fail(err)
		}
		return
	}
	var req request
	if err := json.NewDecoder(os.Stdin).Decode(&req); err != nil {
		fail(err)
	}
	result, err := respond(req)
	if err != nil {
		fail(err)
	}
	if err := json.NewEncoder(os.Stdout).Encode(result); err != nil {
		fail(err)
	}
}

func fail(err error) {
	fmt.Fprintln(os.Stderr, err)
	os.Exit(1)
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
	return makeWorkerModule(pkg, file, dependencies)
}

func makeWorkerModule(pkg *analyzer.Package, file *ast.File, dependencies analyzer.Dependencies) (runtimeModule, error) {
	functions, unsupported := pkg.Functions(file)
	result := runtimeModule{Rules: contract.RuntimeRules(), Package: pkg.PkgPath, Dependencies: dependencies, Unsupported: unsupported, Names: analyzer.ExportNames(functions)}
	for _, source := range pkg.Syntax {
		if source != file {
			siblings, _ := pkg.Functions(source)
			functions = append(functions, siblings...)
		}
	}
	slices.SortFunc(functions, func(a, b analyzer.Function) int { return strings.Compare(a.Name, b.Name) })

	result.Signatures = make([]contract.Signature, 0, len(functions))
	for _, fn := range functions {
		result.Signatures = append(result.Signatures, fn.Signature)
	}
	structs := indexStructs(result.Signatures)
	start := time.Now()
	var err error
	result.Schema, err = protobuf.Schema(result.Signatures)
	if err != nil {
		return runtimeModule{}, err
	}
	result.SchemaNs = time.Since(start).Nanoseconds()
	var worker bytes.Buffer
	data := struct {
		Package   string
		Functions []contract.Signature
		Structs   []contract.Value
		Schema    string
	}{pkg.PkgPath, result.Signatures, structs, result.Schema}
	if err := workerTemplate.Execute(&worker, data); err != nil {
		return runtimeModule{}, err
	}
	result.Worker = worker.String()
	result.Workspace, err = workerWorkspace(pkg.Dir)
	if err != nil {
		return runtimeModule{}, err
	}
	return result, nil
}
