#include <node_api.h>

#include <cstdint>
#include <cstring>
#include <memory>
#include <new>

#include "queue.h"

namespace {

constexpr napi_type_tag handle_tag = {0x3e871612bdfa45c1, 0xb1d1e7a04552f730};

struct Handle {
  gm_queue* queue;

  void close() {
    if (queue) {
      gm_close(queue);
      queue = nullptr;
    }
  }

  ~Handle() { close(); }
};

void finalize(napi_env, void* data, void*) {
  delete static_cast<Handle*>(data);
}

napi_value fail(napi_env env, const char* message) {
  napi_throw_error(env, nullptr, message);
  return nullptr;
}

napi_value open_queue(napi_env env, napi_callback_info info) {
  size_t argc = 2, length;
  napi_value args[2], handle;
  char name[64];
  bool owner = true;
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc < 1 ||
      napi_get_value_string_utf8(env, args[0], name, sizeof(name), &length) != napi_ok ||
      length != 57 || std::strlen(name) != length ||
      (argc == 2 && napi_get_value_bool(env, args[1], &owner) != napi_ok)) {
    return fail(env, "Invalid shared memory queue name or role");
  }
  std::unique_ptr<Handle> wrap(new (std::nothrow) Handle{nullptr});
  if (!wrap || !(wrap->queue = gm_open(name, owner))) {
    return fail(env, "Cannot open shared memory queue");
  }
  if (napi_create_object(env, &handle) != napi_ok ||
      napi_type_tag_object(env, handle, &handle_tag) != napi_ok ||
      napi_wrap(env, handle, wrap.get(), finalize, nullptr, nullptr) != napi_ok) {
    return fail(env, "Cannot create shared memory handle");
  }
  wrap.release();
  return handle;
}

Handle* arguments(napi_env env, napi_callback_info info, size_t count, napi_value* args) {
  size_t argc = count;
  bool tagged = false;
  void* handle;
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != count ||
      napi_check_object_type_tag(env, args[0], &handle_tag, &tagged) != napi_ok || !tagged ||
      napi_unwrap(env, args[0], &handle) != napi_ok) {
    return nullptr;
  }
  return static_cast<Handle*>(handle);
}

// napi_get_value_uint32 silently truncates fractions and wraps large numbers.
bool unsigned_field(napi_env env, napi_value arg, uint32_t* out) {
  double n;
  if (napi_get_value_double(env, arg, &n) != napi_ok || !(n >= 0 && n <= UINT32_MAX)) {
    return false;
  }
  *out = static_cast<uint32_t>(n);
  return *out == n;
}

napi_value send_message(napi_env env, napi_callback_info info) {
  napi_value args[4];
  Handle* handle = arguments(env, info, 4, args);
  if (!handle || !handle->queue) {
    return fail(env, "Invalid or closed shared memory handle");
  }
  uint32_t id, code;
  if (!unsigned_field(env, args[1], &id) || !unsigned_field(env, args[2], &code)) {
    return fail(env, "Expected uint32 message id and code");
  }
  size_t length;
  void* data;
  napi_typedarray_type type;
  if (napi_get_typedarray_info(env, args[3], &type, &length, &data, nullptr, nullptr) != napi_ok ||
      type != napi_uint8_array || length > UINT32_MAX) {
    return fail(env, "Expected Uint8Array message");
  }
  int status = gm_send(handle->queue, id, code, static_cast<const uint8_t*>(data),
                       static_cast<uint32_t>(length));
  if (status != 0) {
    return fail(env, status == 1 ? "Shared memory queue full" : "Invalid shared memory message");
  }
  return nullptr;
}

napi_value receive_message(napi_env env, napi_callback_info info) {
  napi_value arg;
  Handle* handle = arguments(env, info, 1, &arg);
  if (!handle || !handle->queue) {
    return fail(env, "Invalid or closed shared memory handle");
  }
  uint32_t id, code, length;
  const uint8_t* data;
  int status = gm_receive(handle->queue, &id, &code, &data, &length);
  if (status != 0) {
    return fail(env, status == 1 ? "Shared memory queue empty" : "Invalid shared memory message");
  }

  // Copy before publishing to JS. The next receive can release this slot.
  napi_value result, message_id, message_code, bytes;
  if (napi_create_buffer_copy(env, length, data, nullptr, &bytes) != napi_ok ||
      napi_create_uint32(env, id, &message_id) != napi_ok ||
      napi_create_uint32(env, code, &message_code) != napi_ok ||
      napi_create_object(env, &result) != napi_ok) {
    return fail(env, "Cannot copy shared memory message");
  }
  const napi_property_descriptor fields[] = {
      {"id", nullptr, nullptr, nullptr, nullptr, message_id, napi_default_jsproperty, nullptr},
      {"code", nullptr, nullptr, nullptr, nullptr, message_code, napi_default_jsproperty, nullptr},
      {"data", nullptr, nullptr, nullptr, nullptr, bytes, napi_default_jsproperty, nullptr},
  };
  if (napi_define_properties(env, result, 3, fields) != napi_ok) {
    return fail(env, "Cannot create shared memory message");
  }
  return result;
}

napi_value close_queue(napi_env env, napi_callback_info info) {
  napi_value arg;
  Handle* handle = arguments(env, info, 1, &arg);
  if (!handle) {
    return fail(env, "Invalid shared memory handle");
  }
  handle->close();
  return nullptr;
}

}  // namespace

NAPI_MODULE_INIT() {
  const napi_property_descriptor methods[] = {
      {"open", nullptr, open_queue, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"send", nullptr, send_message, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"receive", nullptr, receive_message, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"close", nullptr, close_queue, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  if (napi_define_properties(env, exports, 4, methods) != napi_ok) {
    return fail(env, "Cannot register shared memory methods");
  }
  return exports;
}
