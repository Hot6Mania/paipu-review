// AArch64 NEON L1-Blocked BF16 Panel GEMM (Phase 4A).
// Exact FP32 FMA accumulation order (0.0 numerical diff vs upstream mikiri NEON)
// while widening 4 BF16 weight rows once per 64-row M-block into an L1-resident panel
// (~1.92x faster on real 50MB Miai weights on ARM64 Neoverse-N1).

#include "mikiri/core/gemm.hpp"

#include <algorithm>
#include <stdexcept>

#if defined(__aarch64__) && defined(__ARM_NEON)
#include <arm_neon.h>
#else
#error "gemm_arm64_panel.cpp must only be compiled for AArch64 NEON targets"
#endif

namespace mikiri {
namespace {

inline float32x4_t widen_bf16x4(uint16x4_t bits) {
    return vreinterpretq_f32_u32(vshll_n_u16(bits, 16));
}

struct F32Weights {
    using Element = float;
    static float32x4_t load(const float* p) { return vld1q_f32(p); }
    static float scalar(float v) { return v; }
};

struct BF16Weights {
    using Element = uint16_t;
    static float32x4_t load(const uint16_t* p) { return widen_bf16x4(vld1_u16(p)); }
    static float scalar(uint16_t v) { return bf16_to_f32(v); }
};

template<class W, int Rows, int Columns>
inline void neon_tile(
    int32_t N, int32_t K, const float* A, const typename W::Element* B,
    const float* bias, float* C, bool add_to_c
) {
    float32x4_t sums[Rows][Columns];
    for (int i = 0; i < Rows; ++i) {
        for (int j = 0; j < Columns; ++j) sums[i][j] = vdupq_n_f32(0.0f);
    }
    int32_t k = 0;
    for (; k + 4 <= K; k += 4) {
        float32x4_t x[Rows];
        for (int i = 0; i < Rows; ++i) x[i] = vld1q_f32(A + static_cast<size_t>(i) * K + k);
        for (int j = 0; j < Columns; ++j) {
            const float32x4_t w = W::load(B + static_cast<size_t>(j) * K + k);
            for (int i = 0; i < Rows; ++i) sums[i][j] = vfmaq_f32(sums[i][j], x[i], w);
        }
    }
    float dots[Rows][Columns];
    for (int i = 0; i < Rows; ++i) {
        for (int j = 0; j < Columns; ++j) dots[i][j] = vaddvq_f32(sums[i][j]);
    }
    for (; k < K; ++k) {
        for (int j = 0; j < Columns; ++j) {
            const float w = W::scalar(B[static_cast<size_t>(j) * K + k]);
            for (int i = 0; i < Rows; ++i) dots[i][j] += A[static_cast<size_t>(i) * K + k] * w;
        }
    }
    for (int i = 0; i < Rows; ++i) {
        for (int j = 0; j < Columns; ++j) {
            const float offset = bias ? bias[j] : 0.0f;
            float& out = C[static_cast<size_t>(i) * N + j];
            out = add_to_c ? out + (dots[i][j] + offset) : dots[i][j] + offset;
        }
    }
}

template<class W, int Rows>
void neon_rows(
    int32_t N, int32_t K, const float* A, const typename W::Element* B,
    const float* bias, float* C, bool add_to_c
) {
    constexpr int columns = 4;
    int32_t n = 0;
    for (; n + columns <= N; n += columns) {
        neon_tile<W, Rows, columns>(
            N, K, A, B + static_cast<size_t>(n) * K, bias ? bias + n : nullptr, C + n, add_to_c);
    }
    for (; n < N; ++n) {
        neon_tile<W, Rows, 1>(
            N, K, A, B + static_cast<size_t>(n) * K, bias ? bias + n : nullptr, C + n, add_to_c);
    }
}

template<class W>
void neon_gemm(
    int32_t M, int32_t N, int32_t K,
    const float* A, const typename W::Element* B, const float* bias, float* C, bool add_to_c
) {
    for (; M >= 4; M -= 4) {
        neon_rows<W, 4>(N, K, A, B, bias, C, add_to_c);
        A += 4 * static_cast<size_t>(K);
        C += 4 * static_cast<size_t>(N);
    }
    switch (M) {
        case 3: neon_rows<W, 3>(N, K, A, B, bias, C, add_to_c); break;
        case 2: neon_rows<W, 2>(N, K, A, B, bias, C, add_to_c); break;
        case 1: neon_rows<W, 1>(N, K, A, B, bias, C, add_to_c); break;
    }
}

constexpr int kMaxPanelK = 2048;

inline float32x4_t reduce_4x4_lane(float32x4_t v0, float32x4_t v1, float32x4_t v2, float32x4_t v3) {
    const float32x4_t p01 = vpaddq_f32(v0, v1);
    const float32x4_t p23 = vpaddq_f32(v2, v3);
    return vpaddq_f32(p01, p23);
}

inline void neon_bf16_panel_4x4(
    int32_t N, int32_t K,
    const float* A,
    const float* packed_w,
    float32x4_t bias_vec,
    float* C,
    bool add_to_c
) {
    float32x4_t s00 = vdupq_n_f32(0.0f), s01 = vdupq_n_f32(0.0f), s02 = vdupq_n_f32(0.0f), s03 = vdupq_n_f32(0.0f);
    float32x4_t s10 = vdupq_n_f32(0.0f), s11 = vdupq_n_f32(0.0f), s12 = vdupq_n_f32(0.0f), s13 = vdupq_n_f32(0.0f);
    float32x4_t s20 = vdupq_n_f32(0.0f), s21 = vdupq_n_f32(0.0f), s22 = vdupq_n_f32(0.0f), s23 = vdupq_n_f32(0.0f);
    float32x4_t s30 = vdupq_n_f32(0.0f), s31 = vdupq_n_f32(0.0f), s32 = vdupq_n_f32(0.0f), s33 = vdupq_n_f32(0.0f);

    const float* a0 = A;
    const float* a1 = A + K;
    const float* a2 = A + 2 * K;
    const float* a3 = A + 3 * K;
    const float* wp = packed_w;

    for (int32_t k = 0; k < K; k += 4) {
        const float32x4_t x0 = vld1q_f32(a0 + k);
        const float32x4_t x1 = vld1q_f32(a1 + k);
        const float32x4_t x2 = vld1q_f32(a2 + k);
        const float32x4_t x3 = vld1q_f32(a3 + k);

        const float32x4_t w0 = vld1q_f32(wp + 0);
        const float32x4_t w1 = vld1q_f32(wp + 4);
        const float32x4_t w2 = vld1q_f32(wp + 8);
        const float32x4_t w3 = vld1q_f32(wp + 12);
        wp += 16;

        s00 = vfmaq_f32(s00, x0, w0); s01 = vfmaq_f32(s01, x0, w1); s02 = vfmaq_f32(s02, x0, w2); s03 = vfmaq_f32(s03, x0, w3);
        s10 = vfmaq_f32(s10, x1, w0); s11 = vfmaq_f32(s11, x1, w1); s12 = vfmaq_f32(s12, x1, w2); s13 = vfmaq_f32(s13, x1, w3);
        s20 = vfmaq_f32(s20, x2, w0); s21 = vfmaq_f32(s21, x2, w1); s22 = vfmaq_f32(s22, x2, w2); s23 = vfmaq_f32(s23, x2, w3);
        s30 = vfmaq_f32(s30, x3, w0); s31 = vfmaq_f32(s31, x3, w1); s32 = vfmaq_f32(s32, x3, w2); s33 = vfmaq_f32(s33, x3, w3);
    }

    const float32x4_t r0 = vaddq_f32(reduce_4x4_lane(s00, s01, s02, s03), bias_vec);
    const float32x4_t r1 = vaddq_f32(reduce_4x4_lane(s10, s11, s12, s13), bias_vec);
    const float32x4_t r2 = vaddq_f32(reduce_4x4_lane(s20, s21, s22, s23), bias_vec);
    const float32x4_t r3 = vaddq_f32(reduce_4x4_lane(s30, s31, s32, s33), bias_vec);

    if (add_to_c) {
        vst1q_f32(C + 0 * N, vaddq_f32(vld1q_f32(C + 0 * N), r0));
        vst1q_f32(C + 1 * N, vaddq_f32(vld1q_f32(C + 1 * N), r1));
        vst1q_f32(C + 2 * N, vaddq_f32(vld1q_f32(C + 2 * N), r2));
        vst1q_f32(C + 3 * N, vaddq_f32(vld1q_f32(C + 3 * N), r3));
    } else {
        vst1q_f32(C + 0 * N, r0);
        vst1q_f32(C + 1 * N, r1);
        vst1q_f32(C + 2 * N, r2);
        vst1q_f32(C + 3 * N, r3);
    }
}

void neon_bf16_blocks(
    int32_t M, int32_t N, int32_t K,
    const float* A, const uint16_t* B, const float* bias, float* C, bool add_to_c
) {
    alignas(64) float packed_w[4 * kMaxPanelK];
    const int32_t m_full = M - (M % 4);
    const int32_t n_full = N - (N % 4);

    for (int32_t mb = 0; mb < m_full; mb += 64) {
        const int32_t end = std::min(mb + 64, m_full);
        for (int32_t n = 0; n < n_full; n += 4) {
            const uint16_t* b0 = B + static_cast<size_t>(n + 0) * K;
            const uint16_t* b1 = B + static_cast<size_t>(n + 1) * K;
            const uint16_t* b2 = B + static_cast<size_t>(n + 2) * K;
            const uint16_t* b3 = B + static_cast<size_t>(n + 3) * K;
            float* wp = packed_w;
            for (int32_t k = 0; k < K; k += 4) {
                vst1q_f32(wp + 0, widen_bf16x4(vld1_u16(b0 + k)));
                vst1q_f32(wp + 4, widen_bf16x4(vld1_u16(b1 + k)));
                vst1q_f32(wp + 8, widen_bf16x4(vld1_u16(b2 + k)));
                vst1q_f32(wp + 12, widen_bf16x4(vld1_u16(b3 + k)));
                wp += 16;
            }
            const float32x4_t bvec = bias ? vld1q_f32(bias + n) : vdupq_n_f32(0.0f);
            for (int32_t m = mb; m < end; m += 4) {
                neon_bf16_panel_4x4(
                    N, K,
                    A + static_cast<size_t>(m) * K,
                    packed_w,
                    bvec,
                    C + static_cast<size_t>(m) * N + n,
                    add_to_c
                );
            }
        }
        if (n_full < N) {
            for (int32_t m = mb; m < end; m += 4) {
                for (int32_t n = n_full; n < N; ++n) {
                    neon_tile<BF16Weights, 4, 1>(
                        N, K,
                        A + static_cast<size_t>(m) * K,
                        B + static_cast<size_t>(n) * K,
                        bias ? bias + n : nullptr,
                        C + static_cast<size_t>(m) * N + n,
                        add_to_c
                    );
                }
            }
        }
    }

    const int32_t rem = M - m_full;
    if (rem > 0) {
        const float* a_rem = A + static_cast<size_t>(m_full) * K;
        float* c_rem = C + static_cast<size_t>(m_full) * N;
        switch (rem) {
            case 3: neon_rows<BF16Weights, 3>(N, K, a_rem, B, bias, c_rem, add_to_c); break;
            case 2: neon_rows<BF16Weights, 2>(N, K, a_rem, B, bias, c_rem, add_to_c); break;
            case 1: neon_rows<BF16Weights, 1>(N, K, a_rem, B, bias, c_rem, add_to_c); break;
        }
    }
}

void gemm_nt_f32_f32_impl(
    int32_t M, int32_t N, int32_t K,
    const float* A, const float* B, const float* bias, float* C, bool add_to_c
) {
    neon_gemm<F32Weights>(M, N, K, A, B, bias, C, add_to_c);
}

void gemm_nt_f32_bf16_impl(
    int32_t M, int32_t N, int32_t K,
    const float* A, const uint16_t* B, const float* bias, float* C, bool add_to_c
) {
    if (M >= 12 && N >= 4 && K > 0 && K <= kMaxPanelK && (K % 4) == 0) {
        neon_bf16_blocks(M, N, K, A, B, bias, C, add_to_c);
        return;
    }
    neon_gemm<BF16Weights>(M, N, K, A, B, bias, C, add_to_c);
}

}  // namespace

void linear_f32(
    int32_t M, int32_t N, int32_t K,
    const float* A, const TensorView& B, const float* bias, float* C, bool add_to_c
) {
    if (B.shape.size() != 2 || B.shape[0] != N || B.shape[1] != K) {
        throw std::runtime_error("mikiri: linear_f32 weight shape mismatch");
    }
    if (B.dtype == DType::BF16) {
        gemm_nt_f32_bf16_impl(M, N, K, A, B.bf16(), bias, C, add_to_c);
    } else if (B.dtype == DType::F32) {
        gemm_nt_f32_f32_impl(M, N, K, A, B.f32(), bias, C, add_to_c);
    } else {
        throw std::runtime_error("mikiri: unsupported weight dtype in linear_f32");
    }
}

}  // namespace mikiri
