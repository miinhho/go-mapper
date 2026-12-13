//go:build unix

package worker

import (
	"io"
	"net"
)

func dialNotifications(path string) (io.ReadWriteCloser, error) {
	return net.Dial("unix", path)
}
