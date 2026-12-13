#include "dispatcher.hpp"
#include <memory>
#include <stdexcept>

namespace mapper::node {

// uv_close completes on a later loop turn. Keep the addon loaded until
// both callbacks finish, even if the JS session has already been destroyed.
struct Dispatcher::Handles {
    Dispatcher* dispatcher;
    napi_async_cleanup_hook_handle hook = nullptr;
    uv_timer_t timer{};
    uv_poll_t poll{};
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

bool Dispatcher::watch(int descriptor) {
    poll = &handles->poll;
    if (uv_poll_init(loop, poll, descriptor) != 0) {
        poll = nullptr;
        return false;
    }
    poll->data = this;
    uv_unref(reinterpret_cast<uv_handle_t*>(poll));
    return uv_poll_start(poll, UV_READABLE, [](uv_poll_t* handle, int status, int) {
               auto* d = static_cast<Dispatcher*>(handle->data);
               d->ready(d->owner, status);
           }) == 0;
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
    handles->remaining = poll ? 2 : 1;
    if (poll) {
        uv_poll_stop(poll);
        poll->data = handles;
        uv_close(reinterpret_cast<uv_handle_t*>(poll), Handles::closed);
        poll = nullptr;
    }
    uv_timer_stop(timer);
    timer->data = handles;
    uv_close(reinterpret_cast<uv_handle_t*>(timer), Handles::closed);
    timer = nullptr;
    handles = nullptr;
}

} // namespace mapper::node
