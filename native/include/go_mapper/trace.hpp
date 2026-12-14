#pragma once

#ifdef GM_BENCH_TRACE
#include <atomic>
#include <cstdint>
#include <cstdlib>
#include <ctime>
#include <fstream>
#include <string>
#include <vector>

namespace mapper::bench {

// One serial benchmark per process. A Go dispatcher can migrate between
// threads. The final unmeasured call flushes each series outside the sample.
class Series {
    std::vector<int64_t> values;
    std::atomic<size_t> next{0};

  public:
    Series() {
        if (const auto* count = std::getenv("GO_MAPPER_BENCH_COUNT")) {
            values.resize(std::stoul(count));
        }
    }

    void mark(const char* name) {
        if (values.empty()) {
            return;
        }
        const auto i = next.fetch_add(1, std::memory_order_relaxed);
        if (i < values.size()) {
            timespec now{};
            clock_gettime(CLOCK_MONOTONIC, &now);
            values[i] = now.tv_sec * 1000000000LL + now.tv_nsec;
        } else if (i == values.size()) {
            if (const auto* dir = std::getenv("GO_MAPPER_BENCH_TRACE")) {
                std::ofstream out(std::string(dir) + "/" + name);
                for (auto value : values) {
                    out << value << '\n';
                }
            }
        }
    }
};
} // namespace mapper::bench

#define GM_MARK(name, method)                                                                      \
    do {                                                                                           \
        static mapper::bench::Series series;                                                       \
        if ((method) != GM_CONNECT) {                                                              \
            series.mark(#name);                                                                    \
        }                                                                                          \
    } while (false)
#else
#define GM_MARK(name, method) ((void)0)
#endif
