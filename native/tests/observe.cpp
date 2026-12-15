#include "iox2/iceoryx2.hpp"

#include <iostream>
#include <string>

// Listing must not join a service or create a node, which can trigger cleanup.
int main() {
    using namespace iox2;
    constexpr auto ipc = ServiceType::Ipc;
    set_log_level_from_env_or(LogLevel::Error);
    auto config = Config::global_config();
    Service<ipc>::list(config, [](const auto& service) {
        const auto& details = service.static_details;
        if (details.messaging_pattern() == MessagingPattern::RequestResponse &&
            std::string(details.name()).rfind("gomapper-probe-", 0) == 0) {
            std::cout << "service " << details.name() << '\n';
        }
        return CallbackProgression::Continue;
    }).value();
    Node<ipc>::list(config, [](auto node) {
        const auto& id = node.node_id();
        auto pid = id.template pid<ServiceType::Ipc>();
        if (pid.has_value()) {
            const char* state = "unknown";
            node.alive([&](auto&) { state = "alive"; });
            node.dead([&](auto&) { state = "dead"; });
            std::cout << state << ' ' << pid.value() << ' ' << id.value_high() << ':'
                      << id.value_low() << '\n';
        }
        return CallbackProgression::Continue;
    }).value();
}
