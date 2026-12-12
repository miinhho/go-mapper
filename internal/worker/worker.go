package worker

import (
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"reflect"
	"time"

	"github.com/miinhho/go-mapper/internal/contract"
)

type Function struct {
	contract.Signature
	target reflect.Value
	params []reflect.Type
}

func Bind(signature contract.Signature, callable any) Function {
	target := reflect.ValueOf(callable)
	typ := target.Type()
	params := make([]reflect.Type, typ.NumIn())
	for i := range params {
		params[i] = typ.In(i)
	}
	return Function{Signature: signature, target: target, params: params}
}

func (fn Function) call(args []reflect.Value) (any, error) {
	call := fn.target.Call
	if fn.target.Type().IsVariadic() {
		call = fn.target.CallSlice
	}
	results := call(args)
	if fn.Result.Kind == "void" {
		if len(results) == 0 || results[0].IsNil() {
			return nil, nil
		}
		return nil, results[0].Interface().(error)
	}
	if len(results) == 2 && !results[1].IsNil() {
		return nil, results[1].Interface().(error)
	}
	return results[0].Interface(), nil
}

const maxPayload = 1 << 20

func Serve(functions []Function, schema string) error {
	router := http.NewServeMux()
	if err := mountConnect(router, functions, schema); err != nil {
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
	ready := os.Getenv("GO_MAPPER_READY")
	if err := os.WriteFile(ready+".tmp", []byte(listener.Addr().String()), 0600); err != nil {
		return err
	}
	if err := os.Rename(ready+".tmp", ready); err != nil {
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

func setInteger(out reflect.Value, value int64) error {
	if out.OverflowInt(value) {
		return fmt.Errorf("%d is outside the range of %s", value, out.Type())
	}
	out.SetInt(value)
	return nil
}
