#pragma once

#include "go_mapper/ipc.h"

#include <node_api.h>

#include <atomic>
#include <condition_variable>
#include <memory>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace mapper::node {

struct Call {
    uint32_t method;
    std::unique_ptr<uint8_t[]> bytes;
    size_t size = 0;
    std::atomic_bool canceled{false};
    int status = GM_ERROR;
    uint32_t code = 0;
};

// The JS thread owns Call objects until their completion is delivered. Only
// the dispatcher uses iceoryx2 handles, except for the thread-safe wake signal.
class Dispatcher {
  public:
    static constexpr size_t capacity = 256;

    // Each direction has its own budget. A larger message travels alone.
    static constexpr bool fits_budget(size_t used, size_t size) {
        constexpr size_t budget = 16 * 1024 * 1024;
        return used < budget && size <= budget - used;
    }

    void start(std::string name, napi_threadsafe_function notify);
    void submit(Call* call);
    void cancel(Call& call);
    void delivered(size_t size);
    void stop();
    void join();

  private:
    void interrupt_locked();
    bool copy_reply(Call& call, const uint8_t* data, size_t size);
    void run(const std::string& name, napi_threadsafe_function notify);

    std::thread worker;
    std::mutex mutex;
    std::condition_variable wake;
    gm_client* waiting = nullptr;
    std::vector<Call*> incoming;
    size_t reply_bytes = 0;
    bool canceled = false;
    bool stopping = false;
};

} // namespace mapper::node
