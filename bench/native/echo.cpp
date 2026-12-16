#include "go_mapper/ipc.h"

#include <atomic>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <thread>
#include <unistd.h>

namespace {

struct Session {
    gm_server* server = nullptr;
    std::atomic_bool stopped{false};

    ~Session() {
        gm_server_close(server);
    }
};

void watch_parent(std::weak_ptr<Session> parent) {
    char byte;
    while (read(3, &byte, 1) < 0 && errno == EINTR) {
    }
    if (auto session = parent.lock()) {
        session->stopped = true;
        gm_server_wake(session->server);
    }
}

int reply(gm_request* request, const uint8_t* data, size_t size, bool add) {
    if (!add) {
        return gm_request_respond(request, 0, data, size);
    }

    // Match the Go fixture's exact wire workload without a protobuf codec.
    constexpr uint8_t input[] = {8, 10, 16, 20};
    constexpr uint8_t output[] = {8, 30};
    if (size != sizeof(input) || std::memcmp(data, input, size) != 0) {
        constexpr char error[] = "Expected serialized Add(10, 20)";
        return gm_request_respond(request, 1, reinterpret_cast<const uint8_t*>(error),
                                  sizeof(error) - 1);
    }
    return gm_request_respond(request, 0, output, sizeof(output));
}

int serve(Session& session, bool add) {
    while (!session.stopped) {
        gm_request* request = nullptr;
        uint32_t method = 0;
        const uint8_t* data = nullptr;
        size_t size = 0;
        int status = gm_server_receive(session.server, &request, &method, &data, &size);
        if (status == GM_AGAIN) {
            // Both data and EOF wake the listener. Bound recovery from a missed hint.
            status = gm_server_wait(session.server, 1000);
            if (status == GM_OK || status == GM_AGAIN) {
                continue;
            }
        }
        if (status != GM_OK) {
            return status;
        }

        status = reply(request, data, size, add);
        gm_request_close(request);
        if (status != GM_OK && status != GM_DISCONNECTED) {
            return status;
        }
    }
    return GM_OK;
}

} // namespace

int main() {
    // Match worker-control.ts so both benchmarks use the same launch path.
    char control[1 + sizeof("gomapper-") + 2 * 24]{};
    for (size_t offset = 0; offset < sizeof(control) - 1;) {
        const auto n = read(3, control + offset, sizeof(control) - 1 - offset);
        if (n < 0 && errno == EINTR) {
            continue;
        }
        if (n <= 0) {
            return EXIT_FAILURE;
        }
        offset += n;
    }
    const char* mode = std::getenv("GO_MAPPER_BENCH_REPLY");
    const bool add = mode && std::strcmp(mode, "add") == 0;
    auto session = std::make_shared<Session>();
    const auto limit = static_cast<uint8_t>(control[0]);
    if (gm_server_open_limit(control + 1, &session->server, limit) != GM_OK) {
        std::fputs("Cannot start native benchmark worker\n", stderr);
        return EXIT_FAILURE;
    }

    std::thread parent(watch_parent, std::weak_ptr<Session>(session));
    const int status = serve(*session, add);
    if (status != GM_OK) {
        // A failed server must exit even while its parent is awaiting a reply.
        parent.detach();
        std::fprintf(stderr, "Native benchmark worker failed (%d)\n", status);
        return EXIT_FAILURE;
    }
    parent.join();
    return EXIT_SUCCESS;
}
