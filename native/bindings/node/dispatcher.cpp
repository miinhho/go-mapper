#include "dispatcher.hpp"
#include <stdexcept>

namespace mapper::node {

void Dispatcher::start(napi_env environment, void* state, Callback on_ready, Callback on_cleanup) {
    env = environment;
    owner = state;
    ready = on_ready;
    cleanup = on_cleanup;
    if (napi_get_uv_event_loop(env, &loop) != napi_ok) {
        throw std::runtime_error("Cannot open Node event loop");
    }
    timer = new uv_timer_t;
    if (uv_timer_init(loop, timer) != 0) {
        delete timer;
        timer = nullptr;
        throw std::runtime_error("Cannot initialize worker timer");
    }
    timer->data = this;
    hooked = napi_add_env_cleanup_hook(env, teardown, this) == napi_ok;
    if (!hooked) {
        close();
        throw std::runtime_error("Cannot register worker cleanup");
    }
}

void Dispatcher::teardown(void* self) {
    auto* d = static_cast<Dispatcher*>(self);
    d->hooked = false;
    d->cleanup(d->owner, 0);
}

bool Dispatcher::watch(int descriptor) {
    poll = new uv_poll_t;
    if (uv_poll_init(loop, poll, descriptor) != 0) {
        delete poll;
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
    if (hooked) {
        napi_remove_env_cleanup_hook(env, teardown, this);
        hooked = false;
    }
    if (poll) {
        uv_poll_stop(poll);
        uv_close(reinterpret_cast<uv_handle_t*>(poll),
                 [](uv_handle_t* h) { delete reinterpret_cast<uv_poll_t*>(h); });
        poll = nullptr;
    }
    if (timer) {
        uv_timer_stop(timer);
        uv_close(reinterpret_cast<uv_handle_t*>(timer),
                 [](uv_handle_t* h) { delete reinterpret_cast<uv_timer_t*>(h); });
        timer = nullptr;
    }
}

} // namespace mapper::node
