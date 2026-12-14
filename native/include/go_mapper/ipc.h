#ifndef GO_MAPPER_IPC_H
#define GO_MAPPER_IPC_H

#include <stddef.h>
#include <stdint.h>

#if defined(_WIN32) && defined(GM_IPC_EXPORTS)
#define GM_API __declspec(dllexport)
#elif defined(__GNUC__)
#define GM_API __attribute__((visibility("default")))
#else
#define GM_API
#endif

#ifdef __cplusplus
extern "C" {
#endif

typedef struct gm_client gm_client;
typedef struct gm_server gm_server;
typedef struct gm_pending gm_pending;
typedef struct gm_request gm_request;

enum {
    GM_OK = 0,
    GM_AGAIN = 1,
    GM_DISCONNECTED = 2,
    GM_INVALID = 3,
    GM_ERROR = 4,
    GM_SHM_FULL = 5,
    // Serialized protobuf messages must be strictly smaller than 2 GiB.
    // iceoryx2 sizes each loan dynamically, subject to host resources.
    GM_MAX_PAYLOAD = INT32_MAX,
    GM_MAX_ACTIVE = 16
};

// Reserved response header for a worker that could not back its loan.
#define GM_REPLY_SHM_FULL UINT32_MAX

// Keep every uint32 method available to user packages.
#define GM_CONNECT (UINT64_C(1) << 32)

// Either endpoint may create the services. The client sends GM_CONNECT
// and waits for its empty reply before allowing application traffic.
// Use a fresh, unpredictable service name per session. Serialize access to
// each handle and close all child handles before closing their endpoint.
GM_API int gm_server_open(const char* name, gm_server** server);
GM_API int gm_client_open(const char* name, gm_client** client);
GM_API void gm_server_close(gm_server* server);
GM_API void gm_client_close(gm_client* client);

// Events are coalesced hints. Recheck the queues after GM_OK (notified) or
// GM_AGAIN (timeout or interruption). A zero timeout drains without blocking.
// A single client listener may wait while the owner sends and receives.
// Wake may run concurrently. Finish all waits and wakes before close.
GM_API int gm_server_wait(gm_server* server, uint32_t timeout_ms);
GM_API int gm_client_wait(gm_client* client, uint32_t timeout_ms);
GM_API void gm_server_wake(gm_server* server);
GM_API void gm_client_wake(gm_client* client);
// Borrowed readiness descriptor. Stop watching before closing the client.
GM_API int gm_client_descriptor(const gm_client* client);

// Inputs are copied before returning. GM_AGAIN means the request has not
// been submitted and may be retried. Close pending to abandon a response.
GM_API int gm_client_send(gm_client* client, uint64_t method, const uint8_t* data, size_t size,
                          gm_pending** pending);
GM_API int gm_pending_receive(gm_pending* pending, uint32_t* code, const uint8_t** data,
                              size_t* size);
GM_API void gm_pending_close(gm_pending* pending);

// Both receive calls return GM_AGAIN when empty. On success the returned
// bytes are borrowed until the pending or request handle is closed. Each
// request permits one response. The caller closes the handle in all cases.
GM_API int gm_server_receive(gm_server* server, gm_request** request, uint32_t* method,
                             const uint8_t** data, size_t* size);
GM_API int gm_request_status(gm_request* request);
// Initialize every byte before commit. A zero-length loan may return NULL.
// Commit, respond (replacing an unfinished loan) and close invalidate the buffer.
GM_API int gm_request_loan(gm_request* request, size_t size, uint8_t** data);
GM_API int gm_request_commit(gm_request* request, uint32_t code);
GM_API int gm_request_respond(gm_request* request, uint32_t code, const uint8_t* data, size_t size);
GM_API void gm_request_close(gm_request* request);

#ifdef __cplusplus
}
#endif

#undef GM_API
#endif
