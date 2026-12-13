package main

import (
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
		case "--worker-group":
			run = mapper.WorkerGroup
		}
	}
	if err := run(os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
