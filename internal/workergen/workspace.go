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

// Rebase local paths before moving the workspace into an isolated build directory.
func workerWorkspace(dir string) (string, error) {
	cmd := exec.Command("go", "env", "-json", "GOMOD", "GOWORK")
	cmd.Dir = dir
	data, err := cmd.Output()
	if err != nil {
		return "", err
	}
	var env struct{ GoMod, GoWork string }
	if err = json.Unmarshal(data, &env); err != nil {
		return "", err
	}
	var work *modfile.WorkFile
	if env.GoWork == "" || env.GoWork == "off" {
		if env.GoMod == "" || env.GoMod == os.DevNull {
			return "", fmt.Errorf("no Go module for %s", dir)
		}
		data, err = os.ReadFile(env.GoMod)
		if err != nil {
			return "", err
		}
		work = &modfile.WorkFile{Syntax: &modfile.FileSyntax{}}
		work.AddNewUse(filepath.Dir(env.GoMod), "")
		mod, parseErr := modfile.ParseLax(env.GoMod, data, nil)
		if parseErr != nil {
			return "", parseErr
		}
		if mod.Go != nil {
			if err = work.AddGoStmt(mod.Go.Version); err != nil {
				return "", err
			}
		}
	} else {
		data, err = os.ReadFile(env.GoWork)
		if err != nil {
			return "", err
		}
		work, err = modfile.ParseWork(env.GoWork, data, nil)
		if err != nil {
			return "", err
		}
		absolute := func(path string) string {
			if filepath.IsAbs(path) {
				return path
			}
			return filepath.Join(filepath.Dir(env.GoWork), path)
		}
		for _, u := range work.Use {
			if !filepath.IsAbs(u.Path) {
				work.AddNewUse(absolute(u.Path), "")
				if err = work.DropUse(u.Path); err != nil {
					return "", err
				}
			}
		}
		for _, r := range work.Replace {
			if r.New.Version == "" {
				if err = work.AddReplace(r.Old.Path, r.Old.Version, absolute(r.New.Path), ""); err != nil {
					return "", err
				}
			}
		}
		work.Cleanup()
	}
	if work.Go == nil || version.Compare("go"+work.Go.Version, "go1.26.0") < 0 {
		if err = work.AddGoStmt("1.26.0"); err != nil {
			return "", err
		}
	}
	work.AddNewUse(".", "")
	return strings.TrimSpace(string(modfile.Format(work.Syntax))) + "\n", nil
}
