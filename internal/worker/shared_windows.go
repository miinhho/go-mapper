package worker

import (
	"io"
	"os"
	"syscall"
	"unsafe"
)

func openSharedFile(path string, flags uint32) (*os.File, error) {
	name, err := syscall.UTF16PtrFromString(path)
	if err != nil {
		return nil, err
	}
	const share = syscall.FILE_SHARE_READ | syscall.FILE_SHARE_WRITE | syscall.FILE_SHARE_DELETE
	handle, err := syscall.CreateFile(name, syscall.GENERIC_READ|syscall.GENERIC_WRITE, share, nil, syscall.OPEN_EXISTING, flags, 0)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(handle), path), nil
}

func dialNotifications(path string) (io.ReadWriteCloser, error) {
	// A pending blocking pipe read would also stall writes of completed calls.
	return openSharedFile(path, syscall.FILE_FLAG_OVERLAPPED)
}

func mapSession(path string) ([]byte, func(), error) {
	file, err := openSharedFile(path, 0)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = file.Close() }()
	if err := checkSize(file); err != nil {
		return nil, nil, err
	}
	mapping, err := syscall.CreateFileMapping(syscall.Handle(file.Fd()), nil, syscall.PAGE_READWRITE, 0, 0, nil)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = syscall.CloseHandle(mapping) }()
	addr, err := syscall.MapViewOfFile(mapping, syscall.FILE_MAP_WRITE, 0, 0, regionSize)
	if err != nil {
		return nil, nil, err
	}
	// MapViewOfFile owns this non-Go memory until the last slot has been released.
	data := unsafe.Slice((*byte)(unsafe.Pointer(addr)), regionSize) //nolint:govet // Windows returns a mapped address as uintptr.
	return data, func() { _ = syscall.UnmapViewOfFile(addr) }, nil
}
