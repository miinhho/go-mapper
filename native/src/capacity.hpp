#pragma once

#include "go_mapper/ipc.h"

#if defined(__linux__)
#include <algorithm>
#include <cerrno>
#include <sys/mman.h>
#include <sys/statvfs.h>
#include <unistd.h>
#include <vector>
#endif

namespace mapper {

#if defined(__linux__)
inline size_t page_size() {
    static const auto size = static_cast<size_t>(sysconf(_SC_PAGESIZE));
    return size;
}

// Leave a page per request and reply in a full window for headers and errors.
// This snapshot is a preflight, not a reservation against concurrent writers.
inline size_t available_bytes() {
    struct statvfs fs {};
    if (statvfs("/dev/shm", &fs) != 0) {
        return 0;
    }
    const auto free = fs.f_bavail * fs.f_frsize;
    const auto reserve = 2 * GM_MAX_ACTIVE * page_size();
    return free > reserve ? free - reserve : 0;
}

// An iceoryx2 pool can return an already backed slot. Inspect residency only
// under pressure, when charging the full payload would reject a reusable loan.
inline bool fits(void* start, size_t length, size_t available) {
    const auto pages = (length + page_size() - 1) / page_size();
    if (pages <= available / page_size()) {
        return true;
    }
    std::vector<unsigned char> residency(pages);
    if (mincore(start, length, residency.data()) != 0) {
        return false;
    }
    const size_t missing = std::count_if(residency.begin(), residency.end(),
                                         [](unsigned char flags) { return !(flags & 1); });
    return missing <= available / page_size();
}
#endif

// iceoryx2 writes the loan header before handing out the payload.
inline size_t loan_budget(size_t size) {
#if defined(__linux__)
    if (size >= page_size()) {
        return available_bytes();
    }
#endif
    return size;
}

// Fault writable tmpfs pages before memcpy or Go marshaling. Concurrent
// growth can still exhaust the mount after the free-space check.
inline bool prepare_payload(uint8_t* data, size_t size, size_t budget) {
#if defined(__linux__)
    const auto page = page_size();
    const auto offset = reinterpret_cast<uintptr_t>(data) % page;
    if (size <= page - offset && offset != 0) {
        return true;
    }
    auto* start = reinterpret_cast<void*>(reinterpret_cast<uintptr_t>(data) - offset);
    // A sub-page message can still cross a boundary. Its loan skipped
    // the preflight, so check the actual span even on older kernels.
    if (size < page) {
        budget = available_bytes();
    }
    if (!fits(start, size + offset, budget)) {
        return false;
    }
#if defined(MADV_POPULATE_WRITE)
    if (madvise(start, size + offset, MADV_POPULATE_WRITE) == 0 || errno == EINVAL) {
        // Linux before 5.14 reports EINVAL and only supports the preflight.
        return true;
    }
    // Failed population can consume the last blocks. Release only whole
    // pages inside this unpublished loan, never adjacent headers.
    const auto skip = (page - offset) % page;
    if (size >= skip + page) {
        madvise(data + skip, (size - skip) / page * page, MADV_REMOVE);
    }
    return false;
#endif
#endif
    return true;
}

} // namespace mapper
