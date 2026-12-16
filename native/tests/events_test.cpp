#include "session.hpp"

#include <memory>
#include <thread>

#if defined(__linux__)
#include <pthread.h>
#include <signal.h>

#include <chrono>
#include <future>
#endif

namespace {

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
volatile sig_atomic_t interrupted = 0;

TEST_F(Session, InterruptedWaitDoesNotDisconnectTheWorker) {
    // Go preempts a worker thread with SIGURG, even inside a cgo wait.
    struct sigaction handler{};
    struct sigaction previous{};
    handler.sa_handler = [](int) { interrupted = 1; };
    sigemptyset(&handler.sa_mask);
    ASSERT_EQ(sigaction(SIGURG, &handler, &previous), 0);
    struct RestoreHandler {
        struct sigaction previous;
        ~RestoreHandler() { EXPECT_EQ(sigaction(SIGURG, &previous, nullptr), 0); }
    } restore{previous};

    interrupted = 0;
    const auto waiter = pthread_self();
    std::promise<void> ready;
    std::thread preempt([waiter, &ready] {
        ready.set_value();
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
        EXPECT_EQ(pthread_kill(waiter, SIGURG), 0);
    });

    ready.get_future().wait();
    const auto status = gm_server_wait(server, 100);
    const bool received = interrupted != 0;
    preempt.join();

    ASSERT_TRUE(received);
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

TEST_F(Session, ReverseChannelsRetryWithoutOverwritingUnreadMessages) {
    gm_bus* endpoint = nullptr;
    ASSERT_EQ(gm_bus_open(name.c_str(), 1, &endpoint), GM_OK);
    std::unique_ptr<gm_bus, decltype(&gm_bus_close)> worker(endpoint, gm_bus_close);
    ASSERT_EQ(gm_bus_open(name.c_str(), 0, &endpoint), GM_OK);
    std::unique_ptr<gm_bus, decltype(&gm_bus_close)> host(endpoint, gm_bus_close);

    const uint8_t* data = nullptr;
    size_t size = 0;
    ASSERT_EQ(gm_bus_receive(host.get(), &data, &size), GM_AGAIN);

    for (uint8_t i = 0; i < GM_BUS_CAPACITY; ++i) {
        ASSERT_EQ(gm_bus_publish(worker.get(), &i, 1), GM_OK);
    }
    const uint8_t next = GM_BUS_CAPACITY;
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

    ASSERT_EQ(gm_bus_publish(host.get(), &next, 1), GM_OK);
    gm_client_notify(client);
    ASSERT_EQ(gm_server_wait(server, 100), GM_OK);
    ASSERT_EQ(gm_bus_receive(worker.get(), &data, &size), GM_OK);
    ASSERT_EQ(size, 1u);
    EXPECT_EQ(*data, next);
    gm_bus_release(worker.get());
}

} // namespace
