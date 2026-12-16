#include "session.hpp"

#include <array>
#include <cstring>
#include <utility>
#include <vector>

namespace {

// Local calls release both handles before their session, including on fatal assertions.
struct Call {
    gm_pending* pending = nullptr;
    gm_request* request = nullptr;

    Call() = default;
    Call(const Call&) = delete;
    Call& operator=(const Call&) = delete;
    ~Call() {
        closeRequest();
        closePending();
    }

    void closeRequest() { gm_request_close(std::exchange(request, nullptr)); }
    void closePending() { gm_pending_close(std::exchange(pending, nullptr)); }
};

class Ipc : public Session {
  protected:
    const uint8_t* data = nullptr;
    size_t size = 0;
    uint32_t header = 0;
};

TEST_F(Ipc, ADirectLoanIsPublishedOnlyOnceAtCommit) {
    Call call;
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &call.pending), GM_OK);
    ASSERT_EQ(gm_server_wait(server, 100), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &call.request, &header, &data, &size), GM_OK);
    auto* request = call.request;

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
    EXPECT_EQ(gm_pending_receive(call.pending, &header, &data, &size), GM_AGAIN);

    ASSERT_EQ(gm_request_commit(request, 59), GM_OK);
    EXPECT_EQ(gm_request_commit(request, 59), GM_INVALID);
    EXPECT_EQ(gm_request_loan(request, 1, &duplicate), GM_INVALID);
    ASSERT_EQ(gm_client_wait(client, 100), GM_OK);
    ASSERT_EQ(gm_pending_receive(call.pending, &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 59u);
    ASSERT_EQ(size, length);
    EXPECT_EQ(data[0], 43);
    EXPECT_EQ(data[length - 1], 43);
}

class SingleSlot : public Ipc {
    unsigned concurrency() const override { return 1; }
};

TEST_F(SingleSlot, UnreadReplyDoesNotPolluteTheNextCall) {
    {
        Call abandoned;
        ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &abandoned.pending), GM_OK);
        ASSERT_EQ(gm_server_receive(server, &abandoned.request, &header, &data, &size), GM_OK);
        ASSERT_EQ(gm_request_respond(abandoned.request, 1, nullptr, 0), GM_OK);
        abandoned.closePending();
    }

    Call next;
    ASSERT_EQ(gm_client_send(client, 2, nullptr, 0, &next.pending), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &next.request, &header, &data, &size), GM_OK);
    ASSERT_EQ(gm_request_respond(next.request, 2, nullptr, 0), GM_OK);
    ASSERT_EQ(gm_pending_receive(next.pending, &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 2u);
}

TEST_F(Ipc, AnErrorReplyReplacesAnUnfinishedLoan) {
    Call call;
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &call.pending), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &call.request, &header, &data, &size), GM_OK);

    uint8_t* output = nullptr;
    ASSERT_EQ(gm_request_loan(call.request, 512, &output), GM_OK);

    const uint8_t error = 7;
    ASSERT_EQ(gm_request_respond(call.request, 1, &error, 1), GM_OK);
    ASSERT_EQ(gm_pending_receive(call.pending, &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 1u);
    ASSERT_EQ(size, 1u);
    EXPECT_EQ(*data, error);
}

TEST_F(Ipc, SharedMemoryErrorIsScopedToTheAffectedCall) {
    std::array<Call, 2> calls;
    for (auto& current : calls) {
        ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &current.pending), GM_OK);
        ASSERT_EQ(gm_server_receive(server, &current.request, &header, &data, &size), GM_OK);
    }

    ASSERT_EQ(gm_request_respond(calls[0].request, GM_REPLY_SHM_FULL, nullptr, 0), GM_OK);
    ASSERT_EQ(gm_request_respond(calls[1].request, 0, nullptr, 0), GM_OK);
    EXPECT_EQ(gm_pending_receive(calls[0].pending, &header, &data, &size), GM_SHM_FULL);
    EXPECT_EQ(gm_pending_receive(calls[1].pending, &header, &data, &size), GM_OK);
}

TEST_F(Ipc, EmptyLoanCommitsAnEmptyMessage) {
    Call call;
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &call.pending), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &call.request, &header, &data, &size), GM_OK);

    uint8_t* output = nullptr;
    ASSERT_EQ(gm_request_loan(call.request, 0, &output), GM_OK);
    ASSERT_EQ(gm_request_commit(call.request, 0), GM_OK);
    ASSERT_EQ(gm_pending_receive(call.pending, &header, &data, &size), GM_OK);
    EXPECT_EQ(size, 0u);
}

TEST_F(Ipc, MixedSizeCallsCanCompleteInReverseOrder) {
    std::array<Call, 3> calls;
    ASSERT_EQ(gm_server_receive(server, &calls[0].request, &header, &data, &size), GM_AGAIN);

    const std::vector<uint8_t> large(2 * 1024 * 1024, 42);
    const uint8_t small = 17;
    ASSERT_EQ(gm_client_send(client, 0, &small, 1, &calls[0].pending), GM_OK);
    ASSERT_EQ(gm_client_send(client, 1, large.data(), large.size(), &calls[1].pending), GM_OK);
    ASSERT_EQ(gm_client_send(client, 2, &small, 1, &calls[2].pending), GM_OK);

    std::array<const uint8_t*, 3> payloads{};
    for (uint32_t i = 0; i < calls.size(); ++i) {
        ASSERT_EQ(gm_server_receive(server, &calls[i].request, &header, &payloads[i], &size), GM_OK);
        ASSERT_EQ(header, i);
        ASSERT_EQ(size, i == 1 ? large.size() : 1u);
    }

    // Keep the received buffers borrowed while later loans grow the underlying pool.
    for (auto i : {2u, 1u, 0u}) {
        auto& current = calls[i];
        const auto length = i == 1 ? large.size() : 1u;
        ASSERT_EQ(gm_request_respond(current.request, i, payloads[i], length), GM_OK);
        EXPECT_EQ(gm_request_respond(current.request, i, nullptr, 0), GM_INVALID);
        current.closeRequest();

        if (i > 0) {
            EXPECT_EQ(gm_pending_receive(calls[0].pending, &header, &data, &size), GM_AGAIN);
        }
    }

    for (uint32_t i = 0; i < calls.size(); ++i) {
        const auto* bytes = i == 1 ? large.data() : &small;
        ASSERT_EQ(gm_pending_receive(calls[i].pending, &header, &data, &size), GM_OK);
        EXPECT_EQ(header, i);
        ASSERT_EQ(size, i == 1 ? large.size() : 1u);
        EXPECT_EQ(std::memcmp(data, bytes, size), 0);
    }
}

TEST_F(Ipc, InvalidOutputArgumentsLeaveTheNextRequestIntact) {
    Call call;
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, nullptr), GM_INVALID);
    ASSERT_EQ(gm_client_send(client, 2, nullptr, 0, &call.pending), GM_OK);
    ASSERT_EQ(gm_server_receive(server, nullptr, &header, &data, &size), GM_INVALID);
    ASSERT_EQ(gm_server_receive(server, &call.request, nullptr, &data, &size), GM_INVALID);
    ASSERT_EQ(gm_server_receive(server, &call.request, &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 2u);
    ASSERT_EQ(gm_request_respond(call.request, 0, nullptr, 0), GM_OK);
    EXPECT_EQ(gm_pending_receive(call.pending, &header, &data, &size), GM_OK);
}

TEST_F(Ipc, BoundsAndBorrowedLifetimes) {
    Call call;
    constexpr auto too_large = static_cast<size_t>(GM_MAX_PAYLOAD) + 1;
    std::vector<uint8_t> input(2 * 1024 * 1024 + 33, 7);
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 1, &call.pending), GM_INVALID);
    ASSERT_EQ(gm_client_send(client, 1, input.data(), too_large, &call.pending), GM_INVALID);
    ASSERT_EQ(gm_client_send(client, 1, input.data(), input.size(), &call.pending), GM_OK);

    input.front() = 55;
    ASSERT_EQ(gm_server_receive(server, &call.request, &header, &data, &size), GM_OK);
    ASSERT_EQ(size, input.size());
    EXPECT_EQ(*data, 7);

    EXPECT_EQ(gm_request_respond(call.request, 0, data, too_large), GM_INVALID);
    ASSERT_EQ(gm_request_respond(call.request, 0, data, size), GM_OK);
    ASSERT_EQ(gm_pending_receive(call.pending, &header, &data, &size), GM_OK);
    input.front() = 7;
    ASSERT_EQ(size, input.size());
    EXPECT_EQ(std::memcmp(data, input.data(), size), 0);
    EXPECT_EQ(gm_pending_receive(call.pending, &header, &data, &size), GM_INVALID);
}

TEST_F(Ipc, DroppingPendingCancelsTheRequest) {
    Call call;
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &call.pending), GM_OK);
    ASSERT_EQ(gm_server_wait(server, 100), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &call.request, &header, &data, &size), GM_OK);
    EXPECT_EQ(size, 0u);
    ASSERT_EQ(gm_request_status(call.request), GM_OK);

    uint8_t* output = nullptr;
    ASSERT_EQ(gm_request_loan(call.request, 1, &output), GM_OK);
    ASSERT_NE(output, nullptr);
    *output = 9;

    call.closePending();
    EXPECT_EQ(gm_server_wait(server, 100), GM_OK);
    EXPECT_EQ(gm_request_commit(call.request, 1), GM_DISCONNECTED);
    EXPECT_EQ(gm_request_status(call.request), GM_DISCONNECTED);
    EXPECT_EQ(gm_request_respond(call.request, 0, nullptr, 0), GM_DISCONNECTED);
}

TEST_F(Ipc, DroppingRequestDisconnectsThePendingCall) {
    Call call;
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &call.pending), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &call.request, &header, &data, &size), GM_OK);

    uint8_t* output = nullptr;
    ASSERT_EQ(gm_request_loan(call.request, 1, &output), GM_OK);

    call.closeRequest();
    EXPECT_EQ(gm_client_wait(client, 100), GM_OK);
    EXPECT_EQ(gm_pending_receive(call.pending, &header, &data, &size), GM_DISCONNECTED);
}

TEST_F(Ipc, CanceledRequestsCanFillTheQueueWithoutDisconnectingTheWorker) {
    for (uint32_t i = 0; i < window; ++i) {
        Call abandoned;
        ASSERT_EQ(gm_client_send(client, i, nullptr, 0, &abandoned.pending), GM_OK);
    }

    Call call;
    const uint8_t input = 17;
    ASSERT_EQ(gm_client_send(client, 1234, &input, 1, &call.pending), GM_AGAIN);
    ASSERT_EQ(call.pending, nullptr);

    // The first receive drains canceled requests without invoking user code.
    ASSERT_EQ(gm_server_receive(server, &call.request, &header, &data, &size), GM_AGAIN);
    ASSERT_EQ(gm_client_send(client, 1234, &input, 1, &call.pending), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &call.request, &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 1234u);
    ASSERT_EQ(gm_request_respond(call.request, 0, data, size), GM_OK);
    ASSERT_EQ(gm_pending_receive(call.pending, &header, &data, &size), GM_OK);
    ASSERT_EQ(size, 1u);
    EXPECT_EQ(*data, input);

    Call extra;
    EXPECT_EQ(gm_server_receive(server, &extra.request, &header, &data, &size), GM_AGAIN);
}

class Window : public Ipc, public testing::WithParamInterface<unsigned> {
    unsigned concurrency() const override { return GetParam(); }
};

INSTANTIATE_TEST_SUITE_P(Concurrency, Window, testing::Values(1u, window, window + 1));

TEST_P(Window, OverloadDoesNotEvictEarlierRequests) {
    std::vector<Call> calls(GetParam());
    for (uint32_t i = 0; i < GetParam(); ++i) {
        ASSERT_EQ(gm_client_send(client, i, nullptr, 0, &calls[i].pending), GM_OK);
    }

    Call extra;
    ASSERT_EQ(gm_client_send(client, 1234, nullptr, 0, &extra.pending), GM_AGAIN);
    ASSERT_EQ(extra.pending, nullptr);
    for (uint32_t i = 0; i < GetParam(); ++i) {
        ASSERT_EQ(gm_server_receive(server, &calls[i].request, &header, &data, &size), GM_OK);
        EXPECT_EQ(header, i);
    }

    auto& first = calls.front();
    ASSERT_EQ(gm_request_respond(first.request, 0, nullptr, 0), GM_OK);
    first.closeRequest();
    ASSERT_EQ(gm_pending_receive(first.pending, &header, &data, &size), GM_OK);
    first.closePending();

    ASSERT_EQ(gm_client_send(client, 1234, nullptr, 0, &extra.pending), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &extra.request, &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 1234u);
}

class ClientFirst : public Ipc {
    void SetUp() override {
        ASSERT_EQ(gm_client_open_limit(name.c_str(), &client, window), GM_OK);
    }
};

TEST_F(ClientFirst, StartupHandshakeIsDistinctFromApplicationMethods) {
    Call call;
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &call.pending), GM_DISCONNECTED);
    ASSERT_EQ(gm_client_send(client, GM_CONNECT, nullptr, 0, &call.pending), GM_AGAIN);
    ASSERT_EQ(gm_server_open_limit(name.c_str(), &server, window), GM_OK);

    // Consume the startup hint before submitting. Progress requires no second hint.
    ASSERT_EQ(gm_client_wait(client, 100), GM_OK);
    ASSERT_EQ(gm_client_send(client, GM_CONNECT, nullptr, 0, &call.pending), GM_OK);
    EXPECT_EQ(gm_pending_receive(call.pending, &header, &data, &size), GM_AGAIN);
    EXPECT_EQ(gm_server_receive(server, &call.request, &header, &data, &size), GM_AGAIN);
    EXPECT_EQ(call.request, nullptr);
    ASSERT_EQ(gm_pending_receive(call.pending, &header, &data, &size), GM_OK);
    EXPECT_EQ(header, 0u);
    EXPECT_EQ(size, 0u);

    Call application;
    ASSERT_EQ(gm_client_send(client, UINT32_MAX, nullptr, 0, &application.pending), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &application.request, &header, &data, &size), GM_OK);
    EXPECT_EQ(header, UINT32_MAX);
}

} // namespace
