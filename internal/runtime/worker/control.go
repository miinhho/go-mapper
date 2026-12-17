package worker

/*
#include <errno.h>
#include <unistd.h>

// On Windows fd 3 is a CRT descriptor, not a Win32 handle for os.NewFile.
enum { control_fd = 3 };

#ifndef _WIN32
#include <fcntl.h>
// A subprocess started by a Go initializer must not keep the pipe open.
__attribute__((constructor)) static void protect_control_pipe(void) {
    fcntl(control_fd, F_SETFD, FD_CLOEXEC);
}
#endif

static int read_control(void *buffer, int size) {
    int n;
    do {
        n = read(control_fd, buffer, size);
    } while (n < 0 && errno == EINTR);
    return n;
}
*/
import "C"

import (
	"errors"
	"unsafe"

	"github.com/miinhho/go-mapper/internal/runtime/ipc"
)

// Only a failed startup sends a byte back to Node. These values match
// StartupFailure in worker-control.ts.
type startupFailure byte

const (
	bindingsFailed   startupFailure = 1
	openFailed       startupFailure = 2
	sharedMemoryFull startupFailure = 3
)

// The bootstrap record is written once by worker-control.ts. The first byte
// is the active request limit, followed by the independent service name.
type bootstrap [1 + len("gomapper-") + 2*24]byte

func (b bootstrap) parse() (string, int, error) {
	limit := int(b[0])
	if limit == 0 || limit > ipc.ConcurrencyLimit {
		return "", 0, errors.New("invalid worker concurrency")
	}
	return string(b[1:]), limit, nil
}

func readService() (string, int, error) {
	var b bootstrap
	for offset := 0; offset < len(b); {
		n := C.read_control(unsafe.Pointer(&b[offset]), C.int(len(b)-offset))
		if n <= 0 {
			return "", 0, errors.New("incomplete worker bootstrap on control pipe")
		}
		offset += int(n)
	}
	return b.parse()
}

func reportStartupFailure(status startupFailure) {
	C.write(C.control_fd, unsafe.Pointer(&status), 1)
}

// After bootstrap the parent keeps its end open until shutdown or process exit.
func waitForParent() {
	var b byte
	C.read_control(unsafe.Pointer(&b), 1)
}
