#include "dispatcher.hpp"
#include "go_mapper/ipc.h"
#include "go_mapper/trace.hpp"
#include <algorithm>

#include <napi.h>

#include <cmath>
#include <cstring>
#include <list>
#include <memory>
#include <optional>
#include <utility>

namespace mapper::node {
namespace {

Napi::Error failure(Napi::Env env, const char* code, const char* message) {
    auto error = Napi::Error::New(env, message);
    error.Set("code", code);
    return error;
}

using Handle = std::unique_ptr<gm_pending, decltype(&gm_pending_close)>;
enum class Mode { Connect, Unary, Stream };

struct Frame {
    std::unique_ptr<uint8_t[]> bytes;
    size_t size = 0;
    int status = GM_AGAIN;
    uint32_t code = 0;

    Napi::Value response_bytes(Napi::Env env) {
        if (!size) {
            return Napi::Buffer<uint8_t>::New(env, 0);
        }
#ifndef NODE_API_NO_EXTERNAL_BUFFERS_ALLOWED
        // Transfer only a private reply copy. In Node's Buffer::New
        // the finalizer owns data even when constructing its JS view fails
        // (napi_generic_failure). Preamble errors never reach Buffer::New.
        napi_value buffer = nullptr;
        auto release = [](napi_env, void* bytes, void*) { delete[] static_cast<uint8_t*>(bytes); };
        const auto status =
            napi_create_external_buffer(env, size, bytes.get(), release, nullptr, &buffer);
        if (buffer || status == napi_generic_failure) {
            bytes.release();
        }
        if (status == napi_ok) {
            return Napi::Value(env, buffer);
        }
        if (status != napi_no_external_buffers_allowed) {
            throw Napi::Error::New(env);
        }
#endif
        return Napi::Buffer<uint8_t>::Copy(env, bytes.get(), size);
    }

    void finish(Napi::Env env, Napi::Promise::Deferred deferred, bool canceled, bool connect) {
        auto reject = [&](const char* error, const char* message) {
            deferred.Reject(failure(env, error, message).Value());
        };
        if (canceled) {
            reject("GM_CANCELED", "Go call canceled");
        } else if (status == GM_SHM_FULL) {
            reject("GM_SHM_FULL",
                   "Insufficient shared memory for Go IPC. Check /dev/shm capacity.");
        } else if (status == GM_DISCONNECTED) {
            reject("GM_DISCONNECTED", "Go worker disconnected");
        } else if (status != GM_OK) {
            reject("GM_ERROR", "Go request failed");
        } else if (connect) {
            if (code || size) {
                reject("GM_ERROR", "Invalid Go IPC handshake reply");
            } else {
                deferred.Resolve(env.Undefined());
            }
        } else {
            auto response = Napi::Object::New(env);
            response.Set("code", code);
            response.Set("data", response_bytes(env));
            deferred.Resolve(response);
        }
    }
};

struct Pending {
    const uint64_t method;
    const size_t input_size;
    const bool streaming;
    bool canceled = false;
    Handle handle{nullptr, gm_pending_close};
    // A stream has no outstanding promise between reads. Its token stays stable
    // without retaining a resolved promise and the previous frame's Buffer.
    napi_ref token = nullptr;
    std::optional<Napi::Promise::Deferred> demand;
    Frame frame;

    Pending(Napi::Env env, uint64_t method, size_t size, Mode mode, Napi::Value key,
            Napi::Promise::Deferred result)
        : method(method), input_size(size), streaming(mode == Mode::Stream), demand(result) {
        if (napi_create_reference(env, key, 1, &token) != napi_ok) {
            throw failure(env, "GM_ERROR", "Cannot retain Go call");
        }
    }

    bool matches(Napi::Env env, Napi::Value key) const {
        napi_value value = nullptr;
        return napi_get_reference_value(env, token, &value) == napi_ok &&
               key.StrictEquals(Napi::Value(env, value));
    }
};

// A long-lived stream must leave room for unary inputs, even if its own
// input exceeds the normal backlog budget.
struct Backlog {
    static constexpr size_t budget = 16 << 20;
    size_t count = 0;
    size_t bytes = 0;

    bool accepts(size_t size) const {
        return !count || (bytes <= budget && size <= budget - bytes);
    }
};

// The Node loop owns every loan. No worker thread retains JavaScript data.
struct Session : std::enable_shared_from_this<Session> {
    // Recheck pending requests after a lost hint or abrupt peer exit.
    static constexpr uint64_t recovery_ms = 100;
    static constexpr size_t capacity = 256;
    napi_env env = nullptr;
    Dispatcher dispatcher;
    std::unique_ptr<gm_client, decltype(&gm_client_close)> client{nullptr, gm_client_close};
    std::list<Pending> calls;
    std::shared_ptr<Session> active;
    Backlog unary;
    Backlog streams;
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
        for (auto& item : calls) {
            napi_delete_reference(env, item.token);
        }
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
            item.handle.reset();
            napi_delete_reference(environment, item.token);
        }
        shutdown();
        for (auto& item : rejected) {
            try {
                if (item.demand) {
                    item.demand->Reject(failure(environment, code, message).Value());
                }
            } catch (const Napi::Error&) {
                // Termination may have disabled JS. All loans and refs are already released.
            }
        }
    }

    auto find(Napi::Value key) {
        return std::find_if(calls.begin(), calls.end(),
                            [&](const auto& item) { return item.matches(env, key); });
    }

    void release(std::list<Pending>::iterator it) {
        auto& backlog = it->streaming ? streams : unary;
        --backlog.count;
        backlog.bytes -= it->input_size;
        if (it->handle) {
            --in_flight;
        }
        napi_delete_reference(env, it->token);
        calls.erase(it);
    }

    void schedule(uint64_t delay) {
        if (!active) {
            active = shared_from_this();
        }
        dispatcher.schedule(delay);
    }

    void cancel(Napi::Value key) {
        auto request = find(key);
        if (request == calls.end()) {
            return;
        }
        if (!request->streaming) {
            request->canceled = true;
            schedule(0);
            return;
        }

        // An iterator can be replaced before the next event loop turn. Return
        // its slot before rejecting a read, whose hooks can reenter this client.
        auto demand = std::move(request->demand);
        release(request);
        if (demand || calls.size() > in_flight) {
            schedule(0);
        }
        if (demand) {
            demand->Reject(failure(env, "GM_CANCELED", "Go call canceled").Value());
        }
    }

    Napi::Value next(const Napi::CallbackInfo& info) {
        // Promise hooks can close the client or start another read.
        auto result = Napi::Promise::Deferred::New(env);
        auto request = find(info[0]);
        if (closed || request == calls.end() || !request->streaming) {
            result.Reject(failure(env, "GM_CLOSED", "Go stream closed").Value());
        } else if (request->demand) {
            result.Reject(failure(env, "GM_BUSY", "A Go stream read is already pending").Value());
        } else {
            request->demand.emplace(result);
            schedule(0);
        }
        return result.Promise();
    }

    void submit(Pending& call, const uint8_t* bytes, size_t size) {
        if (in_flight >= GM_MAX_ACTIVE) {
            return;
        }
        gm_pending* handle = nullptr;
        call.frame.status = gm_client_send(client.get(), call.method, bytes, size, &handle);
        if (call.frame.status == GM_OK) {
            call.handle.reset(handle);
            call.frame.bytes.reset();
            call.frame.size = 0;
            ++in_flight;
        }
    }

    Napi::Value send(const Napi::CallbackInfo& info, Mode mode = Mode::Unary) {
        const bool connect = mode == Mode::Connect;
        const bool streaming = mode == Mode::Stream;
        auto environment = info.Env();
        if (!connect && (!info[0].IsNumber() || !info[1].IsTypedArray() ||
                         info[1].As<Napi::TypedArray>().TypedArrayType() != napi_uint8_array)) {
            throw Napi::TypeError::New(environment, "Expected a method number and Uint8Array");
        }
        if (streaming && (!info[2].IsObject() || info[2].IsPromise())) {
            throw Napi::TypeError::New(environment, "Expected a stream token");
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
        auto& backlog = streaming ? streams : unary;
        // Reserve a request slot for short-lived calls, including when streams are queued.
        if (closed || calls.size() >= capacity || !backlog.accepts(input.ByteLength()) ||
            (streaming && (streams.count >= GM_MAX_ACTIVE - 1 || find(info[2]) != calls.end()))) {
            auto reason = closed ? failure(environment, "GM_CLOSED", "Go client closed")
                                 : failure(environment, "GM_BUSY", "Go client backlog is full");
            result.Reject(reason.Value());
            return result.Promise();
        }
        Napi::Value token = streaming ? info[2] : result.Promise();
        const uint64_t id = connect ? GM_CONNECT : static_cast<uint32_t>(method);
        auto& call = calls.emplace_back(environment, id, input.ByteLength(), mode, token, result);
        ++backlog.count;
        backlog.bytes += call.input_size;
        GM_MARK(enqueue, call.method);
        // Preserve queue order. Only requests that cannot be loaned now
        // require an input snapshot before returning to JS.
        if (calls.size() == in_flight + 1) {
            submit(call, input.Data(), input.ByteLength());
        }
        if (!call.handle && call.frame.status == GM_AGAIN && input.ByteLength()) {
            call.frame.bytes.reset(new (std::nothrow) uint8_t[input.ByteLength()]);
            if (call.frame.bytes) {
                std::memcpy(call.frame.bytes.get(), input.Data(), input.ByteLength());
                call.frame.size = input.ByteLength();
            } else {
                call.frame.status = GM_ERROR;
            }
        }
        if (call.handle || (active && call.frame.status == GM_AGAIN)) {
            schedule(recovery_ms);
        } else {
            schedule(0);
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

    bool poll(Pending& call) {
        if (call.canceled) {
            return true;
        }
        if (!call.demand) {
            return false;
        }
        auto& frame = call.frame;
        if (!call.handle && frame.status == GM_AGAIN) {
            submit(call, frame.bytes.get(), frame.size);
        }
        if (!call.handle) {
            return frame.status != GM_AGAIN;
        }
        const uint8_t* data = nullptr;
        size_t size = 0;
        frame.status = gm_pending_receive(call.handle.get(), &frame.code, &data, &size);
        if (frame.status == GM_AGAIN) {
            return false;
        }
        if (frame.status == GM_OK && frame.code == GM_REPLY_ITEM && !call.streaming) {
            frame.status = GM_ERROR;
        }
        if (frame.status == GM_OK && size) {
            frame.bytes.reset(new (std::nothrow) uint8_t[size]);
            if (!frame.bytes) {
                frame.status = GM_ERROR;
                return true;
            }
            std::memcpy(frame.bytes.get(), data, size);
            frame.size = size;
        }
        if (frame.status == GM_OK && frame.code == GM_REPLY_ITEM) {
            frame.status = gm_pending_release(call.handle.get());
        }
        return true;
    }

    void pump(int status) {
        dispatcher.idle();
        if (status < 0 || !dispatcher.drain(client.get())) {
            close(env, "GM_DISCONNECTED", "Go client listener failed");
            return;
        }

        // Promise hooks can reenter close, cancel or next. Detach each frame
        // and settle the request state before touching JavaScript.
        size_t remaining = calls.size();
        while (!closed && remaining--) {
            auto it = std::find_if(calls.begin(), calls.end(),
                                   [&](auto& item) { return poll(item); });
            if (it == calls.end()) {
                break;
            }
            const auto method = it->method;
            const bool canceled = it->canceled;
            GM_MARK(notify, method);
            auto demand = std::exchange(it->demand, std::nullopt);
            auto frame = std::exchange(it->frame, Frame{});
            if (canceled || frame.status != GM_OK || frame.code != GM_REPLY_ITEM) {
                release(it);
            }
            if (demand) {
                GM_MARK(deliver, method);
                try {
                    frame.finish(env, *demand, canceled, method == GM_CONNECT);
                } catch (const Napi::Error& error) {
                    demand->Reject(error.Value());
                }
            }
        }
        if (closed) {
            return;
        }
        if (std::none_of(calls.begin(), calls.end(),
                         [](const auto& item) { return item.canceled || item.demand; })) {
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
        if (!state->active) {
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
                   return client->state->send(args, Mode::Connect);
               }));
    result.Set("send", Napi::Function::New(env, [client](const Napi::CallbackInfo& args) {
                   return client->state->send(args);
               }));
    result.Set("stream", Napi::Function::New(env, [client](const Napi::CallbackInfo& args) {
                   return client->state->send(args, Mode::Stream);
               }));
    result.Set("next", Napi::Function::New(env, [client](const Napi::CallbackInfo& args) {
                   return client->state->next(args);
               }));
    result.Set("cancel", Napi::Function::New(env, [client](const Napi::CallbackInfo& args) {
                   client->state->cancel(args[0]);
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
