package main

import (
	"fmt"
	"os"

	"github.com/miinhho/go-mapper/internal/mapper"
)

func main() {
	run := mapper.Run
	if len(os.Args) == 2 && os.Args[1] == "--editor" {
		run = mapper.ServeEditor
	}
	if err := run(os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
