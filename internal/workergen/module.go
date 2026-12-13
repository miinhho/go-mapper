package workergen

import (
	"bytes"
	_ "embed"
	"go/ast"
	"slices"
	"strings"
	"text/template"
	"time"

	"github.com/miinhho/go-mapper/internal/analyzer"
	"github.com/miinhho/go-mapper/internal/contract"
	"github.com/miinhho/go-mapper/internal/protobuf"
)

//go:embed worker.go.tmpl
var workerSource string

var workerTemplate = template.Must(template.New("worker").Parse(workerSource))

type Module struct {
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

func analyze(pkg *analyzer.Package, file *ast.File) (Module, []contract.Value, error) {
	functions, unsupported := pkg.Functions(file)
	result := Module{
		Rules:       contract.RuntimeRules(),
		Package:     pkg.PkgPath,
		Unsupported: unsupported,
		Names:       analyzer.ExportNames(functions),
	}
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
		return Module{}, nil, err
	}
	result.SchemaNs = time.Since(start).Nanoseconds()

	return result, structs, nil
}

type target struct {
	Package   string
	Functions []contract.Signature
	Structs   []contract.Value
	Schema    string
}

func render(prefix string, targets []target) (string, error) {
	var worker bytes.Buffer
	data := struct {
		Prefix       string
		Targets      []target
		HasFunctions bool
	}{prefix, targets, slices.ContainsFunc(targets, func(t target) bool { return len(t.Functions) > 0 })}
	if err := workerTemplate.Execute(&worker, data); err != nil {
		return "", err
	}
	return worker.String(), nil
}

func Build(pkg *analyzer.Package, file *ast.File, dependencies analyzer.Dependencies) (Module, error) {
	result, structs, err := analyze(pkg, file)
	if err != nil {
		return Module{}, err
	}
	result.Dependencies = dependencies
	result.Worker, err = render(pkg.PkgPath, []target{{pkg.PkgPath, result.Signatures, structs, result.Schema}})
	if err != nil {
		return Module{}, err
	}
	result.Workspace, err = workerWorkspace(pkg.Dir)
	if err != nil {
		return Module{}, err
	}
	return result, nil
}
