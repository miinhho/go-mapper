#include "dispatcher.hpp"
#include "go_mapper/trace.hpp"

#include <algorithm>
#include <cstring>
#include <memory>
#include <utility>

namespace mapper::node {
namespace {

using Pending = std::unique_ptr<gm_pending, decltype(&gm_pending_close)>;

struct Request {
    Call* call;
    Pending pending{nullptr, gm_pending_close};
    const uint8_t* reply = nullptr;
    size_t size = 0;

    bool poll(gm_client* client, int opened, size_t& available) {
        if (call->canceled) {
            return true;
        }
        if (opened != GM_OK) {
            call->status = opened;
            return true;
        }
        if (call->status != GM_OK && call->status != GM_AGAIN) {
            return true;
        }
        if (!pending) {
            if (!available) {
                return false;
            }
            gm_pending* handle = nullptr;
            call->status =
                gm_client_send(client, call->method, call->bytes.get(), call->size, &handle);
            if (call->status == GM_AGAIN) {
                available = 0;
                return false;
            }
            if (call->status != GM_OK) {
                return true;
            }
            call->bytes.reset();
            call->size = 0;
            pending.reset(handle);
        }

        call->status = gm_pending_receive(pending.get(), &call->code, &reply, &size);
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

// Holding the lock keeps the borrowed wait target alive until wake returns.
void Dispatcher::interrupt_locked() {
    if (waiting) {
        gm_client_wake(waiting);
    } else {
        wake.notify_one();
    }
}

void Dispatcher::submit(Call* call) {
    std::lock_guard lock(mutex);
    // Only use already provisioned slices on the JS thread. Opening, growing
    // the segment and all receive work stay on the background thread.
    if (idle && incoming.empty() && call->size <= GM_INITIAL_REQUEST_BYTES) {
        gm_pending* handle = nullptr;
        call->status = gm_client_send(idle, call->method, call->bytes.get(), call->size, &handle);
        submitted.reset(handle);
        idle = nullptr;
    }
    incoming.push_back(call);
    interrupt_locked();
}

void Dispatcher::cancel(Call& call) {
    std::lock_guard lock(mutex);
    call.canceled = true;
    canceled = true;
    interrupt_locked();
}

bool Dispatcher::copy_reply(Call& call, const uint8_t* data, size_t size) {
    if (!size) {
        return true;
    }

    // Hold the loan on the dispatch thread until Node consumes earlier copies.
    // Shutdown must be able to interrupt this wait even during env teardown.
    {
        std::unique_lock lock(mutex);
        wake.wait(lock, [&] {
            return stopping || call.canceled || !reply_bytes || fits_budget(reply_bytes, size);
        });
        if (stopping) {
            return false;
        }
        if (call.canceled) {
            return true;
        }
        reply_bytes += size;
    }

    call.bytes.reset(new (std::nothrow) uint8_t[size]);
    if (!call.bytes) {
        delivered(size);
        call.status = GM_ERROR;
        return true;
    }
    std::memcpy(call.bytes.get(), data, size);
    call.size = size;
    return true;
}

void Dispatcher::delivered(size_t size) {
    {
        std::lock_guard lock(mutex);
        reply_bytes -= size;
    }
    wake.notify_one();
}

void Dispatcher::stop() {
    std::lock_guard lock(mutex);
    stopping = true;
    interrupt_locked();
}

void Dispatcher::join() {
    stop();
    if (worker.joinable()) {
        worker.join();
    }
}

void Dispatcher::run(const std::string& name, napi_threadsafe_function notify) {
    int opened = GM_OK;
    std::unique_ptr<gm_client, decltype(&gm_client_close)> client(nullptr, gm_client_close);
    std::vector<Request> requests;
    requests.reserve(capacity);
    bool wait_for_reply = false;
    for (;;) {
        bool scan_backlog;
        {
            std::unique_lock lock(mutex);
            auto ready = [&] { return stopping || !incoming.empty(); };
            if (requests.empty()) {
                idle = opened == GM_OK ? client.get() : nullptr;
                wake.wait(lock, ready);
                idle = nullptr;
            } else if (wait_for_reply && !ready() && !canceled) {
                // Only outstanding loans need a timeout, to recover after a
                // missed notification or an abrupt server exit.
                waiting = client.get();
                lock.unlock();
                const auto status = gm_client_wait(client.get(), 100);
                lock.lock();
                waiting = nullptr;
                if (status != GM_OK && status != GM_AGAIN) {
                    opened = status;
                }
            }
            if (stopping) {
                submitted.reset();
                break;
            }
            scan_backlog = std::exchange(canceled, false) || opened != GM_OK;
            for (auto* call : incoming) {
                requests.push_back({call});
                if (submitted) {
                    requests.back().pending = std::move(submitted);
                    call->bytes.reset();
                    call->size = 0;
                }
            }
            incoming.clear();
        }

        // A worker can stop after readiness without ever receiving a call.
        // Avoid advertising a transient sender while the server tears down.
        if (!client && opened == GM_OK) {
            gm_client* raw = nullptr;
            opened = gm_client_open(name.c_str(), &raw);
            client.reset(raw);
            scan_backlog = true;
        }

        // Active requests precede queued ones. Account for their loans before
        // sending more, since iceoryx2 checks saturation after copying input.
        size_t available = GM_MAX_ACTIVE;
        bool closing = false;
        auto finished = [&](Request& request) {
            if (closing) {
                return false;
            }
            if (!request.poll(client.get(), opened, available)) {
                return false;
            }
            if (request.call->status == GM_OK &&
                !copy_reply(*request.call, request.reply, request.size)) {
                return false;
            }
            request.pending.reset();
            GM_MARK(notify);
            auto status =
                napi_call_threadsafe_function(notify, request.call, napi_tsfn_nonblocking);
            closing = status == napi_closing;
            return true;
        };
        // Unsent calls cannot complete until a loan is freed, unless canceled.
        const auto limit =
            scan_backlog ? requests.size() : std::min<size_t>(requests.size(), GM_MAX_ACTIVE);
        auto last = requests.begin() + limit;
        auto end = std::remove_if(requests.begin(), last, finished);
        if (closing) {
            return;
        }
        wait_for_reply = end == last || last == requests.end();
        requests.erase(end, last);
    }
    napi_release_threadsafe_function(notify, napi_tsfn_release);
}

} // namespace mapper::node
