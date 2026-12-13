#pragma once
#include <node_api.h>
#include <uv.h>

namespace mapper::node {

// Both handles run on the owning Node loop. The listener remains owned by
// iceoryx2. A timer only runs while the session has pending work.
class Dispatcher {
  public:
    using Callback = void (*)(void*, int);
    void start(napi_env env, void* owner, Callback ready, Callback cleanup);
    bool watch(int descriptor);
    void schedule(uint64_t delay);
    void idle();
    void close();

  private:
    static void teardown(void* self);
    napi_env env = nullptr;
    uv_loop_t* loop = nullptr;
    uv_timer_t* timer = nullptr;
    uv_poll_t* poll = nullptr;
    void* owner = nullptr;
    Callback ready = nullptr;
    Callback cleanup = nullptr;
    bool hooked = false;
};

} // namespace mapper::node
