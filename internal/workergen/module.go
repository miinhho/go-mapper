package workergen

import (
	"bytes"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"go/ast"
	"slices"
	"strings"
	"text/template"

	"github.com/miinhho/go-mapper/internal/analyzer"
	"github.com/miinhho/go-mapper/internal/runtime/contract"
	"github.com/miinhho/go-mapper/internal/runtime/protobuf"
)

//go:embed worker.go.tmpl
var workerSource string

var workerTemplate = template.Must(template.New("worker").Parse(workerSource))

type Module struct {
	Rules          contract.Rules         `json:"rules"`
	Names          []string               `json:"names"`
	Constants      []analyzer.Constant    `json:"constants,omitempty"`
	ConstantDigest string                 `json:"constantDigest,omitempty"`
	Unsupported    []analyzer.Unsupported `json:"unsupported,omitempty"`
	Signatures     []contract.Signature   `json:"signatures"`
	Package        string                 `json:"package"`
	Schema         string                 `json:"schema"`
	Dependencies   analyzer.Dependencies  `json:"dependencies"`
}

func constantDigest(items []analyzer.Constant) (string, error) {
	if len(items) == 0 {
		return "", nil
	}
	slices.SortFunc(items, func(a, b analyzer.Constant) int { return strings.Compare(a.Name, b.Name) })
	digest := sha256.New()
	encoder := json.NewEncoder(digest)
	for _, item := range items {
		if err := encoder.Encode([4]string{item.Name, item.Value.Kind, item.Value.ScalarID, item.Literal}); err != nil {
			return "", err
		}
	}
	return hex.EncodeToString(digest.Sum(nil)), nil
}

func analyze(pkg *analyzer.Package, file *ast.File) (Module, []contract.Value, error) {
	functions, constants, unsupported := pkg.Exports(file)
	result := Module{
		Rules:       contract.RuntimeRules(),
		Package:     pkg.PkgPath,
		Unsupported: unsupported,
		Constants:   constants,
		Names:       analyzer.ExportNames(functions),
	}
	// Only the selected file exports constants to JS. A worker group, however,
	// checks one representative file per package, including its siblings.
	allConstants := slices.Clone(constants)
	for _, source := range pkg.Syntax {
		if source != file {
			siblings, values, _ := pkg.Exports(source)
			functions = append(functions, siblings...)
			allConstants = append(allConstants, values...)
		}
	}
	slices.SortFunc(functions, func(a, b analyzer.Function) int { return strings.Compare(a.Name, b.Name) })

	result.Signatures = make([]contract.Signature, 0, len(functions))
	for _, fn := range functions {
		result.Signatures = append(result.Signatures, fn.Signature)
	}

	structs := indexStructs(result.Signatures)
	var err error
	result.ConstantDigest, err = constantDigest(allConstants)
	if err != nil {
		return Module{}, nil, err
	}
	result.Schema, err = protobuf.Schema(result.Signatures)
	if err != nil {
		return Module{}, nil, err
	}

	return result, structs, nil
}

type target struct {
	Import    string
	Package   string
	Functions []contract.Signature
	Structs   []contract.Value
	Schema    string
}

func render(runtimeModule string, targets []target) (string, error) {
	var worker bytes.Buffer
	data := struct {
		Runtime      string
		Targets      []target
		HasFunctions bool
	}{runtimeModule, targets, slices.ContainsFunc(targets, func(t target) bool { return len(t.Functions) > 0 })}
	if err := workerTemplate.Execute(&worker, data); err != nil {
		return "", err
	}
	return worker.String(), nil
}

func Build(pkg *analyzer.Package, file *ast.File, dependencies analyzer.Dependencies) (Module, error) {
	result, _, err := analyze(pkg, file)
	result.Dependencies = dependencies
	return result, err
}
