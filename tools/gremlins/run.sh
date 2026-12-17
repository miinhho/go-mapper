#!/usr/bin/env bash
set -euo pipefail

gremlins="$PWD/$1"
runtime="$PWD/$2/runtime"
shift 2

# Mutate the checkout's Go files, using the packaged worker's generated cgo directives.
export GOWORK=off CGO_ENABLED=1
CGO_CPPFLAGS=$(go -C "$runtime" list -f '{{range .CgoCPPFLAGS}}"{{.}}" {{end}}' ./ipc)
CGO_LDFLAGS=$(go -C "$runtime" list -f '{{range .CgoLDFLAGS}}"{{.}}" {{end}}' ./ipc)

# The checkout lacks link.go, whose digest invalidates Go's cache when an
# archive or header changes at the same path.
checksum=$(cksum < "$runtime/ipc/link.go")
CGO_CPPFLAGS+=" -DGM_NATIVE_INPUTS=${checksum%% *}"
export CGO_CPPFLAGS CGO_LDFLAGS

cd "$BUILD_WORKSPACE_DIRECTORY"
exec "$gremlins" "$@"
