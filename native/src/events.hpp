#pragma once

#include "service.hpp"

#include <array>
#include <memory>
#include <mutex>

namespace mapper {

// Bits 0..31 select the method and bit 32 marks GM_CONNECT. The remaining
// bits identify a release notification for the lifetime of a pending call.
constexpr unsigned release_shift = 33;
inline size_t release_id(uint64_t header) {
    return static_cast<size_t>(header >> release_shift);
}

// One event service per direction. New requests and cancellations wake the
// server, replies and dropped requests wake the client. Local submissions and
// shutdown share the inbound listener without touching the peer notifier.
class Events {
  public:
    static std::unique_ptr<Events> open(Node& node, const char* name, bool server);
    int wait(uint32_t timeout_ms);
    void wake();
    void notify_peer(size_t id = 0);
    uint64_t releases(size_t id) const {
        return generations[id];
    }
    int descriptor() const {
        return listener.file_descriptor().unsafe_native_handle();
    }

  private:
    using Notifier = iox2::Notifier<ipc>;
    using Listener = iox2::Listener<ipc>;

    Events(Listener listener, Notifier local, Notifier peer, iox2::WaitSet<ipc> waitset,
           iox2::WaitSetGuard<ipc> attachment);

    Listener listener;
    Notifier local;
    Notifier peer;
    iox2::WaitSet<ipc> waitset;
    iox2::WaitSetGuard<ipc> attachment;
    std::mutex local_mutex;
    std::array<uint64_t, GM_MAX_ACTIVE + 1> generations{};
};

} // namespace mapper
