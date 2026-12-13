#include "events.hpp"

#include <optional>
#include <string>

namespace mapper {
namespace {

// The server creates both services before publishing readiness. An unattached
// client must never leave a freshly created service behind.
std::optional<iox2::PortFactoryEvent<ipc>> channel(Node& node, const std::string& name,
                                                   bool server) {
    auto id = iox2::ServiceName::create(name.c_str());
    if (!id.has_value()) {
        return std::nullopt;
    }
    auto builder = node.service_builder(id.value()).event();
    if (server) {
        auto result = std::move(builder).max_nodes(2).max_listeners(1).max_notifiers(2).create();
        if (result.has_value()) {
            return std::move(result.value());
        }
    } else {
        auto result = std::move(builder).open();
        if (result.has_value()) {
            return std::move(result.value());
        }
    }
    return std::nullopt;
}

} // namespace

Events::Events(Listener listener, Notifier local, Notifier peer, iox2::WaitSet<ipc> waitset,
               iox2::WaitSetGuard<ipc> attachment)
    : listener(std::move(listener)), local(std::move(local)), peer(std::move(peer)),
      waitset(std::move(waitset)), attachment(std::move(attachment)) {}

std::unique_ptr<Events> Events::open(Node& node, const char* name, bool server) {
    auto requests = channel(node, std::string(name) + "/requests", server);
    auto replies = channel(node, std::string(name) + "/replies", server);
    if (!requests || !replies) {
        return nullptr;
    }

    auto& inbound = server ? *requests : *replies;
    auto& outbound = server ? *replies : *requests;
    auto listener = inbound.listener_builder().create();
    auto local = inbound.notifier_builder().create();
    auto peer = outbound.notifier_builder().create();
    if (!listener.has_value() || !local.has_value() || !peer.has_value()) {
        return nullptr;
    }
    auto waitset = iox2::WaitSetBuilder()
                       .signal_handling_mode(iox2::SignalHandlingMode::Disabled)
                       .create<ipc>();
    if (!waitset.has_value()) {
        return nullptr;
    }
    auto attachment = waitset.value().attach_notification(listener.value());
    if (!attachment.has_value()) {
        return nullptr;
    }
    return std::unique_ptr<Events>(new Events(std::move(listener.value()), std::move(local.value()),
                                              std::move(peer.value()), std::move(waitset.value()),
                                              std::move(attachment.value())));
}

int Events::wait(uint32_t timeout_ms) {
    // A timed listener receive in iceoryx2 0.9.2 collapses EINTR (including
    // Go's preemption signal) into InternalFailure. WaitSet preserves Interrupt.
    if (timeout_ms) {
        bool ready = false;
        auto result = waitset.wait_and_process_once_with_timeout(
            [&](const iox2::WaitSetAttachmentId<ipc>&) {
                ready = true;
                return iox2::CallbackProgression::Continue;
            },
            iox2::bb::Duration::from_millis(timeout_ms));
        if (!result.has_value()) {
            return GM_ERROR;
        }
        if (!ready) {
            return GM_AGAIN;
        }
    }

    bool received = false;
    auto result = listener.try_wait_all([&](iox2::EventId) { received = true; });
    if (!result.has_value()) {
        return result.error() == iox2::ListenerWaitError::InterruptSignal ? GM_AGAIN : GM_ERROR;
    }
    return received ? GM_OK : GM_AGAIN;
}

void Events::wake() {
    // The C binding uses ipc_threadsafe. Serialize concurrent local producers
    // independently of the thread blocked in the WaitSet.
    std::lock_guard lock(local_mutex);
    (void)local.notify();
}

void Events::notify_peer() {
    // The data is already published. A missed hint must never cause a retry
    // of the send itself. Both endpoints recheck their queues on timeout.
    (void)peer.notify();
}

} // namespace mapper
