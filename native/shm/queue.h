#pragma once
#include <stdint.h>

#if defined(_WIN32)
#if defined(GM_BUILD_QUEUE)
#define GM_API __declspec(dllexport)
#else
#define GM_API __declspec(dllimport)
#endif
#else
#define GM_API __attribute__((visibility("default")))
#endif

#ifdef __cplusplus
extern "C" {
#endif

typedef struct gm_queue gm_queue;
GM_API gm_queue* gm_open(const char* name, int owner);
GM_API void gm_close(gm_queue* queue);

// One sender and one receiver per endpoint. Status 1 means full or empty,
// negative means a broken session. Received bytes expire on the next read.
GM_API int gm_send(gm_queue* queue, uint32_t id, uint32_t code,
                   const uint8_t* data, uint32_t length);
GM_API int gm_receive(gm_queue* queue, uint32_t* id, uint32_t* code,
                      const uint8_t** data, uint32_t* length);

#ifdef __cplusplus
}
#endif
