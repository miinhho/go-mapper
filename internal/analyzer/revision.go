package analyzer

import (
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"os"
	"path/filepath"
	"strings"
)

type Revision struct {
	Stamp      string
	WatchFiles []string
	WatchDirs  []string

	// Do not read or register the same directory under multiple names.
	aliases map[string]string
}

// EditorRevision is used only for packages that Loader can safely reuse.
func EditorRevision(file string) (string, error) {
	// Editor sessions can outlive configuration changes. Development workers
	// instead pick up module and workspace settings on process restart.
	entry := filepath.Dir(file)
	files := make(map[string]struct{})
	if err := addConfig(files, entry, "go.mod", "go.sum"); err != nil {
		return "", err
	}
	switch work := os.Getenv("GOWORK"); work {
	case "", "auto":
		if err := addConfig(files, entry, "go.work", "go.work.sum"); err != nil {
			return "", err
		}
	case "off":
	default:
		files[work] = struct{}{}
		files[work+".sum"] = struct{}{}
	}

	revision, err := Snapshot(file, Dependencies{Files: sortedPaths(files)})
	return revision.Stamp, err
}

// Snapshot tracks local sources and embedded inputs for a worker build.
func Snapshot(file string, deps Dependencies) (Revision, error) {
	revision, err := revisionInputs(file, deps)
	if err != nil {
		return Revision{}, err
	}
	hash := sha256.New()
	for _, dir := range revision.WatchDirs {
		_, _ = fmt.Fprintf(hash, "dir %q\n", dir)
	}
	// Metadata alone misses same-size writes with restored modification times.
	buf := make([]byte, 32*1024)
	for _, name := range revision.WatchFiles {
		if revision.aliases[filepath.Dir(name)] != "" {
			continue
		}
		if err := hashFile(hash, name, buf); err != nil {
			return Revision{}, err
		}
	}
	revision.Stamp = fmt.Sprintf("%x", hash.Sum(nil))
	return revision, nil
}

func revisionInputs(file string, deps Dependencies) (Revision, error) {
	entry := filepath.Dir(file)
	files := map[string]struct{}{file: {}}
	dirs := map[string]struct{}{entry: {}}
	links := make(map[string]bool)
	for _, name := range deps.Files {
		files[name] = struct{}{}
	}
	for _, dir := range deps.Directories {
		dirs[dir] = struct{}{}
	}
	for dir := range dirs {
		entries, err := os.ReadDir(dir)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return Revision{}, err
		}
		for _, child := range entries {
			if !child.IsDir() && sourceName(child.Name()) {
				name := filepath.Join(dir, child.Name())
				files[name] = struct{}{}
				links[name] = child.Type()&os.ModeSymlink != 0
			}
		}
	}
	for _, dir := range deps.EmbedDirectories {
		dirs[dir] = struct{}{}
	}
	for root, patterns := range deps.EmbedPatterns {
		if err := collectEmbedInputs(root, patterns, dirs, files); err != nil {
			return Revision{}, err
		}
	}

	return resolveInputs(files, dirs, links)
}

// Keep the logical inputs for bundlers and watch the actual files as well.
// Resolve directories once, using ReadDir's type bits to avoid an extra
// filesystem lookup per ordinary source file.
func resolveInputs(files, dirs map[string]struct{}, links map[string]bool) (Revision, error) {
	aliases := make(map[string]string)
	targets := make(map[string]struct{})
	parents := make(map[string]struct{})
	for name := range files {
		parents[filepath.Dir(name)] = struct{}{}
	}
	for dir := range dirs {
		parents[dir] = struct{}{}
	}
	for dir := range parents {
		real, err := filepath.EvalSymlinks(dir)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return Revision{}, err
		}
		if real != dir {
			aliases[dir] = real
			if _, tracked := dirs[dir]; tracked {
				dirs[real] = struct{}{}
			}
			// Watch replaceable project links, but don't watch the filesystem
			// root for system aliases such as /var on macOS.
			for path := dir; ; path = filepath.Dir(path) {
				parent := filepath.Dir(path)
				if parent == filepath.Dir(parent) {
					break
				}
				if info, err := os.Lstat(path); err == nil && info.Mode()&os.ModeSymlink != 0 {
					targets[path] = struct{}{}
				}
			}
		}
	}

	for name := range files {
		link, known := links[name]
		if real := aliases[filepath.Dir(name)]; real != "" {
			name = filepath.Join(real, filepath.Base(name))
			targets[name] = struct{}{}
		}
		if !known {
			info, err := os.Lstat(name)
			link = err == nil && info.Mode()&os.ModeSymlink != 0
		}
		if link {
			real, err := filepath.EvalSymlinks(name)
			if errors.Is(err, fs.ErrNotExist) {
				continue
			}
			if err != nil {
				return Revision{}, err
			}
			targets[real] = struct{}{}
		}
	}
	maps.Copy(files, targets)
	return Revision{WatchFiles: sortedPaths(files), WatchDirs: sortedPaths(dirs), aliases: aliases}, nil
}

// Expose only Read so CopyBuffer uses the snapshot buffer. Holding a single
// pointer avoids a heap allocation when passing the wrapper as an io.Reader.
type fileReader struct{ file *os.File }

func (r fileReader) Read(p []byte) (int, error) {
	return r.file.Read(p)
}

func hashFile(dst io.Writer, name string, buf []byte) error {
	info, err := os.Lstat(name)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err == nil && info.Mode()&os.ModeSymlink != 0 {
		target, err := os.Readlink(name)
		if err != nil {
			return err
		}
		_, err = fmt.Fprintf(dst, "link %q %q\n", name, target)
		return err
	}
	if err != nil || !info.Mode().IsRegular() {
		return err
	}
	file, err := os.Open(name)
	if err != nil {
		return err
	}
	if _, err = fmt.Fprintf(dst, "file %q %d\n", name, info.Size()); err == nil {
		_, err = io.CopyBuffer(dst, fileReader{file}, buf)
	}
	return errors.Join(err, file.Close())
}

func addConfig(files map[string]struct{}, dir, name, sum string) error {
	for {
		config := filepath.Join(dir, name)
		files[config] = struct{}{}
		info, err := os.Stat(config)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		if err == nil && info.Mode().IsRegular() {
			files[filepath.Join(dir, sum)] = struct{}{}
			return nil
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return nil
		}
		dir = parent
	}
}

// New production files can change build selection. Explicit embed inputs
// are tracked independently, including files with otherwise ignored names.
func sourceName(name string) bool {
	if strings.HasPrefix(name, ".") || strings.HasPrefix(name, "_") || strings.HasSuffix(name, "_test.go") {
		return false
	}
	switch filepath.Ext(name) {
	case ".go", ".s", ".S", ".sx", ".c", ".cc", ".cpp", ".cxx", ".h", ".hh", ".hpp", ".hxx",
		".f", ".F", ".for", ".f90", ".m", ".swig", ".swigcxx", ".syso":
		return true
	}
	return false
}
