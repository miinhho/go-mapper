package main

import (
	"bytes"
	_ "embed"
	"encoding/json"
	"fmt"
	"go/ast"
	"go/types"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"text/template"
	"time"

	"golang.org/x/tools/go/packages"

	"github.com/miinhho/go-mapper/internal/contract"
	"github.com/miinhho/go-mapper/internal/protobuf"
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

type function struct {
	contract.Signature
	object *types.Func
}

type unsupportedExport struct {
	Name   string `json:"name"`
	Reason string `json:"reason"`
	object *types.Func
}

type module struct {
	Text        string              `json:"text"`
	Mappings    [][6]int            `json:"mappings"`
	Names       []string            `json:"names"`
	Unsupported []unsupportedExport `json:"unsupported,omitempty"`
}

type runtimeModule struct {
	Names        []string             `json:"names"`
	Unsupported  []unsupportedExport  `json:"unsupported,omitempty"`
	Signatures   []contract.Signature `json:"signatures"`
	Package      string               `json:"package"`
	Workspace    string               `json:"workspace"`
	Worker       string               `json:"worker"`
	Schema       string               `json:"schema"`
	SchemaNs     int64                `json:"schemaNs"`
	Dependencies sourceDependencies   `json:"dependencies"`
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
		return loadDependencies(packages.Config{Dir: filepath.Dir(req.File)})
	}
	return new(packageLoader).analyze(req, "")
}

// Package-scope objects are enough for exported signatures. Avoid retaining
// expression types, uses and selections for every function body.
const analysisMode = packages.LoadSyntax&^packages.NeedTypesInfo | packages.NeedModule

type packageAnalysis struct {
	*packages.Package
	files map[string]*ast.File
	cache map[types.Type]mappedType
}

func newPackageAnalysis(pkg *packages.Package) *packageAnalysis {
	files := make(map[string]*ast.File, len(pkg.Syntax))
	for _, file := range pkg.Syntax {
		files[pkg.Fset.PositionFor(file.Pos(), false).Filename] = file
	}
	return &packageAnalysis{pkg, files, make(map[types.Type]mappedType)}
}

func (session *packageLoader) analyze(req request, revision string) (any, error) {
	config := &packages.Config{Dir: filepath.Dir(req.File), Mode: analysisMode}
	if req.Content != nil {
		config.Overlay = map[string][]byte{req.File: []byte(*req.Content)}
	}
	pkg, err := session.load(config, revision)
	if err != nil {
		return module{}, err
	}
	if pkg.Name == "main" {
		return module{}, fmt.Errorf("cannot import a Go main package: %s", req.File)
	}
	if file := pkg.files[req.File]; file != nil {
		if !req.Runtime {
			functions, unsupported := exports(pkg, file)
			return renderModule(pkg, req.File, functions, unsupported), nil
		}
		dependencies, err := loadDependencies(*config)
		if err != nil {
			return module{}, err
		}
		return makeWorkerModule(pkg, file, dependencies)
	}
	return module{}, fmt.Errorf("file is excluded from the active Go build: %s", req.File)
}

func makeWorkerModule(pkg *packageAnalysis, file *ast.File, dependencies sourceDependencies) (runtimeModule, error) {
	functions, unsupported := exports(pkg, file)
	result := runtimeModule{Package: pkg.PkgPath, Dependencies: dependencies, Unsupported: unsupported, Names: exportNames(functions)}
	for _, source := range pkg.Syntax {
		if source != file {
			siblings, _ := exports(pkg, source)
			functions = append(functions, siblings...)
		}
	}
	slices.SortFunc(functions, func(a, b function) int { return strings.Compare(a.Name, b.Name) })
	structs := indexStructs(functions)
	result.Signatures = make([]contract.Signature, 0, len(functions))
	for _, fn := range functions {
		result.Signatures = append(result.Signatures, fn.Signature)
	}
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
		Functions []function
		Structs   []contract.Value
		Schema    string
	}{pkg.PkgPath, functions, structs, result.Schema}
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

func exportNames(functions []function) []string {
	names := make([]string, len(functions))
	for i, fn := range functions {
		names[i] = fn.Name
	}
	return names
}

func exports(pkg *packageAnalysis, file *ast.File) ([]function, []unsupportedExport) {
	var functions []function
	var unsupported []unsupportedExport
	for _, decl := range file.Decls {
		declaration, ok := decl.(*ast.FuncDecl)
		if !ok || declaration.Recv != nil || !declaration.Name.IsExported() {
			continue
		}
		object := pkg.Types.Scope().Lookup(declaration.Name.Name).(*types.Func)
		fn, err := analyzeFunction(pkg, object)
		if err != nil {
			unsupported = append(unsupported, unsupportedExport{Name: object.Name(), Reason: err.Error(), object: object})
			continue
		}
		functions = append(functions, fn)
	}
	return functions, unsupported
}

func analyzeFunction(pkg *packageAnalysis, object *types.Func) (function, error) {
	sig := object.Signature()
	if sig.TypeParams().Len() > 0 {
		return function{}, fmt.Errorf("generic functions are unsupported")
	}
	results := sig.Results()
	count := results.Len()
	if count > 0 && types.Identical(results.At(count-1).Type(), types.Universe.Lookup("error").Type()) {
		count--
	}
	if count > 1 {
		return function{}, fmt.Errorf("expected at most one return value and an optional trailing error")
	}
	qualifier := types.RelativeTo(pkg.Types)
	walk := pkg.newWalk()
	result := contract.Value{Kind: "void"}
	if count == 1 {
		var err error
		result, err = walk.visit(results.At(0).Type(), qualifier)
		if err != nil {
			return function{}, fmt.Errorf("return type: %w", err)
		}
	}
	fn := function{
		Signature: contract.Signature{
			Name: object.Name(), Variadic: sig.Variadic(), Params: []contract.Value{}, Result: result,
			File: pkg.Fset.PositionFor(object.Pos(), false).Filename,
		},
		object: object,
	}
	for i := range sig.Params().Len() {
		param := sig.Params().At(i)
		wire, err := walk.visit(param.Type(), qualifier)
		if err != nil {
			name := fmt.Sprintf("#%d", i+1)
			if param.Name() != "" && param.Name() != "_" {
				name = param.Name()
			}
			return function{}, fmt.Errorf("parameter %s: %w", name, err)
		}
		if sig.Variadic() && i == sig.Params().Len()-1 && wire.Kind == "bytes" {
			// A byte rest parameter accepts separate numbers, not a binary buffer.
			wire = contract.Value{Kind: "slice", Element: &contract.Value{Kind: "uint8"}}
		}
		fn.Params = append(fn.Params, wire)
	}
	return fn, nil
}
