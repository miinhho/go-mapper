//go:build !cgo || !gomapper_shm

package worker

import "errors"

func openQueue(_, _ string) (messageQueue, error) {
	return nil, errors.New("shared worker requires a build with CGO_ENABLED=1 and -tags=gomapper_shm")
}
