package workergen

import (
	"encoding/json"
	"fmt"
	"go/version"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"golang.org/x/mod/modfile"
)

// A worker has exactly one Go module graph. Retain its go.work directives
// and add any standalone modules selected by the application.
func workspace(dirs []string) (*modfile.WorkFile, error) {
	var active string
	modules := make(map[string]bool)
	var standalone []string
	for _, dir := range dirs {
		cmd := exec.Command("go", "env", "-json", "GOMOD", "GOWORK")
		cmd.Dir = dir
		data, err := cmd.Output()
		if err != nil {
			return nil, fmt.Errorf("inspect Go workspace in %s: %w", dir, err)
		}
		var env struct{ GoMod, GoWork string }
		if err := json.Unmarshal(data, &env); err != nil {
			return nil, err
		}
		if env.GoWork != "" && env.GoWork != "off" {
			if active != "" && active != env.GoWork {
				return nil, fmt.Errorf("cannot combine %s and %s in one worker; use a shared go.work or isolate %s", active, env.GoWork, dir)
			}
			active = env.GoWork
			continue
		}
		if env.GoMod == "" || env.GoMod == os.DevNull {
			return nil, fmt.Errorf("no Go module for %s", dir)
		}
		if !modules[env.GoMod] {
			modules[env.GoMod] = true
			standalone = append(standalone, env.GoMod)
		}
	}

	work := &modfile.WorkFile{Syntax: &modfile.FileSyntax{}}
	if active != "" {
		var err error
		work, err = rebaseWorkspace(active)
		if err != nil {
			return nil, err
		}
	}
	for _, file := range standalone {
		data, err := os.ReadFile(file)
		if err != nil {
			return nil, err
		}
		mod, err := modfile.ParseLax(file, data, nil)
		if err != nil {
			return nil, err
		}
		if mod.Go != nil && (work.Go == nil || version.Compare("go"+mod.Go.Version, "go"+work.Go.Version) > 0) {
			if err := work.AddGoStmt(mod.Go.Version); err != nil {
				return nil, err
			}
		}
		if err := work.AddUse(filepath.Dir(file), ""); err != nil {
			return nil, err
		}
	}
	if work.Go == nil || version.Compare("go"+work.Go.Version, "go1.26.0") < 0 {
		if err := work.AddGoStmt("1.26.0"); err != nil {
			return nil, err
		}
	}
	return work, nil
}

// Rebase local paths before moving the workspace into an isolated build directory.
func rebaseWorkspace(file string) (*modfile.WorkFile, error) {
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
	return work, nil
}

func includeWorker(work *modfile.WorkFile) string {
	work.AddNewUse(".", "")
	return strings.TrimSpace(string(modfile.Format(work.Syntax))) + "\n"
}

func workerWorkspace(dir string) (string, error) {
	work, err := workspace([]string{dir})
	if err != nil {
		return "", err
	}
	return includeWorker(work), nil
}
