#include "capacity.hpp"
#include "events.hpp"
#include "go_mapper/trace.hpp"

#include <chrono>
#include <cstring>
#include <optional>

using namespace mapper;

struct gm_server {
    Node node;
    std::unique_ptr<Events> events;
    iox2::Server<ipc, Bytes, uint64_t, Bytes, uint32_t> port;
};

struct gm_request {
    iox2::ActiveRequest<ipc, Bytes, uint64_t, Bytes, uint32_t> active;
    Events& events;
    std::optional<iox2::ResponseMutUninit<ipc, Bytes, uint32_t>> loan;
    size_t hint = 0;
    bool finished = false;

    // One item fills the receiver queue. Suppress new loans until the
    // reader releases it. A lost hint only delays a retry, and a stale
    // one is harmless because the send still checks queue capacity.
    using Clock = std::chrono::steady_clock;
    struct Blocked {
        uint64_t generation;
        Clock::time_point retry;
    };
    std::optional<Blocked> blocked;

    bool waiting_for_reader() const {
        return blocked && blocked->generation == events.releases(hint) &&
               Clock::now() < blocked->retry;
    }

    void pause() {
        blocked = Blocked{events.releases(hint), Clock::now() + std::chrono::milliseconds(200)};
    }
};

int gm_server_open(const char* name, gm_server** server) try {
    return open_endpoint(name, server, [name](Node& node, const auto& id, auto** out) {
        auto factory = service(node, id).open_or_create();
        if (!factory.has_value()) {
            return GM_ERROR;
        }

        // The server retains the callback. Never block the dispatcher on a slow reader.
        static iox2::BackpressureHandler on_full{[](const iox2::BackpressureInfo&) {
            return iox2::BackpressureAction::DiscardDataAndFail;
        }};
        auto port = factory.value()
                        .server_builder()
                        .initial_max_slice_len(1024)
                        .allocation_strategy(iox2::AllocationStrategy::PowerOfTwo)
                        .set_backpressure_handler(&on_full)
                        .max_loaned_responses_per_request(1)
                        .create();
        if (!port.has_value()) {
            return GM_ERROR;
        }
        auto events = Events::open(node, name, true);
        if (!events) {
            return GM_ERROR;
        }
        events->notify_peer();
        *out = new gm_server{std::move(node), std::move(events), std::move(port.value())};
        return GM_OK;
    });
} catch (...) {
    return GM_ERROR;
}

void gm_server_close(gm_server* server) {
    delete server;
}

int gm_server_wait(gm_server* server, uint32_t timeout_ms) try {
    return server ? server->events->wait(timeout_ms) : GM_INVALID;
} catch (...) {
    return GM_ERROR;
}

void gm_server_wake(gm_server* server) {
    if (server) {
        server->events->wake();
    }
}

int gm_server_receive(gm_server* server, gm_request** request, uint32_t* method,
                      const uint8_t** data, size_t* size) try {
    if (!request) {
        return GM_INVALID;
    }
    *request = nullptr;
    if (!server || !method || !data || !size) {
        return GM_INVALID;
    }

    auto received = server->port.receive();
    if (!received.has_value()) {
        return received.error() == iox2::ReceiveError::ExceedsMaxBorrows ? GM_AGAIN : GM_ERROR;
    }
    if (!received.value().has_value()) {
        return GM_AGAIN;
    }

    auto& active = received.value().value();
    GM_MARK(accept, active.user_header());
    auto payload = active.payload();
    if (payload.number_of_bytes() > GM_MAX_PAYLOAD) {
        return GM_ERROR;
    }
    // Only the native receive loop handles the startup round trip.
    if (active.user_header() == GM_CONNECT) {
        gm_request handshake{std::move(active), *server->events, std::nullopt};
        const int status = gm_request_respond(&handshake, 0, nullptr, 0);
        return status == GM_OK || status == GM_DISCONNECTED ? GM_AGAIN : status;
    }
    const auto hint = release_id(active.user_header());
    if (!hint || hint > GM_MAX_ACTIVE) {
        return GM_ERROR;
    }
    *method = static_cast<uint32_t>(active.user_header());
    *data = payload.data();
    *size = payload.number_of_bytes();
    *request = new gm_request{std::move(active), *server->events, std::nullopt, hint};
    return GM_OK;
} catch (...) {
    return GM_ERROR;
}

int gm_request_status(gm_request* request) try {
    if (!request || request->finished) {
        return GM_INVALID;
    }
    return request->active.is_connected() ? GM_OK : GM_DISCONNECTED;
} catch (...) {
    return GM_ERROR;
}

int gm_request_loan(gm_request* request, size_t size, uint8_t** data) try {
    if (!data) {
        return GM_INVALID;
    }
    *data = nullptr;
    if (!request || request->loan || size > GM_MAX_PAYLOAD) {
        return GM_INVALID;
    }
    const int status = gm_request_status(request);
    if (status != GM_OK) {
        return status;
    }

    if (request->waiting_for_reader()) {
        return GM_AGAIN;
    }
    request->blocked.reset();
    const auto budget = loan_budget(size);
    if (size && !budget) {
        return GM_SHM_FULL;
    }
    auto loan = request->active.loan_slice_uninit(size);
    if (!loan.has_value()) {
        return GM_ERROR;
    }
    if (size && !prepare_payload(loan.value().payload_mut().data(), size)) {
        return GM_SHM_FULL;
    }
    auto& response = request->loan.emplace(std::move(loan.value()));
    if (size) {
        *data = response.payload_mut().data();
    }
    return GM_OK;
} catch (...) {
    return GM_ERROR;
}

int gm_request_commit(gm_request* request, uint32_t code) try {
    if (!request || !request->loan) {
        return GM_INVALID;
    }
    auto response = std::move(*request->loan);
    request->loan.reset();
    const int status = gm_request_status(request);
    if (status != GM_OK) {
        return status;
    }
    response.user_header_mut() = code;
    GM_MARK(reply, request->active.user_header());
    auto sent = send(assume_init(std::move(response)));
    if (!sent.has_value()) {
        if (sent.error() != iox2::SendError::UnableToDeliver) {
            return GM_ERROR;
        }
        request->pause();
        return GM_AGAIN;
    }
    request->finished = code != GM_REPLY_ITEM;
    if (!request->finished) {
        request->pause();
    }
    request->events.notify_peer();
    return GM_OK;
} catch (...) {
    return GM_ERROR;
}

int gm_request_respond(gm_request* request, uint32_t code, const uint8_t* data, size_t size) {
    if (!request || (!data && size) || size > GM_MAX_PAYLOAD) {
        return GM_INVALID;
    }
    request->loan.reset();
    uint8_t* output = nullptr;
    const int status = gm_request_loan(request, size, &output);
    if (status != GM_OK) {
        return status;
    }
    if (size) {
        std::memcpy(output, data, size);
    }
    return gm_request_commit(request, code);
}

void gm_request_close(gm_request* request) {
    auto* dropped = request && !request->finished ? &request->events : nullptr;
    delete request;
    if (dropped) {
        dropped->notify_peer();
    }
}
