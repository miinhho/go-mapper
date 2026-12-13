package bench

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"go/types"
	"strings"
	"testing"

	"golang.org/x/tools/go/packages"

	"github.com/miinhho/go-mapper/internal/analyzer"
	"github.com/miinhho/go-mapper/internal/typescript"
)

// Isolate declaration analysis from the Go toolchain, file I/O and process startup.
func BenchmarkDeclarations(b *testing.B) {
	for _, shape := range []struct {
		name                     string
		fields, functions, files int
	}{
		{"Wide", 1024, 1, 1},
		{"Shared", 128, 128, 1},
		{"Siblings", 32, 1, 32},
	} {
		b.Run(shape.name, func(b *testing.B) {
			fset := token.NewFileSet()
			var files []*ast.File
			for n := range shape.files {
				var source strings.Builder
				fmt.Fprintf(&source, "package bench\ntype Row%d struct {\n", n)
				for i := range shape.fields {
					fmt.Fprintf(&source, "Field%d int32\n", i)
				}
				source.WriteString("}\n")
				for i := range shape.functions {
					fmt.Fprintf(&source, "func Echo%d_%d(row Row%d) Row%d { return row }\n", n, i, n, n)
				}
				file, err := parser.ParseFile(fset, fmt.Sprintf("file%d.go", n), source.String(), parser.SkipObjectResolution)
				if err != nil {
					b.Fatal(err)
				}
				files = append(files, file)
			}
			checked, err := new(types.Config).Check("bench", fset, files, nil)
			if err != nil {
				b.Fatal(err)
			}
			checkedPackage := &packages.Package{Fset: fset, Types: checked, Syntax: files}
			b.ReportAllocs()
			for b.Loop() {
				pkg := analyzer.New(checkedPackage)
				for _, file := range files {
					analysis := pkg.Analyze(file)
					result := typescript.Render(analysis)
					if len(result.Names) != shape.functions || len(result.Mappings) == 0 {
						b.Fatal("missing declarations")
					}
				}
			}
		})
	}
}
