#include <node_api.h>

#include <cstring>
#include <memory>
#include <new>
#include <string>

#ifdef _WIN32
#include <windows.h>
#else
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>
#endif

namespace {

constexpr size_t capacity = 16 * (16 + (1 << 20));
constexpr napi_type_tag region_tag = {0x3e871612bdfa45c1, 0xb1d1e7a04552f730};

// No mapping addresses escape into JS. Explicit close can unmap immediately,
// including when the consumer still holds a previously returned Buffer.
struct Region {
  unsigned char* data = nullptr;

  void close() {
    if (!data) {
      return;
    }
#ifdef _WIN32
    UnmapViewOfFile(data);
#else
    munmap(data, capacity);
#endif
    data = nullptr;
  }

  ~Region() { close(); }
};

#ifdef _WIN32
using PathChar = char16_t;
constexpr auto get_path = napi_get_value_string_utf16;

unsigned char* map_file(const PathChar* path) {
  HANDLE file = CreateFileW(reinterpret_cast<LPCWSTR>(path), GENERIC_READ | GENERIC_WRITE,
                            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                            nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) {
    return nullptr;
  }
  LARGE_INTEGER size;
  HANDLE mapping = nullptr;
  if (GetFileSizeEx(file, &size) && size.QuadPart == capacity) {
    mapping = CreateFileMappingW(file, nullptr, PAGE_READWRITE, 0, 0, nullptr);
  }
  CloseHandle(file);
  if (!mapping) {
    return nullptr;
  }
  void* view = MapViewOfFile(mapping, FILE_MAP_WRITE, 0, 0, capacity);
  CloseHandle(mapping);
  return static_cast<unsigned char*>(view);
}
#else
using PathChar = char;
constexpr auto get_path = napi_get_value_string_utf8;

unsigned char* map_file(const PathChar* path) {
  int fd = open(path, O_RDWR | O_CLOEXEC);
  if (fd == -1) {
    return nullptr;
  }
  struct stat info;
  void* view = MAP_FAILED;
  if (fstat(fd, &info) == 0 && S_ISREG(info.st_mode) && info.st_size == capacity) {
    view = mmap(nullptr, capacity, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  }
  close(fd);
  return view == MAP_FAILED ? nullptr : static_cast<unsigned char*>(view);
}
#endif

napi_value fail(napi_env env, const char* message) {
  napi_throw_error(env, nullptr, message);
  return nullptr;
}

void finalize(napi_env, void* data, void*) {
  delete static_cast<Region*>(data);
}

napi_value open_region(napi_env env, napi_callback_info info) {
  size_t argc = 1, length;
  napi_value arg, handle;
  if (napi_get_cb_info(env, info, &argc, &arg, nullptr, nullptr) != napi_ok ||
      argc != 1 || get_path(env, arg, nullptr, 0, &length) != napi_ok || length == 0 ||
      length > 32767) {
    return fail(env, "Expected shared memory file path");
  }
  std::unique_ptr<PathChar[]> path(new (std::nothrow) PathChar[length + 1]);
  std::unique_ptr<Region> region(new (std::nothrow) Region);
  if (!path || !region || get_path(env, arg, path.get(), length + 1, nullptr) != napi_ok ||
      std::char_traits<PathChar>::length(path.get()) != length) {
    return fail(env, "Invalid shared memory path");
  }
  region->data = map_file(path.get());
  if (!region->data) {
    return fail(env, "Cannot map shared memory session file of expected size");
  }
  if (napi_create_object(env, &handle) != napi_ok ||
      napi_type_tag_object(env, handle, &region_tag) != napi_ok ||
      napi_wrap(env, handle, region.get(), finalize, nullptr, nullptr) != napi_ok) {
    return fail(env, "Cannot create shared memory handle");
  }
  region.release();
  return handle;
}

Region* arguments(napi_env env, napi_callback_info info, size_t count, napi_value* args) {
  size_t argc = count;
  bool tagged = false;
  void* region;
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != count ||
      napi_check_object_type_tag(env, args[0], &region_tag, &tagged) != napi_ok || !tagged ||
      napi_unwrap(env, args[0], &region) != napi_ok) {
    return nullptr;
  }
  return static_cast<Region*>(region);
}

bool index(napi_env env, napi_value arg, size_t* out) {
  double n;
  if (napi_get_value_double(env, arg, &n) != napi_ok || !(n >= 0 && n <= capacity)) {
    return false;
  }
  *out = static_cast<size_t>(n);
  return *out == n;
}

napi_value read_region(napi_env env, napi_callback_info info) {
  napi_value args[3], result;
  Region* region = arguments(env, info, 3, args);
  if (!region || !region->data) {
    return fail(env, "Invalid or closed shared memory handle");
  }
  size_t offset, length;
  if (!index(env, args[1], &offset) || !index(env, args[2], &length) || length > capacity - offset) {
    return fail(env, "Shared memory read out of range");
  }
  if (napi_create_buffer_copy(env, length, region->data + offset, nullptr, &result) != napi_ok) {
    return fail(env, "Cannot copy shared memory message");
  }
  return result;
}

napi_value write_region(napi_env env, napi_callback_info info) {
  napi_value args[3];
  Region* region = arguments(env, info, 3, args);
  if (!region || !region->data) {
    return fail(env, "Invalid or closed shared memory handle");
  }
  size_t offset, length;
  void* bytes;
  napi_typedarray_type type;
  if (napi_get_typedarray_info(env, args[2], &type, &length, &bytes, nullptr, nullptr) != napi_ok ||
      type != napi_uint8_array) {
    return fail(env, "Expected Uint8Array message");
  }
  if (!index(env, args[1], &offset) || length > capacity - offset) {
    return fail(env, "Shared memory write out of range");
  }
  if (length) {
    std::memcpy(region->data + offset, bytes, length);
  }
  return nullptr;
}

napi_value close_region(napi_env env, napi_callback_info info) {
  napi_value handle;
  Region* region = arguments(env, info, 1, &handle);
  if (!region) {
    return fail(env, "Invalid shared memory handle");
  }
  region->close();
  return nullptr;
}

}  // namespace

NAPI_MODULE_INIT() {
  const napi_property_descriptor methods[] = {
      {"open", nullptr, open_region, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"read", nullptr, read_region, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"write", nullptr, write_region, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"close", nullptr, close_region, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  if (napi_define_properties(env, exports, 4, methods) != napi_ok) {
    return fail(env, "Cannot register shared memory methods");
  }
  return exports;
}
