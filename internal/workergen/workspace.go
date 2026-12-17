package workergen

import (
	"fmt"
	"go/version"
	"os"
	"os/exec"
	"path/filepath"

	"golang.org/x/mod/modfile"

	"github.com/miinhho/go-mapper/internal/analyzer"
)

type buildWorkspace struct {
	dir string
}

func newBuildWorkspace(parent string) (buildWorkspace, error) {
	// Go compares its physical working directory with the paths in go.work.
	// Resolve the temporary root before creating the worker and its adapters.
	root, err := filepath.Abs(parent)
	if err != nil {
		return buildWorkspace{}, err
	}
	root, err = filepath.EvalSymlinks(root)
	if err != nil {
		return buildWorkspace{}, err
	}

	dir, err := os.MkdirTemp(root, "go-mapper-build-")
	return buildWorkspace{dir: dir}, err
}

func (b buildWorkspace) close() error {
	return os.RemoveAll(b.dir)
}

func (b buildWorkspace) workFile() string {
	return filepath.Join(b.dir, "go.work")
}

func (b buildWorkspace) compile(flags ...string) error {
	args := append([]string{"build"}, flags...)
	cmd := exec.Command("go", append(args, ".")...)
	cmd.Dir = b.dir
	cmd.Env = append(os.Environ(), "GOWORK="+b.workFile())
	if log, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("build Go worker: %w\n%s", err, log)
	}
	return nil
}

// A worker has exactly one Go module graph. Retain its go.work directives
// and add any standalone modules selected by the application.
func workspace(dirs []string, runtimeDir, buildDir string) (*modfile.WorkFile, string, error) {
	var active string
	modules := make(map[string]bool)
	var standalone []string
	for _, dir := range dirs {
		module, workfile, err := analyzer.ModuleFiles(dir)
		if err != nil {
			return nil, "", err
		}
		if workfile != "" {
			if active != "" && active != workfile {
				return nil, "", fmt.Errorf("cannot combine %s and %s in one worker; use a shared go.work or isolate %s", active, workfile, dir)
			}
			active = workfile
			continue
		}
		if module == "" || module == os.DevNull {
			return nil, "", fmt.Errorf("no Go module for %s", dir)
		}
		if !modules[module] {
			modules[module] = true
			standalone = append(standalone, module)
		}
	}

	work := &modfile.WorkFile{Syntax: &modfile.FileSyntax{}}
	if active != "" {
		var err error
		work, err = analyzer.RebaseWorkspace(active, buildDir)
		if err != nil {
			return nil, "", err
		}
	}
	// Go environment discovery above applies only to application packages.
	// The installed runtime is a separate module even under an active GOWORK.
	var runtimeModule string
	runtimeFile := filepath.Join(runtimeDir, "go.mod")
	standalone = append(standalone, runtimeFile)
	for _, file := range standalone {
		data, err := os.ReadFile(file)
		if err != nil {
			return nil, "", err
		}
		mod, err := modfile.ParseLax(file, data, nil)
		if err != nil {
			return nil, "", err
		}
		if file == runtimeFile {
			if mod.Module == nil || mod.Module.Mod.Path == "" {
				return nil, "", fmt.Errorf("missing runtime module path in %s", file)
			}
			runtimeModule = mod.Module.Mod.Path
		}
		if mod.Go != nil && (work.Go == nil || version.Compare("go"+mod.Go.Version, "go"+work.Go.Version) > 0) {
			if err := work.AddGoStmt(mod.Go.Version); err != nil {
				return nil, "", err
			}
		}
		if err := work.AddUse(filepath.Dir(file), ""); err != nil {
			return nil, "", err
		}
	}
	if work.Go == nil || version.Compare("go"+work.Go.Version, "go1.26.0") < 0 {
		if err := work.AddGoStmt("1.26.0"); err != nil {
			return nil, "", err
		}
	}
	return work, runtimeModule, nil
}

func addModule(work *modfile.WorkFile, dir, path string) error {
	if err := os.MkdirAll(dir, 0700); err != nil {
		return err
	}
	body := "module " + modfile.AutoQuote(path) + "\n\ngo " + work.Go.Version + "\n"
	if err := os.WriteFile(filepath.Join(dir, "go.mod"), []byte(body), 0600); err != nil {
		return err
	}
	return work.AddUse(dir, "")
}
