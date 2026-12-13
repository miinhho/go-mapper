#include "service.hpp"

using namespace mapper;

struct gm_server {
    Node node;
    iox2::Server<ipc, Bytes, uint32_t, Bytes, uint32_t> port;
};

struct gm_request {
    iox2::ActiveRequest<ipc, Bytes, uint32_t, Bytes, uint32_t> active;
    bool responded = false;
};

int gm_server_open(const char* name, gm_server** server) try {
    return open_endpoint(name, server, [](Node& node, const auto& id, auto** out) {
        auto factory = service(node, id).create();
        if (!factory.has_value()) {
            return GM_ERROR;
        }

        auto port = factory.value()
                        .server_builder()
                        .initial_max_slice_len(1024)
                        .allocation_strategy(iox2::AllocationStrategy::PowerOfTwo)
                        .backpressure_strategy(iox2::BackpressureStrategy::DiscardData)
                        .max_loaned_responses_per_request(1)
                        .create();
        if (!port.has_value()) {
            return GM_ERROR;
        }
        *out = new gm_server{std::move(node), std::move(port.value())};
        return GM_OK;
    });
} catch (...) {
    return GM_ERROR;
}

void gm_server_close(gm_server* server) {
    delete server;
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
    auto payload = active.payload();
    if (payload.number_of_bytes() > GM_MAX_PAYLOAD) {
        return GM_ERROR;
    }
    *method = active.user_header();
    *data = payload.data();
    *size = payload.number_of_bytes();
    *request = new gm_request{std::move(active)};
    return GM_OK;
} catch (...) {
    return GM_ERROR;
}

int gm_request_status(gm_request* request) try {
    if (!request || request->responded) {
        return GM_INVALID;
    }
    return request->active.is_connected() ? GM_OK : GM_DISCONNECTED;
} catch (...) {
    return GM_ERROR;
}

int gm_request_respond(gm_request* request, uint32_t code, const uint8_t* data, size_t size) try {
    if ((!data && size) || size > GM_MAX_PAYLOAD) {
        return GM_INVALID;
    }
    const int status = gm_request_status(request);
    if (status != GM_OK) {
        return status;
    }

    auto loan = request->active.loan_slice_uninit(size);
    if (!loan.has_value()) {
        return GM_ERROR;
    }
    loan.value().user_header_mut() = code;
    auto input = bytes(data, size);
    auto sent = send(loan.value().write_from_slice(input));
    request->responded = sent.has_value();
    return request->responded ? GM_OK : GM_ERROR;
} catch (...) {
    return GM_ERROR;
}

void gm_request_close(gm_request* request) {
    delete request;
}
