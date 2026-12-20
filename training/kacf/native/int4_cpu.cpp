#include <torch/extension.h>
#include <ATen/Parallel.h>
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <string>
#include <vector>

#if (defined(__x86_64__) || defined(__i386__)) && (defined(__GNUC__) || defined(__clang__))
#include <immintrin.h>
#define KILN_X86_TARGETS 1
#define KILN_AVX2_TARGET __attribute__((target("avx2")))
#define KILN_AVX512_TARGET __attribute__((target("avx2,avx512f")))
#else
#define KILN_X86_TARGETS 0
#define KILN_AVX2_TARGET
#define KILN_AVX512_TARGET
#endif

#if defined(__aarch64__)
#include <arm_neon.h>
#define KILN_ARM_NEON 1
#else
#define KILN_ARM_NEON 0
#endif

static inline int32_t unpack_signed_int4(const uint8_t* row, int64_t feature) {
    const uint8_t byte = row[feature >> 1];
    int32_t value = (feature & 1)
        ? static_cast<int32_t>((byte >> 4) & 0x0F)
        : static_cast<int32_t>(byte & 0x0F);
    return value >= 8 ? value - 16 : value;
}

#if KILN_X86_TARGETS
static bool cpu_has_avx512f() {
    static const bool supported = []() {
        __builtin_cpu_init();
        return __builtin_cpu_supports("avx512f") && __builtin_cpu_supports("avx2");
    }();
    return supported;
}

static bool cpu_has_avx2() {
    static const bool supported = []() {
        __builtin_cpu_init();
        return __builtin_cpu_supports("avx2");
    }();
    return supported;
}

KILN_AVX2_TARGET
static float dot_avx2(
    const float* input, const uint8_t* packed, const float* scale,
    int64_t begin, int64_t end
) {
    __m256 sum = _mm256_setzero_ps();
    int64_t feature = begin;
    for (; feature + 8 <= end; feature += 8) {
        // Load four packed bytes without alignment assumptions, split their
        // low/high nibbles, interleave them into feature order, and sign-extend
        // all eight INT4 values entirely in SIMD registers.
        uint32_t packed_word = 0;
        std::memcpy(&packed_word, packed + (feature >> 1), sizeof(packed_word));
        const __m128i bytes = _mm_cvtsi32_si128(static_cast<int>(packed_word));
        const __m128i nibble_mask = _mm_set1_epi8(0x0F);
        const __m128i low_bytes = _mm_and_si128(bytes, nibble_mask);
        const __m128i high_bytes = _mm_and_si128(_mm_srli_epi16(bytes, 4), nibble_mask);
        const __m128i low_values = _mm_cvtepu8_epi32(low_bytes);
        const __m128i high_values = _mm_cvtepu8_epi32(high_bytes);
        const __m128i even_features = _mm_unpacklo_epi32(low_values, high_values);
        const __m128i odd_features = _mm_unpackhi_epi32(low_values, high_values);
        __m256i qints = _mm256_set_m128i(odd_features, even_features);
        const __m256i negative = _mm256_cmpgt_epi32(qints, _mm256_set1_epi32(7));
        qints = _mm256_sub_epi32(
            qints, _mm256_and_si256(negative, _mm256_set1_epi32(16))
        );
        const __m256 qf = _mm256_cvtepi32_ps(qints);
        const __m256 xv = _mm256_loadu_ps(input + feature);
        const __m256 sv = _mm256_set1_ps(*scale);
        sum = _mm256_add_ps(sum, _mm256_mul_ps(_mm256_mul_ps(qf, sv), xv));
    }
    alignas(32) float lanes[8];
    _mm256_store_ps(lanes, sum);
    float result = 0.0f;
    for (float lane : lanes) result += lane;
    for (; feature < end; ++feature) {
        result += input[feature] * static_cast<float>(unpack_signed_int4(packed, feature)) * (*scale);
    }
    return result;
}

KILN_AVX512_TARGET
static float dot_avx512(
    const float* input, const uint8_t* packed, const float* scale,
    int64_t begin, int64_t end
) {
    __m512 sum = _mm512_setzero_ps();
    int64_t feature = begin;
    const __m512i order = _mm512_setr_epi32(
        0, 8, 1, 9, 2, 10, 3, 11, 4, 12, 5, 13, 6, 14, 7, 15
    );
    for (; feature + 16 <= end; feature += 16) {
        // Sixteen features occupy eight packed bytes. Expand each nibble
        // stream to eight 32-bit lanes, interleave, then sign-extend in SIMD.
        uint64_t packed_word = 0;
        std::memcpy(&packed_word, packed + (feature >> 1), sizeof(packed_word));
        const __m128i bytes = _mm_cvtsi64_si128(static_cast<long long>(packed_word));
        const __m128i nibble_mask = _mm_set1_epi8(0x0F);
        const __m128i low_bytes = _mm_and_si128(bytes, nibble_mask);
        const __m128i high_bytes = _mm_and_si128(_mm_srli_epi16(bytes, 4), nibble_mask);
        const __m256i low_values = _mm256_cvtepu8_epi32(low_bytes);
        const __m256i high_values = _mm256_cvtepu8_epi32(high_bytes);
        __m512i streams = _mm512_castsi256_si512(low_values);
        streams = _mm512_inserti64x4(streams, high_values, 1);
        __m512i qints = _mm512_permutexvar_epi32(order, streams);
        const __mmask16 negative = _mm512_cmpgt_epi32_mask(qints, _mm512_set1_epi32(7));
        qints = _mm512_mask_sub_epi32(qints, negative, qints, _mm512_set1_epi32(16));
        const __m512 qf = _mm512_cvtepi32_ps(qints);
        const __m512 xv = _mm512_loadu_ps(input + feature);
        const __m512 sv = _mm512_set1_ps(*scale);
        sum = _mm512_add_ps(sum, _mm512_mul_ps(_mm512_mul_ps(qf, sv), xv));
    }
    alignas(64) float lanes[16];
    _mm512_store_ps(lanes, sum);
    float result = 0.0f;
    for (float lane : lanes) result += lane;
    for (; feature < end; ++feature) {
        result += input[feature] * static_cast<float>(unpack_signed_int4(packed, feature)) * (*scale);
    }
    return result;
}

#endif

#if KILN_ARM_NEON
// AArch64 guarantees Advanced SIMD (NEON), so no optional runtime ISA probe
// or global -march=native build flag is required.
static float dot_neon(
    const float* input, const uint8_t* packed, const float* scale,
    int64_t begin, int64_t end
) {
    float32x4_t sum_low = vdupq_n_f32(0.0f);
    float32x4_t sum_high = vdupq_n_f32(0.0f);
    int64_t feature = begin;
    const uint8x8_t nibble_mask = vdup_n_u8(0x0F);
    const uint8x8_t sign_threshold = vdup_n_u8(7);
    const uint8x8_t sign_value = vdup_n_u8(16);
    const float32x4_t scale_vector = vdupq_n_f32(*scale);

    for (; feature + 8 <= end; feature += 8) {
        uint32_t packed_word = 0;
        std::memcpy(&packed_word, packed + (feature >> 1), sizeof(packed_word));
        const uint8x8_t bytes = vreinterpret_u8_u32(vdup_n_u32(packed_word));
        const uint8x8_t low = vand_u8(bytes, nibble_mask);
        const uint8x8_t high = vand_u8(vshr_n_u8(bytes, 4), nibble_mask);
        const uint8x8x2_t interleaved = vzip_u8(low, high);
        const uint8x8_t unsigned_values = interleaved.val[0];
        const uint8x8_t negative = vcgt_u8(unsigned_values, sign_threshold);
        const uint8x8_t signed_bits = vsub_u8(
            unsigned_values, vand_u8(negative, sign_value)
        );
        const int8x8_t signed_values = vreinterpret_s8_u8(signed_bits);

        const int16x8_t wide16 = vmovl_s8(signed_values);
        const int32x4_t low32 = vmovl_s16(vget_low_s16(wide16));
        const int32x4_t high32 = vmovl_s16(vget_high_s16(wide16));
        const float32x4_t q_low = vcvtq_f32_s32(low32);
        const float32x4_t q_high = vcvtq_f32_s32(high32);
        const float32x4_t x_low = vld1q_f32(input + feature);
        const float32x4_t x_high = vld1q_f32(input + feature + 4);
        sum_low = vmlaq_f32(sum_low, vmulq_f32(q_low, scale_vector), x_low);
        sum_high = vmlaq_f32(sum_high, vmulq_f32(q_high, scale_vector), x_high);
    }

    float lanes[8];
    vst1q_f32(lanes, sum_low);
    vst1q_f32(lanes + 4, sum_high);
    float result = 0.0f;
    for (float lane : lanes) result += lane;
    for (; feature < end; ++feature) {
        result += input[feature] * static_cast<float>(unpack_signed_int4(packed, feature)) * (*scale);
    }
    return result;
}
#endif

torch::Tensor int4_linear_forward(
    torch::Tensor input,
    torch::Tensor packed_weight,
    torch::Tensor scales,
    c10::optional<torch::Tensor> bias,
    int64_t in_features,
    int64_t group_size
) {
    TORCH_CHECK(input.device().is_cpu(), "native INT4 input must be on CPU");
    TORCH_CHECK(packed_weight.device().is_cpu(), "native INT4 weights must be on CPU");
    TORCH_CHECK(scales.device().is_cpu(), "native INT4 scales must be on CPU");
    TORCH_CHECK(input.scalar_type() == torch::kFloat32, "native INT4 currently requires float32 inputs");
    TORCH_CHECK(packed_weight.scalar_type() == torch::kUInt8, "packed INT4 weights must be uint8");
    TORCH_CHECK(scales.scalar_type() == torch::kFloat32, "INT4 scales must be float32");
    TORCH_CHECK(input.dim() >= 1, "input must have at least one dimension");
    TORCH_CHECK(in_features > 0 && input.size(-1) == in_features, "input feature width mismatch");
    TORCH_CHECK(group_size > 0 && group_size % 2 == 0, "group_size must be positive and even");
    TORCH_CHECK(packed_weight.dim() == 2, "packed_weight must be a 2D tensor");
    TORCH_CHECK(scales.dim() == 2, "scales must be a 2D tensor");

    const int64_t out_features = packed_weight.size(0);
    const int64_t padded_features = packed_weight.size(1) * 2;
    const int64_t group_count = scales.size(1);
    TORCH_CHECK(out_features > 0, "packed_weight has no output features");
    TORCH_CHECK(scales.size(0) == out_features, "scale output width mismatch");
    TORCH_CHECK(padded_features >= in_features, "packed weight storage is narrower than input");
    TORCH_CHECK(padded_features == group_count * group_size, "packed weight and scale group shapes disagree");
    if (bias.has_value() && bias->defined()) {
        TORCH_CHECK(bias->device().is_cpu(), "native INT4 bias must be on CPU");
        TORCH_CHECK(bias->scalar_type() == torch::kFloat32, "native INT4 bias must be float32");
        TORCH_CHECK(bias->dim() == 1 && bias->numel() == out_features, "native INT4 bias shape mismatch");
    }

    auto input_contiguous = input.contiguous();
    auto input_rows = input_contiguous.view({-1, in_features});
    auto packed = packed_weight.contiguous();
    auto scale_values = scales.contiguous();
    auto output_sizes = input.sizes().vec();
    output_sizes.back() = out_features;
    auto output = torch::empty(output_sizes, input.options());
    auto output_rows = output.view({-1, out_features});

    const float* input_data = input_rows.data_ptr<float>();
    const uint8_t* packed_data = packed.data_ptr<uint8_t>();
    const float* scale_data = scale_values.data_ptr<float>();
    const float* bias_data = nullptr;
    torch::Tensor bias_contiguous;
    if (bias.has_value() && bias->defined()) {
        bias_contiguous = bias->contiguous();
        bias_data = bias_contiguous.data_ptr<float>();
    }
    float* output_data = output_rows.data_ptr<float>();
    const int64_t rows = input_rows.size(0);
    const int64_t packed_row_bytes = packed.size(1);
#if KILN_X86_TARGETS
    const bool use_avx512 = cpu_has_avx512f();
    const bool use_avx2 = cpu_has_avx2();
#else
    const bool use_avx512 = false;
    const bool use_avx2 = false;
#endif
#if KILN_ARM_NEON
    const bool use_neon = true;
#else
    const bool use_neon = false;
#endif

    at::parallel_for(0, rows * out_features, 0, [&](int64_t begin, int64_t end) {
        for (int64_t linear_index = begin; linear_index < end; ++linear_index) {
            const int64_t row = linear_index / out_features;
            const int64_t out = linear_index % out_features;
            const uint8_t* weight_row = packed_data + out * packed_row_bytes;
            const float* scale_row = scale_data + out * group_count;
            const float* input_row = input_data + row * in_features;
            float accumulator = bias_data ? bias_data[out] : 0.0f;

            for (int64_t group = 0; group < group_count; ++group) {
                const int64_t group_begin = group * group_size;
                const int64_t group_end = std::min(group_begin + group_size, in_features);
                if (group_begin >= group_end) break;
#if KILN_X86_TARGETS
                if (use_avx512 && group_end - group_begin >= 16) {
                    accumulator += dot_avx512(
                        input_row, weight_row, &scale_row[group],
                        group_begin, group_end
                    );
                    continue;
                }
                if (use_avx2 && group_end - group_begin >= 8) {
                    accumulator += dot_avx2(
                        input_row, weight_row, &scale_row[group],
                        group_begin, group_end
                    );
                    continue;
                }
#endif
#if KILN_ARM_NEON
                if (use_neon && group_end - group_begin >= 8) {
                    accumulator += dot_neon(
                        input_row, weight_row, &scale_row[group],
                        group_begin, group_end
                    );
                    continue;
                }
#endif
                for (int64_t feature = group_begin; feature < group_end; ++feature) {
                    accumulator += input_row[feature]
                        * static_cast<float>(unpack_signed_int4(weight_row, feature))
                        * scale_row[group];
                }
            }
            output_data[linear_index] = accumulator;
        }
    });
    return output;
}

std::string int4_backend_info() {
#if KILN_X86_TARGETS
    if (cpu_has_avx512f()) return "avx512f";
    return cpu_has_avx2() ? "avx2" : "scalar";
#elif KILN_ARM_NEON
    return "neon";
#else
    return "scalar";
#endif
}

PYBIND11_MODULE(TORCH_EXTENSION_NAME, module) {
    module.def("int4_linear_forward", &int4_linear_forward, "Native CPU group-wise INT4 linear forward");
    module.def("int4_backend_info", &int4_backend_info, "Selected native INT4 CPU kernel");
}
