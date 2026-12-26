// Cross-compiler x86-64 runtime ISA dispatcher (MSVC cl.exe + Clang + GCC)
// Automatically selects AVX-512+FMA > AVX2+FMA > baseline SSE2 at startup.

#include "mikiri/core/gemm.hpp"

#include <cstdint>

#if defined(_MSC_VER) && (defined(_M_X64) || defined(_M_AMD64))
#include <immintrin.h>
#include <intrin.h>
#endif

namespace mikiri {

using Kernel = decltype(linear_f32);
Kernel linear_f32_baseline;
Kernel linear_f32_avx2;
Kernel linear_f32_avx512;

namespace {

struct CpuChoice {
    Kernel* fn;
    const char* name;
};

CpuChoice detect_x86_kernel() {
#if defined(_MSC_VER) && (defined(_M_X64) || defined(_M_AMD64))
    int cpu_info[4] = {0, 0, 0, 0};
    __cpuid(cpu_info, 0);
    const int max_leaf = cpu_info[0];
    if (max_leaf >= 7) {
        int leaf1[4] = {0, 0, 0, 0};
        __cpuid(leaf1, 1);
        const bool has_osxsave = (leaf1[2] & (1 << 27)) != 0;
        const bool has_avx = (leaf1[2] & (1 << 28)) != 0;
        const bool has_fma = (leaf1[2] & (1 << 12)) != 0;
        if (has_osxsave && has_avx && has_fma) {
            const uint64_t xcr0 = _xgetbv(0);
            const bool os_ymm = (xcr0 & 0x06ULL) == 0x06ULL;
            const bool os_zmm = (xcr0 & 0xE6ULL) == 0xE6ULL;
            if (os_ymm) {
                int leaf7[4] = {0, 0, 0, 0};
                __cpuidex(leaf7, 7, 0);
                const bool has_avx2 = (leaf7[1] & (1 << 5)) != 0;
                const bool has_avx512f = (leaf7[1] & (1 << 16)) != 0;
                if (has_avx2 && has_avx512f && os_zmm) {
                    return {linear_f32_avx512, "AVX-512"};
                }
                if (has_avx2) {
                    return {linear_f32_avx2, "AVX2"};
                }
            }
        }
    }
    return {linear_f32_baseline, "SSE2"};
#elif defined(__x86_64__) || defined(__amd64__)
    if (__builtin_cpu_supports("avx2") && __builtin_cpu_supports("fma")) {
        if (__builtin_cpu_supports("avx512f")) {
            return {linear_f32_avx512, "AVX-512"};
        }
        return {linear_f32_avx2, "AVX2"};
    }
    return {linear_f32_baseline, "SSE2"};
#else
    return {linear_f32_baseline, "CPU"};
#endif
}

const CpuChoice& active_choice() {
    static const CpuChoice choice = detect_x86_kernel();
    return choice;
}

}  // namespace

void linear_f32(
    int32_t M, int32_t N, int32_t K,
    const float* A, const TensorView& B, const float* bias, float* C, bool add_to_c
) {
    active_choice().fn(M, N, K, A, B, bias, C, add_to_c);
}

}  // namespace mikiri

extern "C" const char* mikiri_desktop_active_isa(void) {
    return mikiri::active_choice().name;
}
