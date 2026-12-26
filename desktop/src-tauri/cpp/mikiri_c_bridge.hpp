#pragma once

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

const char* mikiri_desktop_active_isa(void);

void* mikiri_desktop_load_file(const char* path, char** out_err);
void mikiri_desktop_free_model(void* handle);

char* mikiri_desktop_eval_round_batch(
    const void* handle,
    int32_t seat,
    int32_t east_only,
    const char* bot,
    int32_t top_k,
    int32_t with_outcome,
    int32_t mask_private,
    const char* events_json,
    char** out_err
);

char* mikiri_desktop_eval_whatif(
    const void* handle,
    int32_t seat,
    int32_t east_only,
    const char* bot,
    int32_t top_k,
    int32_t mask_private,
    const char* events_json,
    char** out_err
);

void mikiri_desktop_free_string(char* ptr);

#ifdef __cplusplus
}
#endif
