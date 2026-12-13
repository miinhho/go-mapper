#include "queue.h"

// A crashed peer may leave an interprocess mutex locked. Fail the session
// instead of parking the Node event loop indefinitely.
#define BOOST_INTERPROCESS_ENABLE_TIMEOUT_WHEN_LOCKING
#define BOOST_INTERPROCESS_TIMEOUT_WHEN_LOCKING_DURATION_MS 100
#include <boost/interprocess/ipc/message_queue.hpp>

#include <cstring>
#include <memory>
#include <string>

namespace {
using namespace boost::interprocess;
constexpr size_t capacity = 16;
constexpr size_t maximum = 1 << 20;
constexpr size_t header = sizeof(uint32_t) * 2;
constexpr size_t frame = header + maximum;

struct Channel {
  std::string name;
  bool owner;
  std::unique_ptr<message_queue> queue;

  Channel(std::string key, bool create) : name(std::move(key)), owner(create) {
    if (owner) {
      permissions access;
#ifndef _WIN32
      access.set_permissions(0600);
#endif
      queue = std::make_unique<message_queue>(create_only, name.c_str(), capacity, frame, access);
    } else {
      queue = std::make_unique<message_queue>(open_only, name.c_str());
    }
  }
  ~Channel() {
    queue.reset();
    if (owner) {
      message_queue::remove(name.c_str());
    }
  }
};
}

// Both clients use this library, so no C++ layout or queue bookkeeping
// crosses the language boundary. The two scratch frames have independent owners.
struct gm_queue {
  Channel requests, responses;
  message_queue &outgoing, &incoming;
  std::unique_ptr<uint8_t[]> tx{new uint8_t[frame]};
  std::unique_ptr<uint8_t[]> rx{new uint8_t[frame]};

  gm_queue(const std::string& key, bool owner)
      : requests(key + "-requests", owner), responses(key + "-responses", owner),
        outgoing(*(owner ? requests.queue : responses.queue)),
        incoming(*(owner ? responses.queue : requests.queue)) {}
};

gm_queue* gm_open(const char* name, int owner) {
  try {
    if (!name || std::strlen(name) != 57 || std::strncmp(name, "gomapper-", 9) != 0 ||
        std::strspn(name + 9, "0123456789abcdef") != 48) {
      return nullptr;
    }
    auto q = std::make_unique<gm_queue>(name, owner != 0);
    for (auto* channel : {&q->incoming, &q->outgoing}) {
      if (channel->get_max_msg_size() != frame || channel->get_max_msg() != capacity) {
        return nullptr;
      }
    }
    // Once the peer holds both mappings, no future process needs to open
    // them by name. Owner close retries removal on platforms that defer it.
    if (!owner) {
      message_queue::remove(q->requests.name.c_str());
      message_queue::remove(q->responses.name.c_str());
    }
    return q.release();
  } catch (...) {
    return nullptr;
  }
}

void gm_close(gm_queue* queue) { delete queue; }

int gm_send(gm_queue* queue, uint32_t id, uint32_t code, const uint8_t* data, uint32_t length) {
  if (!queue || !id || length > maximum || (!data && length)) {
    return -1;
  }
  try {
    auto* buf = queue->tx.get();
    std::memcpy(buf, &id, sizeof(id));
    std::memcpy(buf + sizeof(id), &code, sizeof(code));
    if (length) {
      std::memcpy(buf + header, data, length);
    }
    return queue->outgoing.try_send(buf, header + length, 0) ? 0 : 1;
  } catch (...) {
    return -1;
  }
}

int gm_receive(gm_queue* queue, uint32_t* id, uint32_t* code, const uint8_t** data, uint32_t* length) {
  if (!queue || !id || !code || !data || !length) {
    return -1;
  }
  try {
    auto* buf = queue->rx.get();
    message_queue::size_type n = 0;
    unsigned priority = 0;
    if (!queue->incoming.try_receive(buf, frame, n, priority)) {
      return 1;
    }
    if (n < header || n > frame) {
      return -1;
    }
    std::memcpy(id, buf, sizeof(*id));
    std::memcpy(code, buf + sizeof(*id), sizeof(*code));
    *data = buf + header;
    *length = static_cast<uint32_t>(n - header);
    return *id ? 0 : -1;
  } catch (...) {
    return -1;
  }
}
