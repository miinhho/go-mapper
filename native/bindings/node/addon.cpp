#include "dispatcher.hpp"
#include "go_mapper/ipc.h"
#include "go_mapper/trace.hpp"
#include <algorithm>

#include <napi.h>

#include <cmath>
#include <cstring>
#include <iterator>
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
enum class Mode { Connect, Unary };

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

    void finish(Napi::Env env, Napi::Promise::Deferred deferred, bool connect) {
        auto reject = [&](const char* error, const char* message) {
            deferred.Reject(failure(env, error, message).Value());
        };
        if (status == GM_SHM_FULL) {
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
    Handle handle{nullptr, gm_pending_close};
    napi_ref token = nullptr;
    Napi::Promise::Deferred demand;
    Frame frame;

    Pending(Napi::Env env, uint64_t method, Napi::Promise::Deferred result)
        : method(method), demand(result) {
        if (napi_create_reference(env, result.Promise(), 1, &token) != napi_ok) {
            throw failure(env, "GM_ERROR", "Cannot retain Go call");
        }
    }

    bool matches(Napi::Env env, Napi::Value key) const {
        napi_value value = nullptr;
        return napi_get_reference_value(env, token, &value) == napi_ok &&
               key.StrictEquals(Napi::Value(env, value));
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
    std::unique_ptr<gm_bus, decltype(&gm_bus_close)> bus{nullptr, gm_bus_close};
    Napi::FunctionReference on_operation;
    std::list<Pending> calls;
    std::shared_ptr<Session> active;
    static constexpr size_t queue_budget = 16 << 20;
    size_t queued_bytes = 0;
    size_t cancellations = 0;
    bool listening = false;
    size_t limit;
    size_t in_flight = 0;
    bool closed = false;
    bool detached = false;

    void start(napi_env environment, const std::string& service) {
        env = environment;
        gm_client* raw = nullptr;
        const int status = gm_client_open_limit(service.c_str(), &raw, limit);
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

    void keep_alive(bool enabled) {
        if (closed || listening == enabled) {
            return;
        }
        listening = enabled;
        if (!on_operation.IsEmpty()) {
            if (enabled) {
                on_operation.Ref();
            } else {
                on_operation.Unref();
            }
        }
        dispatcher.keep_alive(enabled);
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
        on_operation.Reset();
        bus.reset();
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
                item.demand.Reject(failure(environment, code, message).Value());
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
        if (it->handle) {
            --in_flight;
        } else {
            queued_bytes -= it->frame.size;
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
        // Return capacity before rejecting. Promise hooks can start another call.
        auto demand = request->demand;
        ++cancellations;
        release(request);
        schedule(0);
        demand.Reject(failure(env, "GM_CANCELED", "Go call canceled").Value());
    }

    void submit(Pending& call, const uint8_t* bytes, size_t size) {
        if (in_flight >= limit) {
            return;
        }
        gm_pending* handle = nullptr;
        call.frame.status = gm_client_send(client.get(), call.method, bytes, size, &handle);
        if (call.frame.status == GM_OK) {
            queued_bytes -= call.frame.size;
            call.handle.reset(handle);
            call.frame.bytes.reset();
            call.frame.size = 0;
            ++in_flight;
        }
    }

    Napi::Value send(const Napi::CallbackInfo& info, Mode mode = Mode::Unary) {
        const bool connect = mode == Mode::Connect;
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
        // A nested call may depend on the very call holding the last slot.
        const auto flag = info[2];
        const bool nested = !connect && flag.IsBoolean() && flag.As<Napi::Boolean>().Value();
        if (closed || calls.size() >= capacity || (nested && calls.size() >= limit)) {
            auto reason = closed ? failure(environment, "GM_CLOSED", "Go client closed")
                                 : failure(environment, "GM_BUSY", "Go client backlog is full");
            result.Reject(reason.Value());
            return result.Promise();
        }
        const uint64_t id = connect ? GM_CONNECT : static_cast<uint32_t>(method);
        auto& call = calls.emplace_back(environment, id, result);
        GM_MARK(enqueue, call.method);
        // Preserve queue order. Only requests that cannot be loaned now
        // require an input snapshot before returning to JS.
        if (calls.size() == in_flight + 1) {
            submit(call, input.Data(), input.ByteLength());
        }
        if (!call.handle && call.frame.status == GM_AGAIN && input.ByteLength()) {
            // Only queued snapshots occupy the Node budget. Allow one oversized
            // snapshot if the queue is empty, as with an immediate submission.
            if (queued_bytes && (queued_bytes >= queue_budget ||
                                 input.ByteLength() > queue_budget - queued_bytes)) {
                release(std::prev(calls.end()));
                result.Reject(failure(env, "GM_BUSY", "Go client input queue is full").Value());
                return result.Promise();
            }
            call.frame.bytes.reset(new (std::nothrow) uint8_t[input.ByteLength()]);
            if (call.frame.bytes) {
                std::memcpy(call.frame.bytes.get(), input.Data(), input.ByteLength());
                call.frame.size = input.ByteLength();
                queued_bytes += call.frame.size;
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
        if (frame.status == GM_OK && size) {
            frame.bytes.reset(new (std::nothrow) uint8_t[size]);
            if (!frame.bytes) {
                frame.status = GM_ERROR;
                return true;
            }
            std::memcpy(frame.bytes.get(), data, size);
            frame.size = size;
        }
        return true;
    }

    void pump(int status) {
        dispatcher.idle();
        if (status < 0 || !dispatcher.drain(client.get())) {
            close(env, "GM_DISCONNECTED", "Go client listener failed");
            return;
        }

        // The watcher also wakes for listeners between calls.
        if (!on_operation.IsEmpty()) {
            auto handler = on_operation.Value();
            if (!handler.IsEmpty()) {
                handler.Call({});
            }
        }

        // Promise hooks can reenter close, cancel or send. Detach each frame
        // and settle the request state before touching JavaScript.
        size_t remaining = calls.size();
        auto cursor = calls.begin();
        while (!closed && remaining && cursor != calls.end()) {
            auto it = cursor++;
            if (!poll(*it)) {
                continue;
            }
            --remaining;
            const auto before = cancellations;
            const auto method = it->method;
            GM_MARK(notify, method);
            auto demand = it->demand;
            auto frame = std::move(it->frame);
            release(it);
            GM_MARK(deliver, method);
            try {
                frame.finish(env, demand, method == GM_CONNECT);
            } catch (const Napi::Error& error) {
                demand.Reject(error.Value());
            }
            // Appending preserves list iterators. A reentrant cancellation may
            // erase the next call, so restart only in that case.
            if (cancellations != before) {
                cursor = calls.begin();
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
    if (!info[1].IsNumber()) {
        throw Napi::TypeError::New(env, "Expected numeric concurrency");
    }
    const double limit = info[1].As<Napi::Number>().DoubleValue();
    if (limit < 1 || limit > GM_CONCURRENCY_LIMIT || std::floor(limit) != limit) {
        throw Napi::RangeError::New(env, "Invalid Go worker concurrency");
    }
    session.limit = static_cast<size_t>(limit);
    try {
        session.start(env, name);
    } catch (const Napi::Error&) {
        throw;
    } catch (const std::exception& error) {
        throw failure(env, "GM_ERROR", error.what());
    }
    auto result = Napi::Object::New(env);
    result.Set("keepAlive", Napi::Function::New(env, [client](const Napi::CallbackInfo& args) {
                   if (!args[0].IsBoolean()) {
                       throw Napi::TypeError::New(args.Env(), "Expected a boolean");
                   }
                   client->state->keep_alive(args[0].As<Napi::Boolean>().Value());
               }));
    result.Set(
        "onOperation",
        Napi::Function::New(env, [client, name = std::move(name)](const Napi::CallbackInfo& args) {
            if (client->state->closed || !args[0].IsFunction()) {
                throw Napi::TypeError::New(args.Env(),
                                           "Expected an operation handler on an open client");
            }
            // Packages can join a running worker. Open once, before its
            // first call with a callback or iterator reaches Go.
            if (!client->state->bus) {
                gm_bus* endpoint = nullptr;
                if (gm_bus_open(name.c_str(), 0, &endpoint) != GM_OK) {
                    throw failure(args.Env(), "GM_ERROR", "Cannot open callback channels");
                }
                client->state->bus.reset(endpoint);
            }
            // The JS router owns its handler. Only a live listener needs a
            // native root while there are no calls retaining the worker.
            client->state->on_operation = Napi::Weak(args[0].As<Napi::Function>());
            if (client->state->listening) {
                client->state->on_operation.Ref();
            }
        }));
    result.Set("publish", Napi::Function::New(env, [client](const Napi::CallbackInfo& args) {
                   if (!args[0].IsTypedArray() ||
                       args[0].As<Napi::TypedArray>().TypedArrayType() != napi_uint8_array) {
                       throw Napi::TypeError::New(args.Env(), "Expected callback bytes");
                   }
                   auto data = args[0].As<Napi::Uint8Array>();
                   int status =
                       gm_bus_publish(client->state->bus.get(), data.Data(), data.ByteLength());
                   if (status != GM_OK && status != GM_AGAIN) {
                       throw failure(args.Env(), "GM_ERROR", "Cannot send callback reply");
                   }
                   if (status == GM_OK) {
                       gm_client_notify(client->state->client.get());
                   }
                   return Napi::Boolean::New(args.Env(), status == GM_OK);
               }));
    result.Set("receive",
               Napi::Function::New(env, [client](const Napi::CallbackInfo& args) -> Napi::Value {
                   auto* bus = client->state->bus.get();
                   const uint8_t* data = nullptr;
                   size_t size = 0;
                   int status = gm_bus_receive(bus, &data, &size);
                   if (status == GM_AGAIN) {
                       return args.Env().Undefined();
                   }
                   if (status != GM_OK) {
                       throw failure(args.Env(), "GM_ERROR", "Cannot receive callback");
                   }
                   Frame frame;
                   frame.bytes.reset(new (std::nothrow) uint8_t[size]);
                   if (frame.bytes) {
                       std::memcpy(frame.bytes.get(), data, size);
                   }
                   gm_bus_release(bus);
                   gm_client_notify(client->state->client.get());
                   if (!frame.bytes) {
                       throw failure(args.Env(), "GM_ERROR", "Cannot copy callback");
                   }
                   frame.size = size;
                   return frame.response_bytes(args.Env());
               }));
    result.Set("connect", Napi::Function::New(env, [client](const Napi::CallbackInfo& args) {
                   return client->state->send(args, Mode::Connect);
               }));
    result.Set("send", Napi::Function::New(env, [client](const Napi::CallbackInfo& args) {
                   return client->state->send(args);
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
