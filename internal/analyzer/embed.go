package analyzer

import (
	"errors"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
)

func collectEmbedDirectories(root string, patterns []string, directories map[string]struct{}) error {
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
			if err := collectEmbedTree(files, root, match, all, directories); err != nil {
				return err
			}
		}
	}
	return nil
}

func collectEmbedTree(files fs.FS, root, match string, all bool, directories map[string]struct{}) error {
	info, err := os.Lstat(filepath.Join(root, filepath.FromSlash(match)))
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil || !info.IsDir() {
		return err
	}
	// The Go build determines embedded files. Here we only need directories that may gain or lose them.
	return fs.WalkDir(files, match, func(name string, entry fs.DirEntry, err error) error {
		if err != nil {
			if errors.Is(err, fs.ErrNotExist) {
				return nil
			}
			return err
		}
		if !entry.IsDir() {
			return nil
		}

		base := entry.Name()
		if name != match && !all && (strings.HasPrefix(base, ".") || strings.HasPrefix(base, "_")) {
			return fs.SkipDir
		}
		switch base {
		case ".git", ".hg", ".bzr", ".svn":
			return fs.SkipDir
		}

		directories[filepath.Join(root, filepath.FromSlash(name))] = struct{}{}
		if _, err := fs.Stat(files, path.Join(name, "go.mod")); err == nil {
			return fs.SkipDir
		}
		return nil
	})
}
