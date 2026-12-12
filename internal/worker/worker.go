package worker

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"reflect"
	"strconv"
	"time"

	"github.com/miinhho/go-mapper/internal/bridge"
)

type Function struct {
	bridge.Signature
	target reflect.Value
	params []reflect.Type
}

func Bind(signature bridge.Signature, callable any) Function {
	target := reflect.ValueOf(callable)
	typ := target.Type()
	params := make([]reflect.Type, typ.NumIn())
	for i := range params {
		params[i] = typ.In(i)
	}
	return Function{Signature: signature, target: target, params: params}
}

func (fn Function) call(args []reflect.Value) (any, error) {
	results := fn.target.Call(args)
	if len(results) == 2 && !results[1].IsNil() {
		return nil, results[1].Interface().(error)
	}
	return results[0].Interface(), nil
}

const maxPayload = 1 << 20

func Serve(functions []Function, schema string) error {
	router := http.NewServeMux()
	for _, fn := range functions {
		router.HandleFunc("POST /call/"+fn.Name, fn.serveJSON)
	}
	if err := mountConnect(router, functions, schema); err != nil {
		return err
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer listener.Close()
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

func (fn Function) serveJSON(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	var inputs []json.RawMessage
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxPayload)).Decode(&inputs); err != nil {
		writeJSONError(w, http.StatusBadRequest, err)
		return
	}
	if len(inputs) != len(fn.Params) {
		writeJSONError(w, http.StatusBadRequest, fmt.Errorf("%s needs %d arguments", fn.Name, len(fn.Params)))
		return
	}
	args := make([]reflect.Value, len(inputs))
	for i, input := range inputs {
		args[i] = reflect.New(fn.params[i]).Elem()
		if err := decodeJSON(fn.Params[i], input, args[i]); err != nil {
			writeJSONError(w, http.StatusBadRequest, fmt.Errorf("argument %d: %w", i+1, err))
			return
		}
	}
	value, err := fn.call(args)
	if err != nil {
		writeJSONError(w, http.StatusUnprocessableEntity, err)
		return
	}
	_ = json.NewEncoder(w).Encode(struct {
		Value any `json:"value"`
	}{Value: encodeJSON(fn.Result, reflect.ValueOf(value))})
}

func encodeJSON(typ bridge.Value, value reflect.Value) any {
	switch typ.Kind {
	case "int32":
		return int32(value.Int())
	case "int", "int64":
		return strconv.FormatInt(value.Int(), 10)
	case "bool":
		return value.Bool()
	case "string":
		return value.String()
	case "slice":
		if value.IsNil() {
			return nil
		}
		out := make([]any, value.Len())
		for i := range out {
			out[i] = encodeJSON(*typ.Element, value.Index(i))
		}
		return out
	case "struct":
		out := make(map[string]any, len(typ.Fields))
		for _, field := range typ.Fields {
			out[field.Name] = encodeJSON(field.Value, value.FieldByName(field.GoName))
		}
		return out
	default:
		panic("unknown wire type " + typ.Kind)
	}
}

func writeJSONError(w http.ResponseWriter, status int, err error) {
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"error": err.Error()})
}

func decodeJSON(typ bridge.Value, raw json.RawMessage, out reflect.Value) error {
	switch typ.Kind {
	case "int32":
		value, err := decode[int32](raw)
		if err != nil {
			return err
		}
		out.SetInt(int64(value))
	case "int", "int64":
		text, err := decode[string](raw)
		if err != nil {
			return err
		}
		value, err := strconv.ParseInt(text, 10, 64)
		if err != nil {
			return err
		}
		return setInteger(out, value)
	case "bool":
		value, err := decode[bool](raw)
		if err != nil {
			return err
		}
		out.SetBool(value)
	case "string":
		value, err := decode[string](raw)
		if err != nil {
			return err
		}
		out.SetString(value)
	case "slice":
		var items []json.RawMessage
		if err := json.Unmarshal(raw, &items); err != nil || items == nil {
			return err
		}
		out.Set(reflect.MakeSlice(out.Type(), len(items), len(items)))
		for i, item := range items {
			if err := decodeJSON(*typ.Element, item, out.Index(i)); err != nil {
				return fmt.Errorf("slice element %d: %w", i, err)
			}
		}
	case "struct":
		object, err := decode[map[string]json.RawMessage](raw)
		if err != nil {
			return err
		}
		for _, field := range typ.Fields {
			member, ok := object[field.Name]
			if !ok {
				return fmt.Errorf("missing field %q", field.Name)
			}
			if err := decodeJSON(field.Value, member, out.FieldByName(field.GoName)); err != nil {
				return fmt.Errorf("field %q: %w", field.Name, err)
			}
		}
	default:
		return fmt.Errorf("unknown wire type %s", typ.Kind)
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

func decode[T any](raw json.RawMessage) (T, error) {
	var value *T
	var zero T
	if err := json.Unmarshal(raw, &value); err != nil {
		return zero, err
	}
	if value == nil {
		return zero, fmt.Errorf("expected %T", zero)
	}
	return *value, nil
}
