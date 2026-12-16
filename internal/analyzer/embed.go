package analyzer

import (
	"errors"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
)

func collectEmbedInputs(root string, patterns []string, directories, inputs map[string]struct{}) error {
	files := os.DirFS(root)
	for _, absolute := range patterns {
		relative, err := filepath.Rel(root, absolute)
		if err != nil {
			return err
		}
		pattern, all := strings.CutPrefix(filepath.ToSlash(relative), "all:")

		// A prefix may gain a matching child even when the full pattern currently has no match there.
		for prefix := path.Dir(pattern); ; prefix = path.Dir(prefix) {
			matches, err := fs.Glob(files, prefix)
			if err != nil {
				return err
			}
			for _, match := range matches {
				dir := filepath.Join(root, filepath.FromSlash(match))
				info, err := os.Lstat(dir)
				if err == nil && info.IsDir() {
					directories[dir] = struct{}{}
				}
			}
			if prefix == "." {
				break
			}
		}

		matches, err := fs.Glob(files, pattern)
		if err != nil {
			return err
		}
		for _, match := range matches {
			if err := collectEmbedTree(files, root, match, all, directories, inputs); err != nil {
				return err
			}
		}
	}
	return nil
}

func collectEmbedTree(files fs.FS, root, match string, all bool, directories, inputs map[string]struct{}) error {
	// go/packages supplies the initial file list. A later snapshot also needs
	// new matches that weren't present during package loading.
	return fs.WalkDir(files, match, func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		base := entry.Name()
		hidden := name != match && !all && (strings.HasPrefix(base, ".") || strings.HasPrefix(base, "_"))
		if !entry.IsDir() {
			if inputs != nil && !hidden && entry.Type().IsRegular() {
				inputs[filepath.Join(root, filepath.FromSlash(name))] = struct{}{}
			}
			return nil
		}
		if hidden {
			return fs.SkipDir
		}
		switch base {
		case ".git", ".hg", ".bzr", ".svn":
			return fs.SkipDir
		}

		directories[filepath.Join(root, filepath.FromSlash(name))] = struct{}{}
		if _, err := fs.Stat(files, path.Join(name, "go.mod")); err == nil {
			if inputs != nil {
				inputs[filepath.Join(root, filepath.FromSlash(name), "go.mod")] = struct{}{}
			}
			return fs.SkipDir
		}
		return nil
	})
}
