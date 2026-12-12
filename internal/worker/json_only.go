//go:build !gomapper_connect

package worker

import "net/http"

func mountConnect(_ *http.ServeMux, _ []Function, _ string) error { return nil }
