#include "go_mapper/ipc.h"

#include <gtest/gtest.h>

#include <array>
#include <cstring>
#include <memory>
#include <random>
#include <string>
#include <thread>
#include <vector>

#if defined(__linux__)
#include <pthread.h>
#include <signal.h>
#include <sys/mman.h>
#include <linux/mman.h>
#include <unistd.h>

#include <cerrno>
#include <chrono>
#endif

namespace {

constexpr unsigned window = 32;

class Session : public testing::Test {
  protected:
    std::string name = "go-mapper-test-" + std::to_string(std::random_device{}());
    gm_server* server = nullptr;
    gm_client* client = nullptr;
    std::array<gm_pending*, GM_CONCURRENCY_LIMIT> pending{};
    std::array<gm_request*, GM_CONCURRENCY_LIMIT> requests{};
    const uint8_t* data = nullptr;
    size_t size = 0;
    uint32_t header = 0;

    void SetUp() override {
        ASSERT_EQ(gm_server_open_limit(name.c_str(), &server, window), GM_OK);
        ASSERT_EQ(gm_client_open_limit(name.c_str(), &client, window), GM_OK);
    }

    void TearDown() override {
        for (auto* request : requests) {
            gm_request_close(request);
        }
        for (auto* call : pending) {
            gm_pending_close(call);
        }
        gm_client_close(client);
        gm_server_close(server);
    }
};

TEST_F(Session, WakeBeforeWaitIsLatchedAndDrainedLocally) {
    EXPECT_EQ(gm_server_wait(server, 0), GM_AGAIN);
    EXPECT_EQ(gm_client_wait(client, 1), GM_AGAIN);
    gm_server_wake(server);
    gm_server_wake(server);
    EXPECT_EQ(gm_client_wait(client, 0), GM_AGAIN);
    EXPECT_EQ(gm_server_wait(server, 0), GM_OK);
    EXPECT_EQ(gm_server_wait(server, 0), GM_AGAIN);
    gm_client_wake(client);
    EXPECT_EQ(gm_client_wait(client, 100), GM_OK);
    EXPECT_EQ(gm_client_wait(client, 0), GM_AGAIN);
}

#if defined(__linux__)
TEST_F(Session, ResponsePagesAreBackedBeforeTheEncoderWrites) {
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &pending[0]), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_OK);
    const auto page = static_cast<size_t>(sysconf(_SC_PAGESIZE));
    uint8_t* output = nullptr;
    ASSERT_EQ(gm_request_loan(requests[0], 4 * page, &output), GM_OK);
    auto* first = output - reinterpret_cast<uintptr_t>(output) % page;
    // Probe MADV_POPULATE_WRITE on the header page only. Older kernels lack it.
    if (madvise(first, page, MADV_POPULATE_WRITE) != 0) {
        ASSERT_EQ(errno, EINVAL);
        GTEST_SKIP() << "MADV_POPULATE_WRITE is unavailable";
    }
    std::array<unsigned char, 3> pages{};
    ASSERT_EQ(mincore(first + page, pages.size() * page, pages.data()), 0);
    for (auto flags : pages) {
        EXPECT_EQ(flags & 1, 1);
    }
}

TEST_F(Session, InterruptedWaitDoesNotDisconnectTheWorker) {
    // Go preempts a worker thread with SIGURG, even inside a cgo wait.
    struct sigaction handler{};
    struct sigaction previous{};
    handler.sa_handler = [](int) {};
    sigemptyset(&handler.sa_mask);
    ASSERT_EQ(sigaction(SIGURG, &handler, &previous), 0);
    const auto waiter = pthread_self();
    std::thread preempt([waiter] {
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
        EXPECT_EQ(pthread_kill(waiter, SIGURG), 0);
    });
    const auto status = gm_server_wait(server, 100);
    preempt.join();
    ASSERT_EQ(sigaction(SIGURG, &previous, nullptr), 0);
    EXPECT_EQ(status, GM_AGAIN);
    gm_server_wake(server);
    EXPECT_EQ(gm_server_wait(server, 100), GM_OK);
}
#endif

TEST_F(Session, ConcurrentLocalProducersWakeBothWaiters) {
    auto wake = [&] {
        for (int i = 0; i < 32; ++i) {
            gm_server_wake(server);
            gm_client_wake(client);
        }
    };
    std::thread first(wake);
    std::thread second(wake);
    EXPECT_EQ(gm_server_wait(server, 1000), GM_OK);
    EXPECT_EQ(gm_client_wait(client, 1000), GM_OK);
    first.join();
    second.join();
}

TEST_F(Session, ADirectLoanIsPublishedOnlyOnceAtCommit) {
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &pending[0]), GM_OK);
    ASSERT_EQ(gm_server_wait(server, 100), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_OK);
    auto* request = requests[0];
    uint8_t* output = nullptr;
    EXPECT_EQ(gm_request_commit(request, 1), GM_INVALID);
    EXPECT_EQ(gm_request_loan(request, 1, nullptr), GM_INVALID);
    EXPECT_EQ(gm_request_loan(request, size_t{GM_MAX_PAYLOAD} + 1, &output), GM_INVALID);
    constexpr size_t length = (1 << 20) + 77;
    ASSERT_EQ(gm_request_loan(request, length, &output), GM_OK);
    ASSERT_NE(output, nullptr);
    std::memset(output, 43, length);
    uint8_t* duplicate = nullptr;
    EXPECT_EQ(gm_request_loan(request, 1, &duplicate), GM_INVALID);
    EXPECT_EQ(gm_client_wait(client, 0), GM_AGAIN);
    EXPECT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_AGAIN);
    ASSERT_EQ(gm_request_commit(request, 59), GM_OK);
    EXPECT_EQ(gm_request_commit(request, 59), GM_INVALID);
    EXPECT_EQ(gm_request_loan(request, 1, &duplicate), GM_INVALID);
    ASSERT_EQ(gm_client_wait(client, 100), GM_OK);
    ASSERT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 59u);
    ASSERT_EQ(size, length);
    EXPECT_EQ(data[0], 43);
    EXPECT_EQ(data[length - 1], 43);
}

TEST_F(Session, UnreadRepliesDoNotPolluteReusedChannels) {
    for (uint32_t i = 0; i < 4 * window; ++i) {
        ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &pending[0]), GM_OK);
        ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_OK);
        ASSERT_EQ(gm_request_respond(requests[0], i, nullptr, 0), GM_OK);
        EXPECT_EQ(gm_request_respond(requests[0], i, nullptr, 0), GM_INVALID);
        if (i % 2) {
            ASSERT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_OK);
            EXPECT_EQ(header, i);
            EXPECT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_INVALID);
        }
        gm_pending_close(pending[0]);
        pending[0] = nullptr;
        gm_request_close(requests[0]);
        requests[0] = nullptr;
    }
}

TEST_F(Session, AnErrorReplyReplacesAnUnfinishedLoan) {
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &pending[0]), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_OK);
    uint8_t* output = nullptr;
    ASSERT_EQ(gm_request_loan(requests[0], 512, &output), GM_OK);
    const uint8_t error = 7;
    ASSERT_EQ(gm_request_respond(requests[0], 1, &error, 1), GM_OK);
    ASSERT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 1u);
    ASSERT_EQ(size, 1u);
    EXPECT_EQ(*data, error);
}

TEST_F(Session, PressureRejectsOnlyTheAffectedCall) {
    for (size_t i = 0; i < 2; ++i) {
        ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &pending[i]), GM_OK);
        ASSERT_EQ(gm_server_receive(server, &requests[i], &header, &data, &size), GM_OK);
        const uint32_t code = i == 0 ? GM_REPLY_SHM_FULL : 0;
        ASSERT_EQ(gm_request_respond(requests[i], code, nullptr, 0), GM_OK);
        EXPECT_EQ(gm_pending_receive(pending[i], &header, &data, &size),
                  i == 0 ? GM_SHM_FULL : GM_OK);
    }
}

TEST_F(Session, EmptyLoanCommitsAnEmptyMessage) {
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &pending[0]), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_OK);
    uint8_t* output = nullptr;
    ASSERT_EQ(gm_request_loan(requests[0], 0, &output), GM_OK);
    ASSERT_EQ(gm_request_commit(requests[0], 0), GM_OK);
    ASSERT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_OK);
    EXPECT_EQ(size, 0u);
}

TEST_F(Session, RepliesCanCompleteInReverseOrder) {
    ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_AGAIN);
    for (uint8_t i = 0; i < 2; ++i) {
        ASSERT_EQ(gm_client_send(client, i, &i, 1, &pending[i]), GM_OK);
        ASSERT_EQ(gm_pending_receive(pending[i], &header, &data, &size), GM_AGAIN);
    }
    for (uint8_t i = 0; i < 2; ++i) {
        ASSERT_EQ(gm_server_receive(server, &requests[i], &header, &data, &size), GM_OK);
        EXPECT_EQ(header, i);
        ASSERT_EQ(size, 1u);
        EXPECT_EQ(*data, i);
    }
    ASSERT_EQ(gm_request_respond(requests[1], 42, nullptr, 0), GM_OK);
    EXPECT_EQ(gm_request_respond(requests[1], 42, nullptr, 0), GM_INVALID);
    ASSERT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_AGAIN);
    ASSERT_EQ(gm_pending_receive(pending[1], &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 42u);
    EXPECT_EQ(size, 0u);

    ASSERT_EQ(gm_request_respond(requests[0], 0, nullptr, 0), GM_OK);
    gm_request_close(requests[0]);
    requests[0] = nullptr;
    ASSERT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 0u);
}

TEST_F(Session, InvalidOutputArgumentsLeaveTheNextRequestIntact) {
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, nullptr), GM_INVALID);
    ASSERT_EQ(gm_client_send(client, 2, nullptr, 0, &pending[0]), GM_OK);
    EXPECT_EQ(gm_server_receive(server, nullptr, &header, &data, &size), GM_INVALID);
    EXPECT_EQ(gm_server_receive(server, &requests[0], nullptr, &data, &size), GM_INVALID);
    ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 2u);
    ASSERT_EQ(gm_request_respond(requests[0], 0, nullptr, 0), GM_OK);
    EXPECT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_OK);
}

TEST_F(Session, BoundsAndBorrowedLifetimes) {
    constexpr auto too_large = static_cast<size_t>(GM_MAX_PAYLOAD) + 1;
    std::vector<uint8_t> input(2 * 1024 * 1024 + 33, 7);
    EXPECT_EQ(gm_client_send(client, 1, nullptr, 1, &pending[0]), GM_INVALID);
    EXPECT_EQ(gm_client_send(client, 1, input.data(), too_large, &pending[0]), GM_INVALID);
    ASSERT_EQ(gm_client_send(client, 1, input.data(), input.size(), &pending[0]), GM_OK);
    input.front() = 55;
    ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_OK);
    ASSERT_EQ(size, input.size());
    EXPECT_EQ(*data, 7);
    EXPECT_EQ(gm_request_respond(requests[0], 0, data, too_large), GM_INVALID);
    ASSERT_EQ(gm_request_respond(requests[0], 0, data, size), GM_OK);
    ASSERT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_OK);
    input.front() = 7;
    ASSERT_EQ(size, input.size());
    EXPECT_EQ(std::memcmp(data, input.data(), size), 0);
    EXPECT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_INVALID);
}

TEST_F(Session, LargeLoansCanOverlapSmallRequestsAndReplies) {
    const std::vector<uint8_t> large(2 * 1024 * 1024, 42);
    const uint8_t small = 17;
    ASSERT_EQ(gm_client_send(client, 0, &small, 1, &pending[0]), GM_OK);
    ASSERT_EQ(gm_client_send(client, 1, large.data(), large.size(), &pending[1]), GM_OK);
    ASSERT_EQ(gm_client_send(client, 2, &small, 1, &pending[2]), GM_OK);

    for (uint32_t i = 0; i < 3; ++i) {
        ASSERT_EQ(gm_server_receive(server, &requests[i], &header, &data, &size), GM_OK);
        ASSERT_EQ(header, i);
        ASSERT_EQ(size, i == 1 ? large.size() : 1u);
        ASSERT_EQ(gm_request_respond(requests[i], i, data, size), GM_OK);
    }
    for (auto i : {2, 1, 0}) {
        ASSERT_EQ(gm_pending_receive(pending[i], &header, &data, &size), GM_OK);
        EXPECT_EQ(header, static_cast<uint32_t>(i));
        ASSERT_EQ(size, i == 1 ? large.size() : 1u);
        EXPECT_EQ(std::memcmp(data, i == 1 ? large.data() : &small, size), 0);
    }
}

TEST_F(Session, DroppingPendingCancelsTheRequest) {
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &pending[0]), GM_OK);
    ASSERT_EQ(gm_server_wait(server, 100), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_OK);
    EXPECT_EQ(size, 0u);
    ASSERT_EQ(gm_request_status(requests[0]), GM_OK);
    uint8_t* output = nullptr;
    ASSERT_EQ(gm_request_loan(requests[0], 1, &output), GM_OK);
    *output = 9;
    gm_pending_close(pending[0]);
    pending[0] = nullptr;
    EXPECT_EQ(gm_server_wait(server, 100), GM_OK);
    EXPECT_EQ(gm_request_commit(requests[0], 1), GM_DISCONNECTED);
    EXPECT_EQ(gm_request_status(requests[0]), GM_DISCONNECTED);
    EXPECT_EQ(gm_request_respond(requests[0], 0, nullptr, 0), GM_DISCONNECTED);
}

TEST_F(Session, DroppingRequestDisconnectsThePendingCall) {
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &pending[0]), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_OK);
    uint8_t* output = nullptr;
    ASSERT_EQ(gm_request_loan(requests[0], 1, &output), GM_OK);
    gm_request_close(requests[0]);
    requests[0] = nullptr;
    EXPECT_EQ(gm_client_wait(client, 100), GM_OK);
    EXPECT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_DISCONNECTED);
}

TEST_F(Session, CanceledRequestsCanFillTheQueueWithoutDisconnectingTheWorker) {
    for (uint32_t i = 0; i < window; ++i) {
        ASSERT_EQ(gm_client_send(client, i, nullptr, 0, &pending[0]), GM_OK);
        gm_pending_close(pending[0]);
        pending[0] = nullptr;
    }

    const uint8_t input = 17;
    ASSERT_EQ(gm_client_send(client, 1234, &input, 1, &pending[0]), GM_AGAIN);
    ASSERT_EQ(pending[0], nullptr);
    // The first receive drains canceled requests without invoking user code.
    ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_AGAIN);
    ASSERT_EQ(gm_client_send(client, 1234, &input, 1, &pending[0]), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 1234u);
    ASSERT_EQ(gm_request_respond(requests[0], 0, data, size), GM_OK);
    ASSERT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_OK);
    ASSERT_EQ(size, 1u);
    EXPECT_EQ(*data, input);
    EXPECT_EQ(gm_server_receive(server, &requests[1], &header, &data, &size), GM_AGAIN);
}

class Window : public Session, public testing::WithParamInterface<unsigned> {
    void SetUp() override {
        ASSERT_EQ(gm_server_open_limit(name.c_str(), &server, GetParam()), GM_OK);
        ASSERT_EQ(gm_client_open_limit(name.c_str(), &client, GetParam()), GM_OK);
    }
};

INSTANTIATE_TEST_SUITE_P(Concurrency, Window, testing::Values(1, window, window + 1));

TEST_P(Window, OverloadDoesNotEvictEarlierRequests) {
    for (uint32_t i = 0; i < GetParam(); ++i) {
        ASSERT_EQ(gm_client_send(client, i, nullptr, 0, &pending[i]), GM_OK);
    }
    gm_pending* extra = nullptr;
    EXPECT_EQ(gm_client_send(client, 1234, nullptr, 0, &extra), GM_AGAIN);
    gm_pending_close(extra);
    for (uint32_t i = 0; i < GetParam(); ++i) {
        ASSERT_EQ(gm_server_receive(server, &requests[i], &header, &data, &size), GM_OK);
        EXPECT_EQ(header, i);
    }

    ASSERT_EQ(gm_request_respond(requests[0], 0, nullptr, 0), GM_OK);
    gm_request_close(requests[0]);
    requests[0] = nullptr;
    ASSERT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_OK);
    gm_pending_close(pending[0]);
    pending[0] = nullptr;
    ASSERT_EQ(gm_client_send(client, 1234, nullptr, 0, &pending[0]), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 1234u);
}

TEST_F(Session, ReverseChannelsRetryWithoutOverwritingUnreadMessages) {
    gm_bus* endpoint = nullptr;
    ASSERT_EQ(gm_bus_open(name.c_str(), 1, &endpoint), GM_OK);
    std::unique_ptr<gm_bus, decltype(&gm_bus_close)> worker(endpoint, gm_bus_close);
    ASSERT_EQ(gm_bus_open(name.c_str(), 0, &endpoint), GM_OK);
    std::unique_ptr<gm_bus, decltype(&gm_bus_close)> host(endpoint, gm_bus_close);
    ASSERT_EQ(gm_bus_receive(host.get(), &data, &size), GM_AGAIN);
    uint8_t next = 0;
    while (next < 100 && gm_bus_publish(worker.get(), &next, 1) == GM_OK) {
        ++next;
    }
    ASSERT_GT(next, 0);
    ASSERT_LT(next, 100);
    ASSERT_EQ(gm_bus_publish(worker.get(), &next, 1), GM_AGAIN);
    gm_server_notify(server);
    ASSERT_EQ(gm_client_wait(client, 100), GM_OK);
    for (uint8_t i = 0; i < next; ++i) {
        ASSERT_EQ(gm_bus_receive(host.get(), &data, &size), GM_OK);
        ASSERT_EQ(size, 1u);
        EXPECT_EQ(*data, i);
        EXPECT_EQ(gm_bus_receive(host.get(), &data, &size), GM_INVALID);
        gm_bus_release(host.get());
    }
    ASSERT_EQ(gm_bus_publish(worker.get(), &next, 1), GM_OK);
    ASSERT_EQ(gm_bus_receive(host.get(), &data, &size), GM_OK);
    ASSERT_EQ(size, 1u);
    EXPECT_EQ(*data, next);
    gm_bus_release(host.get());
    EXPECT_EQ(gm_bus_receive(host.get(), &data, &size), GM_AGAIN);
    EXPECT_EQ(gm_bus_publish(host.get(), &next, 1), GM_OK);
    gm_client_notify(client);
    ASSERT_EQ(gm_server_wait(server, 100), GM_OK);
    ASSERT_EQ(gm_bus_receive(worker.get(), &data, &size), GM_OK);
    ASSERT_EQ(size, 1u);
    EXPECT_EQ(*data, next);
    gm_bus_release(worker.get());
}

TEST_F(Session, ServiceHasOneOwnerAndCanBeRecreated) {
    gm_server* duplicate = nullptr;
    EXPECT_EQ(gm_server_open_limit(name.c_str(), &duplicate, window), GM_ERROR);
    gm_server_close(duplicate);
    gm_client_close(client);
    client = nullptr;
    gm_server_close(server);
    server = nullptr;
    ASSERT_EQ(gm_client_open_limit(name.c_str(), &client, window), GM_OK);
    EXPECT_EQ(gm_client_send(client, 1, nullptr, 0, &pending[0]), GM_DISCONNECTED);
    EXPECT_EQ(gm_client_send(client, GM_CONNECT, nullptr, 0, &pending[0]), GM_AGAIN);
    ASSERT_EQ(gm_server_open_limit(name.c_str(), &server, window), GM_OK);
    // Consume the startup hint before submitting. Progress requires no second hint.
    ASSERT_EQ(gm_client_wait(client, 100), GM_OK);
    ASSERT_EQ(gm_client_send(client, GM_CONNECT, nullptr, 0, &pending[0]), GM_OK);
    EXPECT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_AGAIN);
    EXPECT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_AGAIN);
    EXPECT_EQ(requests[0], nullptr);
    ASSERT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 0u);
    EXPECT_EQ(size, 0u);
    ASSERT_EQ(gm_client_send(client, UINT32_MAX, nullptr, 0, &pending[1]), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &requests[1], &header, &data, &size), GM_OK);
    EXPECT_EQ(header, UINT32_MAX);
}

} // namespace
