package mapper

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"

	"github.com/miinhho/go-mapper/internal/analyzer"
	"github.com/miinhho/go-mapper/internal/workergen"
)

var ErrStale = errors.New("sources changed while building")

type buildEntry struct {
	workergen.Entry
	Dependencies analyzer.Dependencies
	Stamp        string
}

func (entry buildEntry) validate() error {
	if entry.File == "" || entry.Stamp == "" {
		return errors.New("revision requires file and stamp")
	}
	return nil
}

func (entry buildEntry) check() error {
	revision, err := analyzer.Snapshot(entry.File, entry.Dependencies)
	if err != nil {
		return err
	}
	if revision.Stamp != entry.Stamp {
		return fmt.Errorf("%w %s", ErrStale, entry.File)
	}
	return nil
}

func Check(input io.Reader, _ io.Writer) error {
	var entry buildEntry
	if err := json.NewDecoder(input).Decode(&entry); err != nil {
		return fmt.Errorf("decode check request: %w", err)
	}
	if err := entry.validate(); err != nil {
		return err
	}
	return entry.check()
}

func Build(input io.Reader, _ io.Writer) error {
	var req struct {
		Entries    []buildEntry
		RuntimeDir string
		Output     string
		Trimpath   bool
	}
	if err := json.NewDecoder(input).Decode(&req); err != nil {
		return fmt.Errorf("decode build request: %w", err)
	}
	if len(req.Entries) == 0 || req.RuntimeDir == "" || req.Output == "" {
		return errors.New("build requires entries, runtimeDir and output")
	}

	entries := make([]workergen.Entry, len(req.Entries))
	for i, entry := range req.Entries {
		if err := entry.validate(); err != nil {
			return err
		}
		entries[i] = entry.Entry
	}
	for _, entry := range req.Entries {
		if err := entry.check(); err != nil {
			return err
		}
	}
	buildErr := workergen.Compile(entries, req.RuntimeDir, req.Output, req.Trimpath)
	for _, entry := range req.Entries {
		if err := entry.check(); err != nil {
			return err
		}
	}
	return buildErr
}
