//go:build unix

package worker

import (
	"io"
	"net"
	"os"
	"syscall"
)

func dialNotifications(path string) (io.ReadWriteCloser, error) {
	return net.Dial("unix", path)
}

func mapSession(path string) ([]byte, func(), error) {
	file, err := os.OpenFile(path, os.O_RDWR, 0)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = file.Close() }()
	if err := checkSize(file); err != nil {
		return nil, nil, err
	}
	data, err := syscall.Mmap(int(file.Fd()), 0, regionSize, syscall.PROT_READ|syscall.PROT_WRITE, syscall.MAP_SHARED)
	if err != nil {
		return nil, nil, err
	}
	return data, func() { _ = syscall.Munmap(data) }, nil
}
