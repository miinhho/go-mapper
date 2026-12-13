//go:build cgo && gomapper_shm

package worker

/*
#cgo linux LDFLAGS: -ldl
#include <stdint.h>
#include <stdlib.h>

#ifdef _WIN32
#include <windows.h>
typedef HMODULE library;
static library load_library(const char *path) {
    int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, NULL, 0);
    if (!n) return NULL;
    wchar_t *wide = calloc(n, sizeof(wchar_t));
    if (!wide) return NULL;
    library lib = NULL;
    if (MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, path, -1, wide, n))
        lib = LoadLibraryW(wide);
    free(wide);
    return lib;
}
#define symbol GetProcAddress
#define unload FreeLibrary
#else
#include <dlfcn.h>
typedef void *library;
static library load_library(const char *path) {
    return dlopen(path, RTLD_NOW | RTLD_LOCAL);
}
#define symbol dlsym
#define unload dlclose
#endif

typedef struct gm_queue gm_queue;
typedef gm_queue *(*open_fn)(const char *, int);
typedef void (*close_fn)(gm_queue *);
typedef int (*send_fn)(gm_queue *, uint32_t, uint32_t, const uint8_t *, uint32_t);
typedef int (*receive_fn)(gm_queue *, uint32_t *, uint32_t *, const uint8_t **, uint32_t *);

typedef struct {
    library lib;
    gm_queue *queue;
    close_fn close;
    send_fn send;
    receive_fn receive;
} client;

static void free_client(client *c) {
    if (c->queue) c->close(c->queue);
    if (c->lib) unload(c->lib);
    free(c);
}

static client *open_client(const char *path, const char *name) {
    client *c = calloc(1, sizeof(client));
    if (!c) return NULL;
    c->lib = load_library(path);
    if (c->lib) {
        open_fn open = (open_fn)symbol(c->lib, "gm_open");
        c->close = (close_fn)symbol(c->lib, "gm_close");
        c->send = (send_fn)symbol(c->lib, "gm_send");
        c->receive = (receive_fn)symbol(c->lib, "gm_receive");
        if (open && c->close && c->send && c->receive)
            c->queue = open(name, 0);
    }
    if (c->queue) return c;
    free_client(c);
    return NULL;
}

typedef struct {
    uint32_t id, code, length;
    const uint8_t *data;
    int status;
} message;

static message receive_message(client *c) {
    message m = {0};
    m.status = c->receive(c->queue, &m.id, &m.code, &m.data, &m.length);
    return m;
}

static int send_message(client *c, uint32_t id, uint32_t code, const uint8_t *data, uint32_t length) {
    return c->send(c->queue, id, code, data, length);
}
*/
import "C"

import (
	"errors"
	"fmt"
	"path/filepath"
	"unsafe"
)

type nativeQueue struct{ client *C.client }

func openQueue(path, name string) (messageQueue, error) {
	if !filepath.IsAbs(path) {
		return nil, errors.New("GO_MAPPER_SHM_LIB must be an absolute path")
	}
	lib, key := C.CString(path), C.CString(name)
	defer C.free(unsafe.Pointer(lib))
	defer C.free(unsafe.Pointer(key))
	c := C.open_client(lib, key)
	if c == nil {
		return nil, fmt.Errorf("unable to open shared worker queue with %s", path)
	}
	return nativeQueue{c}, nil
}

func (q nativeQueue) close() { C.free_client(q.client) }

func (q nativeQueue) receive() (message, error) {
	m := C.receive_message(q.client)
	if m.status != 0 || m.length > maxPayload || (m.length != 0 && m.data == nil) {
		return message{}, fmt.Errorf("invalid shared worker receive (status %d, length %d)", m.status, m.length)
	}
	// The native buffer is valid only until the next receive. Invocations run concurrently.
	return message{uint32(m.id), uint32(m.code), C.GoBytes(unsafe.Pointer(m.data), C.int(m.length))}, nil
}

func (q nativeQueue) send(m message) error {
	if len(m.data) > maxPayload {
		return errors.New("shared worker message exceeds 1 MiB")
	}
	ptr := (*C.uint8_t)(unsafe.Pointer(unsafe.SliceData(m.data)))
	status := C.send_message(q.client, C.uint32_t(m.id), C.uint32_t(m.code), ptr, C.uint32_t(len(m.data)))
	if status != 0 {
		return fmt.Errorf("shared worker send failed (status %d)", status)
	}
	return nil
}
