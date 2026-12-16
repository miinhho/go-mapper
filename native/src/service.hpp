#pragma once

#include "capacity.hpp"
#include "iox2/iceoryx2.hpp"

#include <filesystem>
#include <utility>

namespace mapper {

constexpr auto ipc = iox2::ServiceType::Ipc;
using Bytes = iox2::bb::Slice<uint8_t>;
using Node = iox2::Node<ipc>;

// Request and response headers carry the method and status respectively.
// iceoryx2 owns request correlation and the lifetime of each payload.
inline auto service(Node& node, const iox2::ServiceName& name, size_t limit) {
    return node.service_builder(name)
        .request_response<Bytes, Bytes>()
        .request_user_header<uint64_t>()
        .response_user_header<uint32_t>()
        .max_nodes(2)
        .max_clients(1)
        .max_servers(1)
        .max_active_requests_per_client(limit)
        .max_response_buffer_size(1)
        .max_borrowed_responses_per_pending_response(1)
        .max_loaned_requests(1)
        .enable_fire_and_forget_requests(false)
        .enable_safe_overflow_for_requests(false)
        .enable_safe_overflow_for_responses(false);
}

template <typename Endpoint, typename Open>
int open_endpoint(const char* name, Endpoint** out, Open open) {
    if (!out) {
        return GM_INVALID;
    }
    *out = nullptr;
    if (!name || !*name) {
        return GM_INVALID;
    }

    auto id = iox2::ServiceName::create(name);
    if (!id.has_value()) {
        return GM_INVALID;
    }

#if defined(__linux__)
    // Even a zero-byte message needs writable service metadata.
    if (!available_bytes()) {
        return GM_SHM_FULL;
    }
#endif

    // A fresh host may not have the management directory. Use the library's
    // platform default and avoid inheriting configuration from the app's cwd.
    iox2::Config config;
    std::filesystem::create_directories(config.global().root_path());
    auto node = iox2::NodeBuilder()
                    .config(config)
                    .signal_handling_mode(iox2::SignalHandlingMode::Disabled)
                    .create<ipc>();
    if (!node.has_value()) {
        return GM_ERROR;
    }
    return open(node.value(), id.value(), out);
}

// The native slice copy requires a non-null pointer even for empty protobuf messages.
inline auto bytes(const uint8_t* data, size_t size) {
    static constexpr uint8_t empty = 0;
    return iox2::bb::ImmutableSlice<uint8_t>(size ? data : &empty, size);
}

} // namespace mapper
