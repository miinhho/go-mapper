#if defined(__linux__)
#include "native/src/capacity.hpp"

#include <gtest/gtest.h>

#include <array>
#include <cerrno>
#include <sys/mman.h>
#include <linux/mman.h>

namespace {

class Capacity : public testing::Test {
  protected:
    static constexpr size_t page_count = 5;
    const size_t page = mapper::page_size();
    const size_t length = page_count * page;
    uint8_t* data = nullptr;

    void SetUp() override {
        auto* mapping =
            mmap(nullptr, length, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
        ASSERT_NE(mapping, MAP_FAILED);
        data = static_cast<uint8_t*>(mapping);
    }

    void TearDown() override {
        if (data) {
            EXPECT_EQ(munmap(data, length), 0);
        }
    }
};

TEST_F(Capacity, PreparesEveryPayloadPageBeforeEncoding) {
    // Probe kernel support only on the page that holds the loan header.
    if (madvise(data, page, MADV_POPULATE_WRITE) != 0) {
        ASSERT_EQ(errno, EINVAL);
        GTEST_SKIP() << "Kernel lacks MADV_POPULATE_WRITE";
    }

    std::array<unsigned char, page_count - 1> residency{};
    ASSERT_EQ(mincore(data + page, length - page, residency.data()), 0);
    for (auto flags : residency) {
        ASSERT_EQ(flags & 1, 0);
    }

    // A one-byte header pushes the last byte of the payload onto the final page.
    ASSERT_TRUE(mapper::prepare_payload(data + 1, length - page));
    ASSERT_EQ(mincore(data + page, length - page, residency.data()), 0);
    for (auto flags : residency) {
        EXPECT_EQ(flags & 1, 1);
    }
}

TEST_F(Capacity, RejectsInsufficientSpaceForTheLastPartialPage) {
    EXPECT_FALSE(mapper::fits(data, page + 1, 2 * page - 1));
    EXPECT_TRUE(mapper::fits(data, page + 1, 2 * page));
}

TEST_F(Capacity, ReusesResidentPagesWithoutFreeSpace) {
    for (size_t offset = 0; offset < length; offset += page) {
        data[offset] = 1;
    }

    EXPECT_TRUE(mapper::fits(data, length, 0));
}

TEST_F(Capacity, ChargesOnlyMissingPages) {
    data[0] = 1;
    data[2 * page] = 1;
    data[4 * page] = 1;

    EXPECT_FALSE(mapper::fits(data, length, 2 * page - 1));
    EXPECT_TRUE(mapper::fits(data, length, 2 * page));
}

} // namespace
#endif
