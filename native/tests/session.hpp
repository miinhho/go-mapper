#pragma once

#include "go_mapper/ipc.h"

#include <gtest/gtest.h>

#include <random>
#include <string>

namespace {

constexpr unsigned window = 32;

class Session : public testing::Test {
  protected:
    const std::string name = "go-mapper-test-" + std::to_string(std::random_device{}());
    gm_server* server = nullptr;
    gm_client* client = nullptr;

    virtual unsigned concurrency() const { return window; }

    void SetUp() override {
        ASSERT_EQ(gm_server_open_limit(name.c_str(), &server, concurrency()), GM_OK);
        ASSERT_EQ(gm_client_open_limit(name.c_str(), &client, concurrency()), GM_OK);
    }

    ~Session() override {
        gm_client_close(client);
        gm_server_close(server);
    }
};

} // namespace
