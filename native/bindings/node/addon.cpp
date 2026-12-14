#include "dispatcher.hpp"
#include "go_mapper/ipc.h"
#include "go_mapper/trace.hpp"
#include <algorithm>

#include <napi.h>

#include <cmath>
#include <cstring>
#include <list>
#include <memory>
#include <utility>

namespace mapper::node {
namespace {

Napi::Error failure(Napi::Env env, const char* code, const char* message) {
    auto error = Napi::Error::New(env, message);
    error.Set("code", code);
    return error;
}

using Handle = std::unique_ptr<gm_pending, decltype(&gm_pending_close)>;
struct Call {
    uint64_t method;
    std::unique_ptr<uint8_t[]> bytes;
    size_t size = 0;
    bool canceled = false;
    int status = GM_AGAIN;
    uint32_t code = 0;
    Handle handle{nullptr, gm_pending_close};
};

struct Pending {
    Call call{};
    const size_t input_size;
    Napi::Promise::Deferred deferred;
    napi_ref promise = nullptr;

    Pending(Napi::Env env, uint64_t method, const Napi::Uint8Array& input,
            Napi::Promise::Deferred result)
        : input_size(input.ByteLength()), deferred(result) {
        call.method = method;
        if (napi_create_reference(env, deferred.Promise(), 1, &promise) != napi_ok) {
            throw failure(env, "GM_ERROR", "Cannot retain Go call");
        }
    }

    void reject(Napi::Env env, const char* code, const char* message) {
        deferred.Reject(failure(env, code, message).Value());
    }

    Napi::Value response_bytes(Napi::Env env) {
        if (!call.size) {
            return Napi::Buffer<uint8_t>::New(env, 0);
        }
#ifndef NODE_API_NO_EXTERNAL_BUFFERS_ALLOWED
        // Transfer only a private reply copy. In Node's Buffer::New
        // the finalizer owns data even when constructing its JS view fails
        // (napi_generic_failure). Preamble errors never reach Buffer::New.
        napi_value buffer = nullptr;
        auto release = [](napi_env, void* bytes, void*) { delete[] static_cast<uint8_t*>(bytes); };
        const auto status = napi_create_external_buffer(env, call.size, call.bytes.get(), release,
                                                        nullptr, &buffer);
        if (buffer || status == napi_generic_failure) {
            call.bytes.release();
        }
        if (status == napi_ok) {
            return Napi::Value(env, buffer);
        }
        if (status != napi_no_external_buffers_allowed) {
            throw Napi::Error::New(env);
        }
#endif
        return Napi::Buffer<uint8_t>::Copy(env, call.bytes.get(), call.size);
    }

    void finish(Napi::Env env) {
        if (call.canceled) {
            reject(env, "GM_CANCELED", "Go call canceled");
        } else if (call.status == GM_SHM_FULL) {
            reject(env, "GM_SHM_FULL",
                   "Insufficient shared memory for Go IPC. Check /dev/shm capacity.");
        } else if (call.status == GM_DISCONNECTED) {
            reject(env, "GM_DISCONNECTED", "Go worker disconnected");
        } else if (call.status != GM_OK) {
            reject(env, "GM_ERROR", "Go request failed");
        } else if (call.method == GM_CONNECT) {
            if (call.code || call.size) {
                reject(env, "GM_ERROR", "Invalid Go IPC handshake reply");
            } else {
                deferred.Resolve(env.Undefined());
            }
        } else {
            auto response = Napi::Object::New(env);
            response.Set("code", call.code);
            response.Set("data", response_bytes(env));
            deferred.Resolve(response);
        }
    }
};

// The Node loop owns every loan. No worker thread retains JavaScript data.
struct Session : std::enable_shared_from_this<Session> {
    // Recheck pending requests after a lost hint or abrupt peer exit.
    static constexpr uint64_t recovery_ms = 100;
    static constexpr size_t capacity = 256;
    static constexpr size_t budget = 16 << 20;
    napi_env env = nullptr;
    Dispatcher dispatcher;
    std::unique_ptr<gm_client, decltype(&gm_client_close)> client{nullptr, gm_client_close};
    std::list<Pending> calls;
    std::shared_ptr<Session> active;
    size_t outstanding_bytes = 0;
    size_t in_flight = 0;
    bool closed = false;
    bool detached = false;

    void start(napi_env environment, std::string service) {
        env = environment;
        gm_client* raw = nullptr;
        const int status = gm_client_open(service.c_str(), &raw);
        client.reset(raw);
        if (status == GM_SHM_FULL) {
            throw failure(env, "GM_SHM_FULL",
                          "Insufficient shared memory for Go IPC. Check /dev/shm capacity.");
        }
        if (status != GM_OK) {
            throw failure(env, "GM_ERROR", "Cannot open Go IPC client");
        }
        dispatcher.start(env, this, ready, cleanup);
        if (!dispatcher.watch(raw)) {
            throw failure(env, "GM_ERROR", "Cannot watch Go IPC replies");
        }
    }

    static void cleanup(void* owner, int) {
        auto self = static_cast<Session*>(owner)->shared_from_this();
        self->shutdown();
    }

    void shutdown() {
        if (closed) {
            return;
        }
        closed = true;
        dispatcher.close();
        calls.clear();
        client.reset();
        active.reset();
    }

    void close(Napi::Env environment, const char* code = "GM_CLOSED",
               const char* message = "Go client closed") {
        if (closed) {
            return;
        }
        std::list<Pending> rejected;
        rejected.splice(rejected.end(), calls);
        for (auto& item : rejected) {
            item.call.handle.reset();
            napi_delete_reference(environment, item.promise);
        }
        shutdown();
        for (auto& item : rejected) {
            try {
                item.reject(environment, code, message);
            } catch (const Napi::Error&) {
                // Termination may have disabled JS. All loans and refs are already released.
            }
        }
    }

    void cancel(const Napi::CallbackInfo& info) {
        for (auto& request : calls) {
            napi_value promise = nullptr;
            napi_get_reference_value(info.Env(), request.promise, &promise);
            if (info[0].StrictEquals(Napi::Value(info.Env(), promise))) {
                request.call.canceled = true;
                dispatcher.schedule(0);
                return;
            }
        }
    }

    void submit(Call& call, const uint8_t* bytes, size_t size) {
        if (in_flight >= GM_MAX_ACTIVE) {
            return;
        }
        gm_pending* handle = nullptr;
        call.status = gm_client_send(client.get(), call.method, bytes, size, &handle);
        if (call.status == GM_OK) {
            call.handle.reset(handle);
            call.bytes.reset();
            call.size = 0;
            ++in_flight;
        }
    }

    Napi::Value send(const Napi::CallbackInfo& info, bool connect = false) {
        auto environment = info.Env();
        if (!connect && (!info[0].IsNumber() || !info[1].IsTypedArray() ||
                         info[1].As<Napi::TypedArray>().TypedArrayType() != napi_uint8_array)) {
            throw Napi::TypeError::New(environment, "Expected a method number and Uint8Array");
        }
        // Promise initialization can reenter close or detach the input.
        auto result = Napi::Promise::Deferred::New(environment);
        auto method = connect ? 0 : info[0].As<Napi::Number>().DoubleValue();
        auto input =
            connect ? Napi::Uint8Array::New(environment, 0) : info[1].As<Napi::Uint8Array>();
        if (method < 0 || method > UINT32_MAX || std::floor(method) != method ||
            input.ByteLength() > GM_MAX_PAYLOAD) {
            throw Napi::RangeError::New(environment, "Invalid method or message size");
        }
        if (closed || calls.size() >= capacity ||
            (!calls.empty() && outstanding_bytes + input.ByteLength() > budget)) {
            auto reason = closed ? failure(environment, "GM_CLOSED", "Go client closed")
                                 : failure(environment, "GM_BUSY", "Go client backlog is full");
            result.Reject(reason.Value());
            return result.Promise();
        }
        auto& request = calls.emplace_back(
            environment, connect ? GM_CONNECT : static_cast<uint32_t>(method), input, result);
        outstanding_bytes += request.input_size;
        auto& call = request.call;
        GM_MARK(enqueue, call.method);
        // Preserve queue order. Only requests that cannot be loaned now
        // require an input snapshot before returning to JS.
        if (calls.size() == in_flight + 1) {
            submit(call, input.Data(), input.ByteLength());
        }
        if (!call.handle && call.status == GM_AGAIN && input.ByteLength()) {
            call.bytes.reset(new (std::nothrow) uint8_t[input.ByteLength()]);
            if (call.bytes) {
                std::memcpy(call.bytes.get(), input.Data(), input.ByteLength());
                call.size = input.ByteLength();
            } else {
                call.status = GM_ERROR;
            }
        }
        if (!active) {
            active = shared_from_this();
            dispatcher.schedule(call.handle ? recovery_ms : 0);
        } else if (!call.handle && call.status != GM_AGAIN) {
            dispatcher.schedule(0);
        }
        return result.Promise();
    }

    static void ready(void* owner, int status) {
        auto self = static_cast<Session*>(owner)->shared_from_this();
        auto env = self->env;
        try {
            Napi::HandleScope scope(env);
            Napi::AsyncContext context(env, "GoMapperIPC");
            Napi::CallbackScope callback(env, context);
            if (!self->closed) {
                self->pump(status);
            }
        } catch (const Napi::Error&) {
            napi_handle_scope scope = nullptr;
            if (napi_open_handle_scope(env, &scope) == napi_ok) {
                self->close(env, "GM_DISCONNECTED", "Cannot dispatch Go response");
                napi_close_handle_scope(env, scope);
            } else {
                self->shutdown();
            }
        }
    }

    bool poll(Call& call) {
        if (call.canceled) {
            return true;
        }
        if (!call.handle && call.status == GM_AGAIN) {
            submit(call, call.bytes.get(), call.size);
        }
        if (!call.handle) {
            return call.status != GM_AGAIN;
        }
        const uint8_t* data = nullptr;
        size_t size = 0;
        call.status = gm_pending_receive(call.handle.get(), &call.code, &data, &size);
        if (call.status == GM_AGAIN) {
            return false;
        }
        if (call.status == GM_OK && size) {
            call.bytes.reset(new (std::nothrow) uint8_t[size]);
            if (!call.bytes) {
                call.status = GM_ERROR;
                return true;
            }
            std::memcpy(call.bytes.get(), data, size);
            call.size = size;
        }
        return true;
    }

    void pump(int status) {
        dispatcher.idle();
        if (status < 0 || !dispatcher.drain(client.get())) {
            close(env, "GM_DISCONNECTED", "Go client listener failed");
            return;
        }

        // Never keep a list iterator across JS promise hooks. Unlink and
        // release the native loan before resolving each promise.
        size_t remaining = calls.size();
        while (!closed && remaining--) {
            auto it = std::find_if(calls.begin(), calls.end(),
                                   [&](auto& item) { return poll(item.call); });
            if (it == calls.end()) {
                break;
            }
            std::list<Pending> completed;
            completed.splice(completed.end(), calls, it);
            outstanding_bytes -= it->input_size;
            if (it->call.handle) {
                it->call.handle.reset();
                --in_flight;
            }
            GM_MARK(notify, it->call.method);
            napi_delete_reference(env, it->promise);
            GM_MARK(deliver, it->call.method);
            try {
                it->finish(env);
            } catch (const Napi::Error& error) {
                it->deferred.Reject(error.Value());
            }
        }
        if (closed) {
            return;
        }
        if (calls.empty()) {
            dispatcher.idle();
            active.reset();
            if (detached) {
                shutdown();
            }
        } else {
            dispatcher.schedule(recovery_ms);
        }
    }
};

struct Connection {
    std::shared_ptr<Session> state = std::make_shared<Session>();

    ~Connection() {
        state->detached = true;
        if (state->calls.empty()) {
            state->shutdown();
        }
    }
};

Napi::Value open(const Napi::CallbackInfo& info) {
    auto env = info.Env();
    if (!info[0].IsString()) {
        throw Napi::TypeError::New(env, "Expected a service name");
    }
    auto name = info[0].As<Napi::String>().Utf8Value();
    if (name.empty() || name.find('\0') != std::string::npos) {
        throw Napi::TypeError::New(env, "Invalid service name");
    }

    auto client = std::make_shared<Connection>();
    auto& session = *client->state;
    try {
        session.start(env, std::move(name));
    } catch (const Napi::Error&) {
        throw;
    } catch (const std::exception& error) {
        throw failure(env, "GM_ERROR", error.what());
    }
    auto result = Napi::Object::New(env);
    result.Set("connect", Napi::Function::New(env, [client](const Napi::CallbackInfo& args) {
                   return client->state->send(args, true);
               }));
    result.Set("send", Napi::Function::New(env, [client](const Napi::CallbackInfo& args) {
                   return client->state->send(args);
               }));
    result.Set("cancel", Napi::Function::New(env, [client](const Napi::CallbackInfo& args) {
                   client->state->cancel(args);
               }));
    result.Set("close", Napi::Function::New(env, [client](const Napi::CallbackInfo& args) {
                   client->state->close(args.Env());
               }));
    return result;
}

Napi::Object init(Napi::Env env, Napi::Object exports) {
    exports.Set("open", Napi::Function::New(env, open));
    return exports;
}

} // namespace
} // namespace mapper::node

using mapper::node::init;
NODE_API_MODULE(mapper, init)
