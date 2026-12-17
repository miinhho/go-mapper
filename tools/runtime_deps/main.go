package main

import (
	"errors"
	"fmt"
	"log"
	"maps"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"golang.org/x/mod/modfile"
)

func main() {
	root := os.Getenv("BUILD_WORKSPACE_DIRECTORY")
	if root == "" || len(os.Args) != 3 {
		log.Fatal("use bazel run //:update_runtime_deps")
	}
	// Bazel starts the updater in the main repository inside its runfiles tree.
	// Both nested launchers need the same tree to resolve their tools.
	runfiles, err := filepath.Abs("..")
	if err != nil {
		log.Fatal(err)
	}
	if err := os.Setenv("RUNFILES_DIR", runfiles); err != nil {
		log.Fatal(err)
	}

	if err := update(root, os.Args[1]); err != nil {
		log.Fatal(err)
	}
	if err := run(exec.Command("bash", os.Args[2])); err != nil {
		log.Fatal(err)
	}
}

func run(cmd *exec.Cmd) error {
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	return cmd.Run()
}

func update(root, goBin string) (err error) {
	runtime := filepath.Join(root, "internal", "runtime")
	manifest, err := os.ReadFile(filepath.Join(runtime, "go.mod"))
	if err != nil {
		return err
	}
	module := modfile.ModulePath(manifest)
	if module == "" {
		return fmt.Errorf("missing module path in internal/runtime/go.mod")
	}
	imports, edits, err := runtimeImports(runtime, module)
	if err != nil {
		return err
	}

	temp, err := os.MkdirTemp(root, ".runtime-deps-")
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, os.RemoveAll(temp)) }()

	vendor := filepath.Join(temp, "vendor")
	if len(imports) > 0 {
		if err := collect(root, temp, goBin, imports); err != nil {
			return err
		}
		if err := privatize(vendor, module+"/third_party/"); err != nil {
			return err
		}
	}

	dest := filepath.Join(runtime, "third_party")
	if err := os.RemoveAll(dest); err != nil {
		return err
	}
	if len(imports) > 0 {
		if err := os.Rename(vendor, dest); err != nil {
			return err
		}
	}
	for path, data := range edits {
		if err := os.WriteFile(path, data, 0644); err != nil {
			return err
		}
	}
	return nil
}

func collect(root, temp, goBin string, imports map[string]bool) error {
	for _, name := range []string{"go.mod", "go.sum"} {
		data, err := os.ReadFile(filepath.Join(root, name))
		if err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(temp, name), data, 0644); err != nil {
			return err
		}
	}

	var src strings.Builder
	src.WriteString("package dependencies\n")
	for _, path := range slices.Sorted(maps.Keys(imports)) {
		fmt.Fprintf(&src, "import _ %q\n", path)
	}
	if err := os.WriteFile(filepath.Join(temp, "imports.go"), []byte(src.String()), 0644); err != nil {
		return err
	}

	cmd := exec.Command(goBin, "-C", temp, "mod", "vendor")
	cmd.Env = append(os.Environ(), "GOWORK=off", "GOFLAGS=")
	return run(cmd)
}
