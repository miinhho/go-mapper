#pragma once

#include "service.hpp"

#include <memory>
#include <mutex>

namespace mapper {

// One event service per direction. New requests and cancellations wake the
// server, replies and dropped requests wake the client. Local submissions and
// shutdown share the inbound listener without touching the peer notifier.
class Events {
  public:
    static std::unique_ptr<Events> open(Node& node, const char* name, bool server);
    int wait(uint32_t timeout_ms);
    void wake();
    void notify_peer();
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
};

} // namespace mapper
