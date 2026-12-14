#!/usr/bin/env bash
set -euo pipefail

native="$PWD/packages/go-content-mapper/dist/native"
export PATH="$native:$PATH"
export CGO_ENABLED=1
export CGO_CPPFLAGS="-I$(cygpath -m "$native/include")"
export CGO_LDFLAGS="-L$(cygpath -m "$native") -lgomapper_ipc"
exec go test -count=1 ./internal/worker
