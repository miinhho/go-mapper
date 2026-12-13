#include "go_mapper/trace.hpp"
#include "dispatcher.hpp"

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

struct Pending {
    Call call{};
    const size_t input_size;
    Napi::Promise::Deferred deferred;
    napi_ref promise = nullptr;

    Pending(Napi::Env env, uint32_t method, const Napi::Uint8Array& input,
            Napi::Promise::Deferred result)
        : input_size(input.ByteLength()), deferred(result) {
        call.method = method;
        if (input_size) {
            call.bytes.reset(new (std::nothrow) uint8_t[input_size]);
            if (!call.bytes) {
                throw failure(env, "GM_ERROR", "Cannot allocate Go request");
            }
            std::memcpy(call.bytes.get(), input.Data(), input_size);
            call.size = input_size;
        }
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
        // Transfer only the dispatcher's private copy. In Node's Buffer::New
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
        } else if (call.status == GM_DISCONNECTED) {
            reject(env, "GM_DISCONNECTED", "Go worker disconnected");
        } else if (call.status != GM_OK) {
            reject(env, "GM_ERROR", "Go request failed");
        } else {
            auto response = Napi::Object::New(env);
            response.Set("code", call.code);
            response.Set("data", response_bytes(env));
            deferred.Resolve(response);
        }
    }
};

// The JS thread owns promises. The dispatcher returns the exact call submitted
// to iceoryx2, so responses may finish in any order without a wire-level ID.
struct Session {
    size_t outstanding_bytes = 0;
    Dispatcher dispatcher;
    napi_threadsafe_function notify = nullptr;
    std::list<Pending> calls;
    bool closed = false;
    bool detached = false;

    void shutdown() {
        if (!closed) {
            closed = true;
            dispatcher.stop();
        }
    }

    void close(Napi::Env env) {
        if (closed) {
            return;
        }
        if (!calls.empty()) {
            napi_unref_threadsafe_function(env, notify);
        }
        shutdown();
        for (auto& request : calls) {
            napi_delete_reference(env, request.promise);
            request.reject(env, "GM_CLOSED", "Go client closed");
        }
    }

    void cancel(const Napi::CallbackInfo& info) {
        if (closed) {
            return;
        }
        for (auto& request : calls) {
            napi_value promise = nullptr;
            napi_get_reference_value(info.Env(), request.promise, &promise);
            if (info[0].StrictEquals(Napi::Value(info.Env(), promise))) {
                dispatcher.cancel(request.call);
                return;
            }
        }
    }

    Napi::Value send(const Napi::CallbackInfo& info) {
        auto env = info.Env();
        if (!info[0].IsNumber() || !info[1].IsTypedArray() ||
            info[1].As<Napi::TypedArray>().TypedArrayType() != napi_uint8_array) {
            throw Napi::TypeError::New(env, "Expected a method number and Uint8Array");
        }

        // Promise init hooks can synchronously close the client, send more
        // calls or detach the input. Read mutable state only after they run.
        auto result = Napi::Promise::Deferred::New(env);
        auto method = info[0].As<Napi::Number>().DoubleValue();
        auto input = info[1].As<Napi::Uint8Array>();
        if (method < 0 || method > UINT32_MAX || std::floor(method) != method ||
            input.ByteLength() > GM_MAX_PAYLOAD) {
            throw Napi::RangeError::New(env, "Invalid method or message size");
        }

        const bool over_budget =
            !calls.empty() && !Dispatcher::fits_budget(outstanding_bytes, input.ByteLength());
        if (closed || calls.size() == Dispatcher::capacity || over_budget) {
            auto reason = closed ? failure(env, "GM_CLOSED", "Go client closed")
                                 : failure(env, "GM_BUSY", "Go client backlog is full");
            result.Reject(reason.Value());
            return result.Promise();
        }

        auto& request = calls.emplace_back(env, static_cast<uint32_t>(method), input, result);
        outstanding_bytes += request.input_size;
        if (calls.size() == 1) {
            napi_ref_threadsafe_function(env, notify);
        }
        GM_MARK(enqueue);
        dispatcher.submit(&request.call);
        return request.deferred.Promise();
    }

    static void deliver(napi_env env, napi_value, void* context, void* data) {
        if (!env) {
            return;
        }
        GM_MARK(deliver);
        auto& session = *static_cast<Session*>(context);
        if (session.closed) {
            return;
        }
        auto& calls = session.calls;
        for (auto it = calls.begin(); it != calls.end(); ++it) {
            if (&it->call != data) {
                continue;
            }
            // Remove before resolving, since promise hooks may re-enter close().
            std::list<Pending> completed;
            completed.splice(completed.begin(), calls, it);
            session.outstanding_bytes -= it->input_size;
            napi_delete_reference(env, it->promise);
            if (calls.empty()) {
                napi_unref_threadsafe_function(env, session.notify);
                if (session.detached) {
                    session.shutdown();
                }
            }
            try {
                it->finish(env);
            } catch (const Napi::Error& error) {
                // Terminating a worker can disable JS while callbacks drain.
                // The fallback rejection must never unwind through the TSFN.
                try {
                    it->deferred.Reject(error.Value());
                } catch (const Napi::Error&) {
                    session.shutdown();
                }
            }
            if (it->call.status == GM_OK && it->call.size) {
                const auto size = it->call.size;
                completed.clear();
                session.dispatcher.delivered(size);
            }
            return;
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

void finalize(napi_env, void* data, void*) {
    std::unique_ptr<std::shared_ptr<Session>> owner(static_cast<std::shared_ptr<Session>*>(data));
    auto& session = **owner;
    session.shutdown();
    session.dispatcher.join();
    session.calls.clear();
}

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
    auto owner = std::make_unique<std::shared_ptr<Session>>(client->state);
    auto resource = Napi::String::New(env, "GoMapperIPC");
    auto status =
        napi_create_threadsafe_function(env, nullptr, nullptr, resource, 0, 1, owner.get(),
                                        finalize, &session, Session::deliver, &session.notify);
    if (status != napi_ok) {
        throw failure(env, "GM_ERROR", "Cannot create Go client");
    }
    owner.release();
    napi_unref_threadsafe_function(env, session.notify);
    try {
        session.dispatcher.start(std::move(name), session.notify);
    } catch (const std::exception&) {
        napi_release_threadsafe_function(session.notify, napi_tsfn_abort);
        throw failure(env, "GM_ERROR", "Cannot start Go client");
    }

    auto result = Napi::Object::New(env);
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
