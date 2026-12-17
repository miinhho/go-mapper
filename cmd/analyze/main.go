package main

import (
	"errors"
	"fmt"
	"os"

	"github.com/miinhho/go-mapper/internal/mapper"
)

func main() {
	run := mapper.Run
	if len(os.Args) == 2 {
		switch os.Args[1] {
		case "--editor":
			run = mapper.ServeEditor
		case "--build":
			run = mapper.Build
		case "--check":
			run = mapper.Check
		case "--environment":
			run = mapper.Environment
		case "--watch":
			run = mapper.Watch
		}
	}
	if err := run(os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		if errors.Is(err, mapper.ErrStale) {
			// Go reserves status 2 for a panic. Only stale builds may be retried.
			os.Exit(3)
		}
		os.Exit(1)
	}
}
