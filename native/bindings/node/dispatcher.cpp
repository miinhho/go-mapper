#include "dispatcher.hpp"

#include <algorithm>
#include <chrono>
#include <memory>
#include <utility>

namespace mapper::node {
namespace {

using Pending = std::unique_ptr<gm_pending, decltype(&gm_pending_close)>;

struct Request {
    Call* call;
    Pending pending{nullptr, gm_pending_close};

    bool poll(gm_client* client, int opened, size_t& available) {
        if (call->canceled || opened != GM_OK) {
            call->status = opened;
            return true;
        }
        if (!pending) {
            if (!available) {
                return false;
            }
            gm_pending* handle = nullptr;
            call->status = gm_client_send(client, call->method, call->bytes.data(),
                                          call->bytes.size(), &handle);
            if (call->status == GM_AGAIN) {
                available = 0;
                return false;
            }
            if (call->status != GM_OK) {
                return true;
            }
            pending.reset(handle);
        }

        const uint8_t* bytes = nullptr;
        size_t size = 0;
        call->status = gm_pending_receive(pending.get(), &call->code, &bytes, &size);
        if (call->status == GM_OK) {
            // The response loan ends before we notify JS. Reuse the request allocation.
            call->bytes.clear();
            if (size) {
                call->bytes.assign(bytes, bytes + size);
            }
        }
        if (call->status == GM_AGAIN) {
            --available;
            return false;
        }
        return true;
    }
};

} // namespace

void Dispatcher::start(std::string name, napi_threadsafe_function notify) {
    incoming.reserve(capacity);
    worker = std::thread(&Dispatcher::run, this, std::move(name), notify);
}

void Dispatcher::submit(Call* call) {
    {
        std::lock_guard lock(mutex);
        incoming.push_back(call);
    }
    wake.notify_one();
}

void Dispatcher::stop() {
    {
        std::lock_guard lock(mutex);
        stopping = true;
    }
    wake.notify_one();
}

void Dispatcher::join() {
    stop();
    if (worker.joinable()) {
        worker.join();
    }
}

void Dispatcher::run(const std::string& name, napi_threadsafe_function notify) {
    using namespace std::chrono_literals;
    gm_client* raw = nullptr;
    const int opened = gm_client_open(name.c_str(), &raw);
    std::unique_ptr<gm_client, decltype(&gm_client_close)> client(raw, gm_client_close);
    std::vector<Request> requests;
    requests.reserve(capacity);
    auto delay = 0us;
    for (;;) {
        {
            std::unique_lock lock(mutex);
            auto ready = [&] { return stopping || !incoming.empty(); };
            if (requests.empty()) {
                wake.wait(lock, ready);
            } else if (delay.count()) {
                wake.wait_for(lock, delay, ready);
            }
            if (stopping) {
                break;
            }
            if (!incoming.empty()) {
                delay = 0us;
                for (auto* call : incoming) {
                    requests.push_back({call});
                }
                incoming.clear();
            }
        }

        // Active requests precede queued ones. Account for their loans before
        // sending more, since iceoryx2 checks saturation after copying input.
        size_t available = GM_MAX_ACTIVE;
        bool closing = false;
        auto finished = [&](Request& request) {
            if (closing) {
                return false;
            }
            try {
                if (!request.poll(client.get(), opened, available)) {
                    return false;
                }
            } catch (const std::bad_alloc&) {
                request.call->status = GM_ERROR;
            }
            request.pending.reset();
            auto status =
                napi_call_threadsafe_function(notify, request.call, napi_tsfn_nonblocking);
            closing = status == napi_closing;
            return true;
        };
        auto end = std::remove_if(requests.begin(), requests.end(), finished);
        if (closing) {
            return;
        }
        delay = end != requests.end() ? 0us : std::min(1000us, delay * 2 + 10us);
        requests.erase(end, requests.end());
    }
    napi_release_threadsafe_function(notify, napi_tsfn_release);
}

} // namespace mapper::node
