package main

import (
	"errors"
	"fmt"
	"os"

	"github.com/miinhho/go-mapper/internal/mapper"
)

func main() {
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, err)
		if errors.Is(err, mapper.ErrStale) {
			// Go reserves status 2 for a panic. Only stale builds may be retried.
			os.Exit(3)
		}
		os.Exit(1)
	}
}

func run(args []string) error {
	if len(args) == 0 {
		return mapper.Run(os.Stdin, os.Stdout)
	}
	if len(args) > 1 {
		return errors.New("expected at most one analyzer option")
	}
	switch args[0] {
	case "--editor":
		return mapper.ServeEditor(os.Stdin, os.Stdout)
	case "--build":
		return mapper.Build(os.Stdin, os.Stdout)
	case "--check":
		return mapper.Check(os.Stdin, os.Stdout)
	case "--environment":
		return mapper.Environment(os.Stdin, os.Stdout)
	case "--watch":
		return mapper.Watch(os.Stdin, os.Stdout)
	default:
		return fmt.Errorf("unknown analyzer option %q", args[0])
	}
}
