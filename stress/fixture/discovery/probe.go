package discovery

import (
	"context"
	"fmt"
	"os"
	"time"
)

func init() {
	if os.Getenv("GO_MAPPER_SHM_NAME") == "" {
		return
	}
	// Bound a failed parent-loss experiment even after the host is gone.
	time.AfterFunc(12*time.Second, func() {
		fmt.Println("watchdog", os.Getpid())
		os.Exit(88)
	})
	var command [1]byte
	if _, err := os.Stdin.Read(command[:]); err != nil {
		panic(err)
	}
	fmt.Fprintln(os.Stderr, "stderr", os.Getpid())
	fmt.Println("init", os.Getpid(), len(os.Args), os.Getenv("GO_MAPPER_SHM_NAME") != "")
	if command[0] == 'b' {
		time.Sleep(2 * time.Second)
	}
}

func Hold(ctx context.Context) {
	fmt.Println("in-flight", os.Getpid())
	<-ctx.Done()
}
