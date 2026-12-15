#include "go_mapper/ipc.h"

#include <gtest/gtest.h>

#include <array>
#include <cstring>
#include <random>
#include <string>
#include <thread>
#include <vector>

#if defined(__linux__)
#include <pthread.h>
#include <signal.h>

#include <chrono>
#endif

namespace {

class Session : public testing::Test {
  protected:
    std::string name = "go-mapper-test-" + std::to_string(std::random_device{}());
    gm_server* server = nullptr;
    gm_client* client = nullptr;
    std::array<gm_pending*, GM_MAX_ACTIVE> pending{};
    std::array<gm_request*, GM_MAX_ACTIVE> requests{};
    const uint8_t* data = nullptr;
    size_t size = 0;
    uint32_t header = 0;

    void SetUp() override {
        ASSERT_EQ(gm_server_open(name.c_str(), &server), GM_OK);
        ASSERT_EQ(gm_client_open(name.c_str(), &client), GM_OK);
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

TEST_F(Session, ReleasingAnItemKeepsTheRequestAliveUntilTheTerminalReply) {
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &pending[0]), GM_OK);
    ASSERT_EQ(gm_server_wait(server, 100), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_OK);
    auto* request = requests[0];
    auto* call = pending[0];
    EXPECT_EQ(gm_pending_release(call), GM_INVALID);
    for (uint8_t i = 0; i < 100; ++i) {
        ASSERT_EQ(gm_request_respond(request, GM_REPLY_ITEM, &i, 1), GM_OK);
        ASSERT_EQ(gm_pending_receive(call, &header, &data, &size), GM_OK);
        EXPECT_EQ(header, GM_REPLY_ITEM);
        ASSERT_EQ(size, 1u);
        EXPECT_EQ(*data, i);
        EXPECT_EQ(gm_pending_receive(call, &header, &data, &size), GM_INVALID);
        ASSERT_EQ(gm_pending_release(call), GM_OK);
        ASSERT_EQ(gm_server_wait(server, 100), GM_OK);
        EXPECT_EQ(gm_pending_receive(call, &header, &data, &size), GM_AGAIN);
    }

    ASSERT_EQ(gm_request_respond(request, 0, nullptr, 0), GM_OK);
    EXPECT_EQ(gm_request_respond(request, GM_REPLY_ITEM, nullptr, 0), GM_INVALID);
    gm_request_close(request);
    requests[0] = nullptr;
    ASSERT_EQ(gm_pending_receive(call, &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 0u);
    EXPECT_EQ(gm_pending_release(call), GM_INVALID);
}

TEST_F(Session, FullStreamRejectsItemsAndTerminalRepliesWithoutBlockingOtherCalls) {
    for (size_t i = 0; i < 2; ++i) {
        ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &pending[i]), GM_OK);
        ASSERT_EQ(gm_server_receive(server, &requests[i], &header, &data, &size), GM_OK);
    }
    auto* stream = requests[0];
    ASSERT_EQ(gm_request_respond(stream, GM_REPLY_ITEM, nullptr, 0), GM_OK);
    const uint8_t next = 21;
    ASSERT_EQ(gm_request_respond(stream, GM_REPLY_ITEM, &next, 1), GM_AGAIN);
    EXPECT_EQ(gm_request_commit(stream, GM_REPLY_ITEM), GM_INVALID);
    ASSERT_EQ(gm_request_respond(requests[1], 0, nullptr, 0), GM_OK);
    ASSERT_EQ(gm_pending_receive(pending[1], &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 0u);

    ASSERT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_OK);
    ASSERT_EQ(header, GM_REPLY_ITEM);
    ASSERT_EQ(size, 0u);
    ASSERT_EQ(gm_pending_release(pending[0]), GM_OK);
    ASSERT_EQ(gm_server_wait(server, 100), GM_OK);
    ASSERT_EQ(gm_request_respond(stream, GM_REPLY_ITEM, &next, 1), GM_OK);
    ASSERT_EQ(gm_request_respond(stream, 1, nullptr, 0), GM_AGAIN);
    ASSERT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_OK);
    ASSERT_EQ(header, GM_REPLY_ITEM);
    ASSERT_EQ(size, 1u);
    EXPECT_EQ(*data, next);
    ASSERT_EQ(gm_pending_release(pending[0]), GM_OK);
    ASSERT_EQ(gm_server_wait(server, 100), GM_OK);
    ASSERT_EQ(gm_request_respond(stream, 1, nullptr, 0), GM_OK);
    ASSERT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 1u);
}

TEST_F(Session, OnlyTheMatchingReleaseResumesALoan) {
    for (size_t i = 0; i < 2; ++i) {
        ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &pending[i]), GM_OK);
        ASSERT_EQ(gm_server_receive(server, &requests[i], &header, &data, &size), GM_OK);
        ASSERT_EQ(gm_request_respond(requests[i], GM_REPLY_ITEM, nullptr, 0), GM_OK);
        ASSERT_EQ(gm_pending_receive(pending[i], &header, &data, &size), GM_OK);
    }
    ASSERT_EQ(gm_pending_release(pending[1]), GM_OK);
    ASSERT_EQ(gm_server_wait(server, 100), GM_OK);
    uint8_t* output = nullptr;
    EXPECT_EQ(gm_request_loan(requests[0], 1024, &output), GM_AGAIN);
    EXPECT_EQ(output, nullptr);
    ASSERT_EQ(gm_request_respond(requests[1], 0, nullptr, 0), GM_OK);
    ASSERT_EQ(gm_pending_release(pending[0]), GM_OK);
    ASSERT_EQ(gm_server_wait(server, 100), GM_OK);
    ASSERT_EQ(gm_request_loan(requests[0], 1024, &output), GM_OK);
    ASSERT_NE(output, nullptr);
}

TEST_F(Session, AStaleReleaseCannotOverwriteAnItemInAReusedSlot) {
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &pending[0]), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_OK);
    ASSERT_EQ(gm_request_respond(requests[0], GM_REPLY_ITEM, nullptr, 0), GM_OK);
    ASSERT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_OK);
    ASSERT_EQ(gm_pending_release(pending[0]), GM_OK);
    gm_pending_close(pending[0]);
    pending[0] = nullptr;
    gm_request_close(requests[0]);
    requests[0] = nullptr;

    // Deliver the previous reader's hint after this queue has filled.
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &pending[1]), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &requests[1], &header, &data, &size), GM_OK);
    ASSERT_EQ(gm_request_respond(requests[1], GM_REPLY_ITEM, nullptr, 0), GM_OK);
    ASSERT_EQ(gm_server_wait(server, 100), GM_OK);
    uint8_t* output = nullptr;
    ASSERT_EQ(gm_request_loan(requests[1], 0, &output), GM_OK);
    EXPECT_EQ(gm_request_commit(requests[1], 0), GM_AGAIN);
    ASSERT_EQ(gm_pending_receive(pending[1], &header, &data, &size), GM_OK);
    ASSERT_EQ(header, GM_REPLY_ITEM);
    ASSERT_EQ(gm_pending_release(pending[1]), GM_OK);
    ASSERT_EQ(gm_server_wait(server, 100), GM_OK);
    ASSERT_EQ(gm_request_respond(requests[1], 0, nullptr, 0), GM_OK);
}

TEST_F(Session, CancelingWithBufferedItemsDoesNotPolluteReusedChannels) {
    for (size_t i = 0; i < 4 * GM_MAX_ACTIVE; ++i) {
        ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &pending[0]), GM_OK);
        ASSERT_EQ(gm_server_wait(server, 100), GM_OK);
        ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_OK);
        ASSERT_EQ(gm_request_respond(requests[0], GM_REPLY_ITEM, nullptr, 0), GM_OK);
        if (i % 2) {
            ASSERT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_OK);
        }
        gm_pending_close(pending[0]);
        pending[0] = nullptr;
        EXPECT_EQ(gm_server_wait(server, 100), GM_OK);
        EXPECT_EQ(gm_request_status(requests[0]), GM_DISCONNECTED);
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
    for (uint32_t i = 0; i < GM_MAX_ACTIVE; ++i) {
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

TEST_F(Session, OverloadDoesNotEvictEarlierRequests) {
    for (uint32_t i = 0; i < GM_MAX_ACTIVE; ++i) {
        ASSERT_EQ(gm_client_send(client, i, nullptr, 0, &pending[i]), GM_OK);
    }
    gm_pending* extra = nullptr;
    EXPECT_EQ(gm_client_send(client, 1234, nullptr, 0, &extra), GM_AGAIN);
    gm_pending_close(extra);
    for (uint32_t i = 0; i < GM_MAX_ACTIVE; ++i) {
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

TEST_F(Session, ServiceHasOneOwnerAndCanBeRecreated) {
    gm_server* duplicate = nullptr;
    EXPECT_EQ(gm_server_open(name.c_str(), &duplicate), GM_ERROR);
    gm_server_close(duplicate);
    gm_client_close(client);
    client = nullptr;
    gm_server_close(server);
    server = nullptr;
    ASSERT_EQ(gm_client_open(name.c_str(), &client), GM_OK);
    EXPECT_EQ(gm_client_send(client, 1, nullptr, 0, &pending[0]), GM_DISCONNECTED);
    EXPECT_EQ(gm_client_send(client, GM_CONNECT, nullptr, 0, &pending[0]), GM_AGAIN);
    ASSERT_EQ(gm_server_open(name.c_str(), &server), GM_OK);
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
