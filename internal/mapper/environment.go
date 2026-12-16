package mapper

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

// Environment snapshots user defaults once. Node overlays this result on its
// process environment before starting the analyzer, watcher and worker build.
func Environment(_ io.Reader, output io.Writer) error {
	env := map[string]string{"GOENV": "off", "CGO_ENABLED": "1"}
	if file := userEnvFile(); file != "" {
		// Go also ignores a missing or unreadable user configuration file.
		if data, err := os.ReadFile(file); err == nil && len(data) != 0 {
			if err := loadDefaults(env, string(data)); err != nil {
				return err
			}
		}
	}
	return json.NewEncoder(output).Encode(env)
}

func userEnvFile() string {
	switch path := os.Getenv("GOENV"); path {
	case "off":
		return ""
	case "":
		dir, err := os.UserConfigDir()
		if err != nil {
			return ""
		}
		return filepath.Join(dir, "go", "env")
	default:
		return path
	}
}

func loadDefaults(env map[string]string, file string) error {
	// Asking go env about arbitrary names would also return unrecognized
	// keys found in the file. Intersect the file with Go's own inventory.
	cmd := exec.Command("go", "env", "-json")
	cmd.Env = append(os.Environ(), "CGO_ENABLED=1", "GOWORK=off")
	data, err := cmd.Output()
	if err != nil {
		return fmt.Errorf("read Go environment: %w", err)
	}
	var effective map[string]string
	if err := json.Unmarshal(data, &effective); err != nil {
		return err
	}
	for line := range strings.SplitSeq(file, "\n") {
		key, value, ok := strings.Cut(line, "=")
		if !ok {
			continue
		}
		switch key {
		// Derived values such as GOWORK are resolved per source directory.
		case "CGO_ENABLED", "GODEBUG", "GOENV", "GOEXE", "GOGCCFLAGS", "GOHOSTARCH", "GOHOSTOS",
			"GOMOD", "GOTELEMETRY", "GOTELEMETRYDIR", "GOTOOLDIR", "GOVERSION", "GOWORK":
			continue
		// These writable settings are absent from the default go env listing.
		case "FC", "GO_EXTLINK_ENABLED",
			"CGO_CFLAGS_ALLOW", "CGO_CFLAGS_DISALLOW", "CGO_CPPFLAGS_ALLOW", "CGO_CPPFLAGS_DISALLOW",
			"CGO_CXXFLAGS_ALLOW", "CGO_CXXFLAGS_DISALLOW", "CGO_FFLAGS_ALLOW", "CGO_FFLAGS_DISALLOW",
			"CGO_LDFLAGS_ALLOW", "CGO_LDFLAGS_DISALLOW":
			if os.Getenv(key) == "" {
				env[key] = value
			}
		default:
			if current, known := effective[key]; known {
				env[key] = current
			}
		}
	}
	return nil
}
