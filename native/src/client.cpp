#include "service.hpp"

#include <optional>

using namespace mapper;

struct gm_client {
    Node node;
    iox2::Client<ipc, Bytes, uint32_t, Bytes, uint32_t> port;
};

struct gm_pending {
    iox2::PendingResponse<ipc, Bytes, uint32_t, Bytes, uint32_t> pending;
    std::optional<iox2::Response<ipc, Bytes, uint32_t>> response;
};

int gm_client_open(const char* name, gm_client** client) try {
    return open_endpoint(name, client, [](Node& node, const auto& id, auto** out) {
        auto factory = service(node, id).open();
        if (!factory.has_value()) {
            return GM_DISCONNECTED;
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
        *out = new gm_client{std::move(node), std::move(port.value())};
        return GM_OK;
    });
} catch (...) {
    return GM_ERROR;
}

void gm_client_close(gm_client* client) {
    delete client;
}

int gm_client_send(gm_client* client, uint32_t method, const uint8_t* data, size_t size,
                   gm_pending** pending) try {
    if (!pending) {
        return GM_INVALID;
    }
    *pending = nullptr;
    if (!client || (!data && size) || size > GM_MAX_PAYLOAD) {
        return GM_INVALID;
    }

    auto loan = client->port.loan_slice_uninit(size);
    if (!loan.has_value()) {
        return loan.error() == iox2::LoanError::ExceedsMaxLoanedSamples ? GM_AGAIN : GM_ERROR;
    }
    loan.value().user_header_mut() = method;
    auto input = bytes(data, size);
    auto sent = send(loan.value().write_from_slice(input));
    if (!sent.has_value()) {
        return sent.error() == iox2::RequestSendError::ExceedsMaxActiveRequests ? GM_AGAIN
                                                                                : GM_ERROR;
    }
    if (!sent.value().number_of_server_connections()) {
        return GM_DISCONNECTED;
    }

    *pending = new gm_pending{std::move(sent.value()), std::nullopt};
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

    auto& response = pending->response.emplace(std::move(received.value().value()));
    auto payload = response.payload();
    if (payload.number_of_bytes() > GM_MAX_PAYLOAD) {
        return GM_ERROR;
    }

    *code = response.user_header();
    *data = payload.data();
    *size = payload.number_of_bytes();
    return GM_OK;
} catch (...) {
    return GM_ERROR;
}

void gm_pending_close(gm_pending* pending) {
    delete pending;
}
