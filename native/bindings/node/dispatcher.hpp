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
    int status = GM_AGAIN;
    uint32_t code = 0;
};

// JS owns each Call until completion. The dispatcher lends its client to JS
// only while asleep with no outstanding requests. The mutex bounds that loan.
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
    gm_client* idle = nullptr;
    // Only the head of an empty queue can be published before wakeup.
    std::unique_ptr<gm_pending, decltype(&gm_pending_close)> submitted{nullptr, gm_pending_close};
    std::vector<Call*> incoming;
    size_t reply_bytes = 0;
    bool canceled = false;
    bool stopping = false;
};

} // namespace mapper::node
