package analyzer

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"

	"golang.org/x/mod/modfile"
	"golang.org/x/tools/go/packages"
)

// ModuleFiles asks Go to resolve the current module and workspace, including
// workspaces selected by GOWORK or discovered above the package directory.
func ModuleFiles(dir string) (string, string, error) {
	cmd := exec.Command("go", "env", "-json", "GOMOD", "GOWORK")
	cmd.Dir = dir
	data, err := cmd.Output()
	if err != nil {
		return "", "", fmt.Errorf("inspect Go workspace in %s: %w", dir, err)
	}
	var env struct{ GoMod, GoWork string }
	if err := json.Unmarshal(data, &env); err != nil {
		return "", "", err
	}
	if env.GoWork == "off" {
		env.GoWork = ""
	}
	return env.GoMod, env.GoWork, nil
}

// Even go list can write go.work.sum. Keep those writes out of the source
// workspace and pin the selection for every go command run by packages.Load.
func loadSource(config *packages.Config) (loaded []*packages.Package, err error) {
	if os.Getenv("GOWORK") == "off" {
		return packages.Load(config, ".")
	}
	_, active, err := ModuleFiles(config.Dir)
	if err != nil {
		return nil, err
	}
	local := *config
	workfile := "off"
	if active != "" {
		dir, createErr := os.MkdirTemp("", "go-mapper-analysis-")
		if createErr != nil {
			return nil, createErr
		}
		defer func() {
			if cleanup := os.RemoveAll(dir); cleanup != nil {
				err = errors.Join(err, cleanup)
			}
		}()
		work, err := RebaseWorkspace(active, dir)
		if err != nil {
			return nil, err
		}
		workfile = filepath.Join(dir, "go.work")
		if err := os.WriteFile(workfile, modfile.Format(work.Syntax), 0600); err != nil {
			return nil, err
		}
	}
	local.Env = append(os.Environ(), "GOWORK="+workfile)
	return packages.Load(&local, ".")
}

// RebaseWorkspace resolves relative paths and carries existing checksums
// into dir. The caller may extend the module graph before writing go.work.
func RebaseWorkspace(file, dir string) (*modfile.WorkFile, error) {
	data, err := os.ReadFile(file)
	if err != nil {
		return nil, err
	}
	work, err := modfile.ParseWork(file, data, nil)
	if err != nil {
		return nil, err
	}
	absolute := func(path string) string {
		if filepath.IsAbs(path) {
			return path
		}
		return filepath.Join(filepath.Dir(file), path)
	}
	for _, u := range work.Use {
		if !filepath.IsAbs(u.Path) {
			work.AddNewUse(absolute(u.Path), "")
			if err := work.DropUse(u.Path); err != nil {
				return nil, err
			}
		}
	}
	for _, r := range work.Replace {
		if r.New.Version == "" {
			if err := work.AddReplace(r.Old.Path, r.Old.Version, absolute(r.New.Path), ""); err != nil {
				return nil, err
			}
		}
	}
	work.Cleanup()

	sums, err := os.ReadFile(file + ".sum")
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	if err == nil {
		if err := os.WriteFile(filepath.Join(dir, "go.work.sum"), sums, 0600); err != nil {
			return nil, err
		}
	}
	return work, nil
}
