#pragma once

#include "go_mapper/ipc.h"

#if defined(__linux__)
#include <cerrno>
#include <sys/mman.h>
#include <sys/statvfs.h>
#include <unistd.h>
#endif

namespace mapper {

#if defined(__linux__)
inline size_t page_size() {
    static const auto size = static_cast<size_t>(sysconf(_SC_PAGESIZE));
    return size;
}

// Leave a page per request and reply in a full window for headers and errors.
inline bool has_space(size_t size) {
    struct statvfs fs {};
    return statvfs("/dev/shm", &fs) == 0 &&
           fs.f_bavail * fs.f_frsize >= size + 2 * GM_MAX_ACTIVE * page_size();
}
#endif

// iceoryx2 writes the loan header before handing out the payload. Check large
// growth before borrowing. Small messages normally share the header page.
inline bool can_borrow(size_t size) {
#if defined(__linux__)
    return size < page_size() || has_space(size);
#else
    return true;
#endif
}

// tmpfs mappings are sparse. Fault writable pages before memcpy or Go marshaling
// so concurrent growth returns an error instead of delivering SIGBUS to a writer.
inline bool prepare_payload(uint8_t* data, size_t size) {
#if defined(__linux__) && defined(MADV_POPULATE_WRITE)
    const auto page = page_size();
    const auto offset = reinterpret_cast<uintptr_t>(data) % page;
    if (size <= page - offset && offset != 0) {
        return true;
    }
    auto* start = reinterpret_cast<void*>(reinterpret_cast<uintptr_t>(data) - offset);
    if (madvise(start, size + offset, MADV_POPULATE_WRITE) == 0) {
        return true;
    }
    if (errno == EINVAL) {
        // Kernels before Linux 5.14 only support the capacity preflight.
        return has_space(size);
    }
    // A failed populate may have consumed the remaining blocks. Discard only
    // whole pages inside this unpublished loan, never adjacent headers.
    const auto skip = (page - offset) % page;
    if (size >= skip + page) {
        madvise(data + skip, (size - skip) / page * page, MADV_REMOVE);
    }
    return false;
#else
    return true;
#endif
}

} // namespace mapper
