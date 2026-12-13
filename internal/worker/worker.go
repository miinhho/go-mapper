package worker

import (
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"time"

	"github.com/miinhho/go-mapper/internal/binding"
)

const maxPayload = 1 << 20

func Serve(functions []binding.Function, schema string) error {
	if name := os.Getenv("GO_MAPPER_SHM_NAME"); name != "" {
		return serveShared(name, functions, schema)
	}
	router := http.NewServeMux()
	if err := MountConnect(router, functions, schema); err != nil {
		return err
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer func() { _ = listener.Close() }()
	token := "Bearer " + os.Getenv("GO_MAPPER_TOKEN")
	server := &http.Server{
		ReadHeaderTimeout: 5 * time.Second,
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if r.Header.Get("Authorization") != token {
				http.Error(w, "invalid worker session", http.StatusUnauthorized)
				return
			}
			router.ServeHTTP(w, r)
		}),
	}
	if err := publishReady(listener.Addr().String()); err != nil {
		return err
	}
	go func() {
		// The pipe is a lifetime signal. Go application logs keep their own streams.
		_, _ = io.Copy(io.Discard, os.Stdin)
		_ = server.Close()
	}()
	if err := server.Serve(listener); !errors.Is(err, http.ErrServerClosed) {
		return err
	}
	return nil
}

func publishReady(value string) error {
	ready := os.Getenv("GO_MAPPER_READY")
	if err := os.WriteFile(ready+".tmp", []byte(value), 0600); err != nil {
		return err
	}
	return os.Rename(ready+".tmp", ready)
}
