#include "service.hpp"

#include <optional>
#include <string>

using namespace mapper;

struct gm_bus {
    Node node;
    iox2::Publisher<ipc, Bytes, uint64_t> tx;
    iox2::Subscriber<ipc, Bytes, uint64_t> rx;
    std::optional<iox2::Sample<ipc, Bytes, uint64_t>> sample;
};

namespace {
auto topic(Node& node, const iox2::ServiceName& id) {
    return node.service_builder(id)
        .publish_subscribe<Bytes>()
        .user_header<uint64_t>()
        .max_nodes(2)
        .max_publishers(1)
        .max_subscribers(1)
        .history_size(0)
        .subscriber_max_borrowed_samples(1)
        .subscriber_max_buffer_size(32)
        .enable_safe_overflow(false)
        .open_or_create();
}
} // namespace

int gm_bus_open(const char* name, int worker, gm_bus** out) try {
    return open_endpoint(name, out, [=](Node& node, const auto&, auto** dest) {
        auto ops = iox2::ServiceName::create((std::string(name) + "_ops").c_str());
        auto replies = iox2::ServiceName::create((std::string(name) + "_replies").c_str());
        if (!ops.has_value() || !replies.has_value()) {
            return GM_INVALID;
        }
        auto outbound = topic(node, worker ? ops.value() : replies.value());
        auto inbound = topic(node, worker ? replies.value() : ops.value());
        if (!outbound.has_value() || !inbound.has_value()) {
            return GM_ERROR;
        }
        auto tx = outbound.value()
                      .publisher_builder()
                      .initial_max_slice_len(1024)
                      .allocation_strategy(iox2::AllocationStrategy::PowerOfTwo)
                      .backpressure_strategy(iox2::BackpressureStrategy::DiscardData)
                      .max_loaned_samples(1)
                      .create();
        auto rx = inbound.value().subscriber_builder().create();
        if (!tx.has_value() || !rx.has_value()) {
            return GM_ERROR;
        }
        *dest =
            new gm_bus{std::move(node), std::move(tx.value()), std::move(rx.value()), std::nullopt};
        return GM_OK;
    });
} catch (...) {
    return GM_ERROR;
}

void gm_bus_close(gm_bus* bus) {
    delete bus;
}

int gm_bus_publish(gm_bus* bus, const uint8_t* data, size_t size) try {
    if (!bus || !data || !size || size > GM_MAX_PAYLOAD) {
        return GM_INVALID;
    }
    if (!loan_budget(size)) {
        return GM_SHM_FULL;
    }
    auto loan = bus->tx.loan_slice_uninit(size);
    if (!loan.has_value()) {
        return GM_ERROR;
    }
    if (!prepare_payload(loan.value().payload_mut().data(), size)) {
        return GM_SHM_FULL;
    }
    auto input = bytes(data, size);
    auto sent = send(loan.value().write_from_slice(input));
    if (!sent.has_value()) {
        return GM_ERROR;
    }
    return sent.value() == 1 ? GM_OK : GM_AGAIN;
} catch (...) {
    return GM_ERROR;
}

int gm_bus_receive(gm_bus* bus, const uint8_t** data, size_t* size) try {
    if (!bus || bus->sample || !data || !size) {
        return GM_INVALID;
    }
    auto received = bus->rx.receive();
    if (!received.has_value()) {
        return GM_ERROR;
    }
    if (!received.value().has_value()) {
        return GM_AGAIN;
    }
    bus->sample.emplace(std::move(received.value().value()));
    auto payload = bus->sample->payload();
    *data = payload.data();
    *size = payload.number_of_bytes();
    return GM_OK;
} catch (...) {
    return GM_ERROR;
}

void gm_bus_release(gm_bus* bus) {
    bus->sample.reset();
}
