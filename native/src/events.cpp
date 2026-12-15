#include "events.hpp"

#include <optional>
#include <string>

namespace mapper {
namespace {

// Either endpoint can start first. Each direction has exactly one listener.
std::optional<iox2::PortFactoryEvent<ipc>> channel(Node& node, const std::string& name) {
    auto id = iox2::ServiceName::create(name.c_str());
    if (!id.has_value()) {
        return std::nullopt;
    }
    auto result = node.service_builder(id.value())
                      .event()
                      .max_nodes(2)
                      .max_listeners(1)
                      .max_notifiers(2)
                      .event_id_max_value(GM_MAX_ACTIVE)
                      .open_or_create();
    if (!result.has_value()) {
        return std::nullopt;
    }
    return std::move(result.value());
}

} // namespace

Events::Events(Listener listener, Notifier local, Notifier peer, iox2::WaitSet<ipc> waitset,
               iox2::WaitSetGuard<ipc> attachment)
    : listener(std::move(listener)), local(std::move(local)), peer(std::move(peer)),
      waitset(std::move(waitset)), attachment(std::move(attachment)) {}

std::unique_ptr<Events> Events::open(Node& node, const char* name, bool server) {
    auto requests = channel(node, std::string(name) + "/requests");
    auto replies = channel(node, std::string(name) + "/replies");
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
    // A Go preemption signal can interrupt the wait without delivering an event.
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

    auto result = listener.try_wait([this](iox2::EventActivation activation) {
        const auto id = activation.id().as_value();
        if (id && id < generations.size()) {
            ++generations[id];
        }
    });
    if (!result.has_value()) {
        return result.error() == iox2::ListenerWaitError::InterruptSignal ? GM_AGAIN : GM_ERROR;
    }
    return result.value() > 0 ? GM_OK : GM_AGAIN;
}

void Events::wake() {
    // The C binding uses ipc_threadsafe. Serialize concurrent local producers
    // independently of the thread blocked in the WaitSet.
    std::lock_guard lock(local_mutex);
    (void)local.notify();
}

void Events::notify_peer(size_t id) {
    // The data is already published. A missed hint must never cause a retry
    // of the send itself. Both endpoints recheck their queues on timeout.
    (void)peer.notify_with_custom_event_id(iox2::EventId(id));
}

} // namespace mapper
