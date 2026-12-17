package workergen

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestBuildWorkspaceThroughSymlink(t *testing.T) {
	root := t.TempDir()
	alias := filepath.Join(t.TempDir(), "temporary")
	if err := os.Symlink(root, alias); err != nil {
		t.Skipf("cannot create symlink: %v", err)
	}

	build, err := newBuildWorkspace(alias)
	if err != nil {
		t.Fatal(err)
	}
	physical, err := filepath.EvalSymlinks(root)
	if err != nil {
		t.Fatal(err)
	}
	if filepath.Dir(build.dir) != physical {
		t.Errorf("workspace %q must be under physical root %q", build.dir, physical)
	}

	if err := os.Remove(alias); err != nil {
		t.Fatal(err)
	}
	if err := build.close(); err != nil {
		t.Fatal(err)
	}
	if entries, err := os.ReadDir(root); err != nil || len(entries) != 0 {
		t.Fatalf("workspace cleanup left %v, err %v", entries, err)
	}
}

func TestWorkspaceGoVersion(t *testing.T) {
	t.Setenv("GOWORK", "off")
	t.Setenv("GOTOOLCHAIN", "local")

	runtimeDir := t.TempDir()
	write(t, runtimeDir, "go.mod", "module "+testRuntimeModule+"\n")
	older, newer, unversioned := t.TempDir(), t.TempDir(), t.TempDir()
	write(t, older, "go.mod", "module app.test/older\ngo 1.24.0\n")
	write(t, newer, "go.mod", "module app.test/newer\ngo 1.26.1\n")
	write(t, unversioned, "go.mod", "module app.test/unversioned\n")

	for _, tc := range []struct {
		name string
		dirs []string
		want string
	}{
		{"missing directive", []string{unversioned}, "1.26.0"},
		{"worker minimum", []string{older}, "1.26.0"},
		{"highest first", []string{newer, older}, "1.26.1"},
		{"highest last", []string{older, newer}, "1.26.1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			work, _, err := workspace(tc.dirs, runtimeDir, t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			if work.Go == nil || work.Go.Version != tc.want {
				t.Fatalf("expected go %s in workspace, got %+v", tc.want, work.Go)
			}
		})
	}
}

func TestWorkerWorkspaceRequiresModule(t *testing.T) {
	// TMPDIR may be inside a module. Prevent go env from finding its go.mod.
	t.Setenv("GO111MODULE", "off")
	dir := t.TempDir()
	if _, _, err := workspace([]string{dir}, testRuntime(t), t.TempDir()); err == nil || !strings.Contains(err.Error(), "no Go module for "+dir) {
		t.Fatalf("expected missing module error for %s, got %v", dir, err)
	}
}
