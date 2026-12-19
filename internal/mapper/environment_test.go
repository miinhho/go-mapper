package mapper_test

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/miinhho/go-mapper/internal/mapper"
)

func snapshot(t *testing.T) map[string]string {
	t.Helper()
	var output bytes.Buffer
	if err := mapper.Environment(nil, &output); err != nil {
		t.Fatal(err)
	}
	var got map[string]string
	if err := json.Unmarshal(output.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	return got
}

func TestEnvironmentFreezesOnlyGoSettings(t *testing.T) {
	file := filepath.Join(t.TempDir(), "env")
	t.Setenv("GOENV", file)
	t.Setenv("CGO_ENABLED", "0")
	t.Setenv("GOFLAGS", "")
	t.Setenv("FC", "")
	t.Setenv("GOPROXY", "direct")
	const settings = "GOFLAGS=-tags=fast\nGOPROXY=off\nCGO_ENABLED=0\nFC=compiler\nPATH=/ignored\nGOWORK=off\n"
	if err := os.WriteFile(file, []byte(settings), 0600); err != nil {
		t.Fatal(err)
	}
	got := snapshot(t)
	want := map[string]string{
		"GOENV": "off", "CGO_ENABLED": "1", "GOFLAGS": "-tags=fast",
		"GOPROXY": "direct", "FC": "compiler",
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("environment = %v, want %v", got, want)
	}
}

func TestEnvironmentFindsDefaultGoConfig(t *testing.T) {
	root := t.TempDir()
	t.Setenv("GOENV", "")
	t.Setenv("GOFLAGS", "")
	t.Setenv("XDG_CONFIG_HOME", root)
	t.Setenv("APPDATA", root)
	t.Setenv("HOME", root)
	dir, err := os.UserConfigDir()
	if err != nil {
		t.Fatal(err)
	}
	// The telemetry child can outlive go env and hold files open during cleanup.
	telemetry := filepath.Join(dir, "go", "telemetry")
	if err := os.MkdirAll(telemetry, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(telemetry, "mode"), []byte("off\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "go", "env"), []byte("GOFLAGS=-tags=local\n"), 0600); err != nil {
		t.Fatal(err)
	}
	if got := snapshot(t); got["GOFLAGS"] != "-tags=local" {
		t.Fatalf("missing default Go flags: %v", got)
	}
}

func TestEnvironmentDisabledOrMissing(t *testing.T) {
	t.Setenv("PATH", "")
	for _, file := range []string{"off", filepath.Join(t.TempDir(), "absent")} {
		t.Setenv("GOENV", file)
		if got := snapshot(t); !reflect.DeepEqual(got, map[string]string{"GOENV": "off", "CGO_ENABLED": "1"}) {
			t.Fatalf("GOENV=%q: %v", file, got)
		}
	}
}
