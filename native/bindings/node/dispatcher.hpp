#pragma once

#include "go_mapper/ipc.h"

#include <node_api.h>

#include <atomic>
#include <condition_variable>
#include <mutex>
#include <string>
#include <thread>
#include <vector>

namespace mapper::node {

struct Call {
    uint32_t method;
    std::vector<uint8_t> bytes;
    std::atomic_bool canceled{false};
    int status = GM_ERROR;
    uint32_t code = 0;
};

// The JS thread owns Call objects until their completion is delivered. Only
// this thread touches iceoryx2 handles, including during cancellation.
class Dispatcher {
  public:
    static constexpr size_t capacity = 256;

    void start(std::string name, napi_threadsafe_function notify);
    void submit(Call* call);
    void stop();
    void join();

  private:
    void run(const std::string& name, napi_threadsafe_function notify);

    std::thread worker;
    std::mutex mutex;
    std::condition_variable wake;
    std::vector<Call*> incoming;
    bool stopping = false;
};

} // namespace mapper::node
