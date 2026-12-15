#include "capacity.hpp"
#include "events.hpp"
#include "go_mapper/trace.hpp"

#include <algorithm>
#include <optional>

using namespace mapper;

struct gm_client {
    Node node;
    std::unique_ptr<Events> events;
    iox2::PortFactoryRequestResponse<ipc, Bytes, uint64_t, Bytes, uint32_t> factory;
    iox2::Client<ipc, Bytes, uint64_t, Bytes, uint32_t> port;
    std::array<bool, GM_MAX_ACTIVE> reserved{};
};

struct gm_pending {
    iox2::PendingResponse<ipc, Bytes, uint64_t, Bytes, uint32_t> pending;
    std::optional<iox2::Response<ipc, Bytes, uint32_t>> response;
    Events& events;
    bool& reserved;
};

int gm_client_open(const char* name, gm_client** client) try {
    return open_endpoint(name, client, [name](Node& node, const auto& id, auto** out) {
        auto factory = service(node, id).open_or_create();
        if (!factory.has_value()) {
            return GM_ERROR;
        }

        auto events = Events::open(node, name, false);
        if (!events) {
            return GM_ERROR;
        }
        auto port = factory.value()
                        .client_builder()
                        .initial_max_slice_len(1024)
                        .allocation_strategy(iox2::AllocationStrategy::PowerOfTwo)
                        .backpressure_strategy(iox2::BackpressureStrategy::DiscardData)
                        .create();
        if (!port.has_value()) {
            return GM_ERROR;
        }
        *out = new gm_client{std::move(node), std::move(events), std::move(factory.value()),
                             std::move(port.value())};
        return GM_OK;
    });
} catch (...) {
    return GM_ERROR;
}

void gm_client_close(gm_client* client) {
    delete client;
}

int gm_client_wait(gm_client* client, uint32_t timeout_ms) try {
    return client ? client->events->wait(timeout_ms) : GM_INVALID;
} catch (...) {
    return GM_ERROR;
}

int gm_client_descriptor(const gm_client* client) {
    return client ? client->events->descriptor() : -1;
}

void gm_client_wake(gm_client* client) {
    if (client) {
        client->events->wake();
    }
}

int gm_client_send(gm_client* client, uint64_t method, const uint8_t* data, size_t size,
                   gm_pending** pending) try {
    if (!pending) {
        return GM_INVALID;
    }
    *pending = nullptr;
    if (!client || method > GM_CONNECT || (!data && size) || size > GM_MAX_PAYLOAD) {
        return GM_INVALID;
    }

    auto& slots = client->reserved;
    auto slot = std::find(slots.begin(), slots.end(), false);
    if (slot == slots.end()) {
        return GM_AGAIN;
    }
    GM_MARK(submit, method);
    const auto budget = loan_budget(size);
    if (size && !budget) {
        return GM_SHM_FULL;
    }
    auto loan = client->port.loan_slice_uninit(size);
    if (!loan.has_value()) {
        return loan.error() == iox2::LoanError::ExceedsMaxLoanedSamples ? GM_AGAIN : GM_ERROR;
    }
    if (size && !prepare_payload(loan.value().payload_mut().data(), size)) {
        return GM_SHM_FULL;
    }
    const uint64_t id = slot - slots.begin() + 1;
    loan.value().user_header_mut() = method == GM_CONNECT ? method : method | (id << release_shift);
    auto input = bytes(data, size);
    GM_MARK(publish, method);
    auto sent = send(loan.value().write_from_slice(input));
    if (!sent.has_value()) {
        return sent.error() == iox2::RequestSendError::ExceedsMaxActiveRequests ? GM_AGAIN
                                                                                : GM_ERROR;
    }
    if (!sent.value().number_of_server_connections()) {
        // Zero recipients can also mean the server queue still holds canceled
        // requests. Only a missing server disconnects an established session.
        if (method == GM_CONNECT || client->factory.dynamic_config().number_of_servers()) {
            return GM_AGAIN;
        }
        return GM_DISCONNECTED;
    }

    *pending = new gm_pending{std::move(sent.value()), std::nullopt, *client->events, *slot};
    *slot = true;
    client->events->notify_peer();
    return GM_OK;
} catch (...) {
    return GM_ERROR;
}

int gm_pending_receive(gm_pending* pending, uint32_t* code, const uint8_t** data,
                       size_t* size) try {
    if (!pending || pending->response || !code || !data || !size) {
        return GM_INVALID;
    }

    // Read connectivity first. A server may close its handle immediately after sending.
    const bool connected = pending->pending.is_connected();
    auto received = pending->pending.receive();
    if (!received.has_value()) {
        return GM_ERROR;
    }
    if (!received.value().has_value()) {
        return connected ? GM_AGAIN : GM_DISCONNECTED;
    }

    GM_MARK(receive, pending->pending.user_header());
    auto& response = pending->response.emplace(std::move(received.value().value()));
    auto payload = response.payload();
    if (payload.number_of_bytes() > GM_MAX_PAYLOAD) {
        return GM_ERROR;
    }

    *code = response.user_header();
    if (*code == GM_REPLY_SHM_FULL) {
        return GM_SHM_FULL;
    }
    *data = payload.data();
    *size = payload.number_of_bytes();
    return GM_OK;
} catch (...) {
    return GM_ERROR;
}

int gm_pending_release(gm_pending* pending) {
    if (!pending || !pending->response || pending->response->user_header() != GM_REPLY_ITEM) {
        return GM_INVALID;
    }
    pending->response.reset();
    pending->events.notify_peer(release_id(pending->pending.user_header()));
    return GM_OK;
}

void gm_pending_close(gm_pending* pending) {
    if (!pending) {
        return;
    }
    auto* canceled = !pending->response || pending->response->user_header() == GM_REPLY_ITEM
                         ? &pending->events
                         : nullptr;
    if (canceled) {
        // A closed iceoryx2 channel can still hold its queued payload until reuse.
        pending->response.reset();
        (void)pending->pending.receive();
    }
    pending->reserved = false;
    delete pending;
    if (canceled) {
        canceled->notify_peer();
    }
}
