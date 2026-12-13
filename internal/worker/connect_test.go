package worker

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/miinhho/go-mapper/internal/binding"
	"github.com/miinhho/go-mapper/internal/contract"
	"github.com/miinhho/go-mapper/internal/protobuf"
)

func TestConnectPassesRequestContext(t *testing.T) {
	type key struct{}
	sig := contract.Signature{Name: "Observe", Context: true, Result: contract.Value{Kind: "void"}}
	schema, err := protobuf.Schema([]contract.Signature{sig})
	if err != nil {
		t.Fatal(err)
	}
	var observed any
	fn := binding.Function{
		Signature: sig,
		Target: func(ctx context.Context) {
			observed = ctx.Value(key{})
		},
	}
	router := http.NewServeMux()
	if err := mountConnect(router, []binding.Function{fn}, schema); err != nil {
		t.Fatal(err)
	}

	ctx := context.WithValue(t.Context(), key{}, "request")
	req := httptest.NewRequestWithContext(ctx, http.MethodPost, "/gomapper.Worker/Call0", nil)
	req.Header.Set("Content-Type", "application/proto")
	req.Header.Set("Connect-Protocol-Version", "1")
	response := httptest.NewRecorder()
	router.ServeHTTP(response, req)
	if response.Code != http.StatusOK || observed != "request" {
		t.Fatalf("context value %v, status %d, body %s", observed, response.Code, response.Body)
	}
}
