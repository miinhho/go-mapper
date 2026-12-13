#include "go_mapper/ipc.h"

#include <gtest/gtest.h>

#include <array>
#include <cstring>
#include <random>
#include <string>
#include <vector>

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
    ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_OK);
    EXPECT_EQ(size, 0u);
    ASSERT_EQ(gm_request_status(requests[0]), GM_OK);
    gm_pending_close(pending[0]);
    pending[0] = nullptr;
    EXPECT_EQ(gm_request_status(requests[0]), GM_DISCONNECTED);
    EXPECT_EQ(gm_request_respond(requests[0], 0, nullptr, 0), GM_DISCONNECTED);
}

TEST_F(Session, DroppingRequestDisconnectsThePendingCall) {
    ASSERT_EQ(gm_client_send(client, 1, nullptr, 0, &pending[0]), GM_OK);
    ASSERT_EQ(gm_server_receive(server, &requests[0], &header, &data, &size), GM_OK);
    gm_request_close(requests[0]);
    requests[0] = nullptr;
    EXPECT_EQ(gm_pending_receive(pending[0], &header, &data, &size), GM_DISCONNECTED);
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
    EXPECT_EQ(gm_client_open(name.c_str(), &client), GM_DISCONNECTED);
    EXPECT_EQ(gm_server_open(name.c_str(), &server), GM_OK);
}

} // namespace
