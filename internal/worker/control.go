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
	"strconv"
	"strings"
	"unsafe"

	"github.com/miinhho/go-mapper/internal/ipc"
)

// Only a failed startup sends a byte back to Node. These values match
// StartupFailure in worker-control.ts.
type startupFailure byte

const (
	bindingsFailed   startupFailure = 1
	openFailed       startupFailure = 2
	sharedMemoryFull startupFailure = 3
)

// worker-control.ts prefixes the 23-byte nonce with a hex concurrency byte.
func serviceLimit(name string) (int, error) {
	suffix, ok := strings.CutPrefix(name, "gomapper-")
	if !ok || len(suffix) != 48 {
		return 0, errors.New("invalid worker service name")
	}
	n, err := strconv.ParseUint(suffix[:2], 16, 8)
	if err != nil || n == 0 || n > ipc.ConcurrencyLimit {
		return 0, errors.New("invalid worker concurrency")
	}
	return int(n), nil
}

func readService() (string, error) {
	var name [len("gomapper-") + 2*24]byte
	for offset := 0; offset < len(name); {
		n := C.read_control(unsafe.Pointer(&name[offset]), C.int(len(name)-offset))
		if n <= 0 {
			return "", errors.New("incomplete worker service name on control pipe")
		}
		offset += int(n)
	}
	return string(name[:]), nil
}

func reportStartupFailure(status startupFailure) {
	C.write(C.control_fd, unsafe.Pointer(&status), 1)
}

// After bootstrap the parent keeps its end open until shutdown or process exit.
func waitForParent() {
	var b byte
	C.read_control(unsafe.Pointer(&b), 1)
}
