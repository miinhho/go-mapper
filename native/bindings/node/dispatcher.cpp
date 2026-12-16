#include "dispatcher.hpp"
#include <memory>
#include <stdexcept>
#ifdef _WIN32
#include <atomic>
#include <system_error>
#include <thread>
#endif

namespace mapper::node {

// uv_close completes on a later loop turn. Keep the addon loaded until
// both callbacks finish, even if the JS session has already been destroyed.
struct Dispatcher::Handles {
    Dispatcher* dispatcher;
    napi_async_cleanup_hook_handle hook = nullptr;
    uv_timer_t timer{};
    bool watching = false;
#ifdef _WIN32
    uv_async_t signal{};
    std::thread waiter;
    std::atomic<bool> stopping{false};
    std::atomic<int> status{0};
    gm_client* client = nullptr;
#else
    uv_poll_t poll{};
#endif
    unsigned remaining = 0;

    static void teardown(napi_async_cleanup_hook_handle, void* data) {
        if (auto* d = static_cast<Handles*>(data)->dispatcher) {
            d->cleanup(d->owner, 0);
        }
    }

    static void closed(uv_handle_t* handle) {
        auto* self = static_cast<Handles*>(handle->data);
        if (--self->remaining == 0) {
            napi_remove_async_cleanup_hook(self->hook);
            delete self;
        }
    }
};

void Dispatcher::start(napi_env environment, void* state, Callback on_ready, Callback on_cleanup) {
    owner = state;
    ready = on_ready;
    cleanup = on_cleanup;
    if (napi_get_uv_event_loop(environment, &loop) != napi_ok) {
        throw std::runtime_error("Cannot open Node event loop");
    }
    auto storage = std::make_unique<Handles>();
    storage->dispatcher = this;
    if (napi_add_async_cleanup_hook(environment, Handles::teardown, storage.get(),
                                    &storage->hook) != napi_ok) {
        throw std::runtime_error("Cannot register worker cleanup");
    }
    if (uv_timer_init(loop, &storage->timer) != 0) {
        napi_remove_async_cleanup_hook(storage->hook);
        throw std::runtime_error("Cannot initialize worker timer");
    }
    handles = storage.release();
    timer = &handles->timer;
    timer->data = this;
}

bool Dispatcher::watch(gm_client* client) {
#ifdef _WIN32
    // iceoryx2's emulated POSIX descriptor is not a Winsock socket.
    auto* state = handles;
    if (uv_async_init(loop, &state->signal, [](uv_async_t* handle) {
            auto* s = static_cast<Handles*>(handle->data);
            if (auto* d = s->dispatcher) {
                d->ready(d->owner, s->status.load());
            }
        }) != 0) {
        return false;
    }
    state->signal.data = state;
    state->watching = true;
    state->client = client;
    uv_unref(reinterpret_cast<uv_handle_t*>(&state->signal));
    try {
        state->waiter = std::thread([state] {
            while (!state->stopping.load()) {
                const int result = gm_client_wait(state->client, 100);
                if (result == GM_AGAIN) {
                    continue;
                }
                if (result != GM_OK) {
                    state->status.store(-1);
                }
                uv_async_send(&state->signal);
                if (result != GM_OK) {
                    return;
                }
            }
        });
    } catch (const std::system_error&) {
        return false;
    }
    return true;
#else
    auto* poll = &handles->poll;
    if (uv_poll_init(loop, poll, gm_client_descriptor(client)) != 0) {
        return false;
    }
    handles->watching = true;
    poll->data = this;
    uv_unref(reinterpret_cast<uv_handle_t*>(poll));
    return uv_poll_start(poll, UV_READABLE, [](uv_poll_t* handle, int status, int) {
               auto* d = static_cast<Dispatcher*>(handle->data);
               d->ready(d->owner, status);
           }) == 0;
#endif
}

bool Dispatcher::drain(gm_client* client) {
#ifdef _WIN32
    return handles->status.load() == 0;
#else
    const int result = gm_client_wait(client, 0);
    return result == GM_OK || result == GM_AGAIN;
#endif
}

void Dispatcher::keep_alive(bool enabled) {
    if (!handles || !handles->watching) {
        return;
    }
#ifdef _WIN32
    auto* watcher = reinterpret_cast<uv_handle_t*>(&handles->signal);
#else
    auto* watcher = reinterpret_cast<uv_handle_t*>(&handles->poll);
#endif
    if (enabled) {
        uv_ref(watcher);
    } else {
        uv_unref(watcher);
    }
}

void Dispatcher::schedule(uint64_t delay) {
    // A reentrant cancellation may already have scheduled immediate work.
    if (delay && uv_is_active(reinterpret_cast<uv_handle_t*>(timer))) {
        return;
    }
    uv_timer_start(
        timer,
        [](uv_timer_t* handle) {
            auto* d = static_cast<Dispatcher*>(handle->data);
            d->ready(d->owner, 0);
        },
        delay, 0);
}

void Dispatcher::idle() {
    uv_timer_stop(timer);
}

void Dispatcher::close() {
    if (!handles) {
        return;
    }
    handles->dispatcher = nullptr;
    handles->remaining = handles->watching ? 2 : 1;
    if (handles->watching) {
#ifdef _WIN32
        if (handles->waiter.joinable()) {
            handles->stopping.store(true);
            gm_client_wake(handles->client);
            handles->waiter.join();
        }
        uv_close(reinterpret_cast<uv_handle_t*>(&handles->signal), Handles::closed);
#else
        auto* poll = &handles->poll;
        uv_poll_stop(poll);
        poll->data = handles;
        uv_close(reinterpret_cast<uv_handle_t*>(poll), Handles::closed);
#endif
    }
    uv_timer_stop(timer);
    timer->data = handles;
    uv_close(reinterpret_cast<uv_handle_t*>(timer), Handles::closed);
    timer = nullptr;
    handles = nullptr;
}

} // namespace mapper::node
