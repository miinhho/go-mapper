#ifndef GO_MAPPER_IPC_H
#define GO_MAPPER_IPC_H

#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct gm_bus gm_bus;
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
    GM_BUS_CAPACITY = 32,
    GM_CONCURRENCY_LIMIT = 128
};

// Reserved response header for a worker that could not back its loan.
#define GM_REPLY_SHM_FULL UINT32_MAX

// The handshake uses a method outside the uint32 range reserved for application calls.
// Send GM_CONNECT and wait for its empty reply before sending application requests.
#define GM_CONNECT (UINT64_C(1) << 32)

// Either endpoint can create the services. Use the same fresh, unpredictable
// name at both ends of each session.
int gm_server_open_limit(const char* name, gm_server** server, size_t limit);
int gm_client_open_limit(const char* name, gm_client** client, size_t limit);

// Close all requests before closing the server and all pending calls before
// closing the client. No wait or wake call may still be running.
void gm_server_close(gm_server* server);
void gm_client_close(gm_client* client);

// Notifications can coalesce. Recheck the queues after GM_OK or GM_AGAIN
// (no notification or interrupted wait). A zero timeout polls without blocking.
// Serialize access to each handle except that one client thread may wait
// while another sends and receives. Either endpoint may be woken concurrently.
int gm_server_wait(gm_server* server, uint32_t timeout_ms);
int gm_client_wait(gm_client* client, uint32_t timeout_ms);
void gm_server_wake(gm_server* server);
void gm_client_wake(gm_client* client);

// Open one bus per endpoint with the session name. The worker (1) sends
// operations and receives replies. The client (0) does the reverse.
// Serialize access to each bus. Close it after the last operation. Closing
// also releases any outstanding receive buffer.
int gm_bus_open(const char* name, int worker, gm_bus** bus);
void gm_bus_close(gm_bus* bus);

// Publish copies 1..GM_MAX_PAYLOAD bytes. GM_OK means the peer queued the
// message. GM_AGAIN means no subscriber accepted it (absent or full).
// Retry that message while the session is live, before sending the next one.
int gm_bus_publish(gm_bus* bus, const uint8_t* data, size_t size);

// GM_AGAIN means the queue is empty. GM_OK borrows one read-only message.
// Release it before receiving again (otherwise GM_INVALID). Copy any bytes
// needed beyond release. No other result transfers a buffer.
int gm_bus_receive(gm_bus* bus, const uint8_t** data, size_t* size);
void gm_bus_release(gm_bus* bus);

// Bus operations do not signal the peer. Notify it through the matching
// server or client after publishing or releasing one or more messages.
void gm_server_notify(gm_server* server);
void gm_client_notify(gm_client* client);

// The client owns this descriptor. Stop watching it before closing the client.
int gm_client_descriptor(const gm_client* client);

// The client copies the input before returning. On GM_AGAIN, retry the send.
// On GM_OK, close the returned pending handle after receiving or abandoning the reply.
int gm_client_send(gm_client* client, uint64_t method, const uint8_t* data, size_t size,
                   gm_pending** pending);

// On GM_AGAIN, retry receive on the same handle without resending the request.
// On GM_OK, the reply bytes remain valid until gm_pending_close.
int gm_pending_receive(gm_pending* pending, uint32_t* code, const uint8_t** data, size_t* size);
void gm_pending_close(gm_pending* pending);

// GM_AGAIN means no application request was returned. The server handles GM_CONNECT internally.
// On GM_OK, the request bytes remain valid until gm_request_close.
// Send a single terminal reply.
// Close the request even if the client disconnects.
int gm_server_receive(gm_server* server, gm_request** request, uint32_t* method,
                      const uint8_t** data, size_t* size);
int gm_request_status(gm_request* request);

// Initialize every byte of the loan before committing. For a zero-length loan, *data is NULL.
// The buffer expires on commit or close. gm_request_respond discards any unfinished loan.
// GM_AGAIN from commit or respond means retry the reply with a fresh loan.
int gm_request_loan(gm_request* request, size_t size, uint8_t** data);
int gm_request_commit(gm_request* request, uint32_t code);
int gm_request_respond(gm_request* request, uint32_t code, const uint8_t* data, size_t size);
void gm_request_close(gm_request* request);

#ifdef __cplusplus
}
#endif

#endif
