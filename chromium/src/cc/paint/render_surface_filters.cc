// Copyright 2012 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "cc/paint/render_surface_filters.h"

#include <stddef.h>

#include <algorithm>
#include <array>
#include <utility>

#include "base/compiler_specific.h"
#include "base/containers/span.h"
#include "base/no_destructor.h"
#include "base/numerics/angle_conversions.h"
#include "cc/paint/filter_operation.h"
#include "cc/paint/filter_operations.h"
#include "cc/paint/paint_filter.h"
#include "third_party/skia/include/core/SkColorFilter.h"
#include "third_party/skia/include/core/SkData.h"
#include "third_party/skia/include/core/SkRegion.h"
#include "third_party/skia/include/core/SkString.h"
#include "third_party/skia/include/effects/SkImageFilters.h"
#include "third_party/skia/include/effects/SkRuntimeEffect.h"
#include "ui/gfx/geometry/rect.h"
#include "ui/gfx/geometry/skia_conversions.h"

namespace cc {

namespace {

void GetBrightnessMatrix(float amount, base::span<float, 20> matrix) {
  // Spec implementation
  // (http://dvcs.w3.org/hg/FXTF/raw-file/tip/filters/index.html#brightnessEquivalent)
  // <feFunc[R|G|B] type="linear" slope="[amount]">
  std::ranges::fill(matrix, 0.0f);
  matrix[0] = matrix[6] = matrix[12] = amount;
  matrix[18] = 1.f;
}

void GetSaturatingBrightnessMatrix(float amount, base::span<float, 20> matrix) {
  // Legacy implementation used by internal clients.
  // <feFunc[R|G|B] type="linear" intercept="[amount]"/>
  std::ranges::fill(matrix, 0.0f);
  matrix[0] = matrix[6] = matrix[12] = matrix[18] = 1.f;
  matrix[4] = matrix[9] = matrix[14] = amount;
}

void GetContrastMatrix(float amount, base::span<float, 20> matrix) {
  std::ranges::fill(matrix, 0.0f);
  matrix[0] = matrix[6] = matrix[12] = amount;
  matrix[4] = matrix[9] = matrix[14] = (-0.5f * amount + 0.5f);
  matrix[18] = 1.f;
}

void GetSaturateMatrix(float amount, base::span<float, 20> matrix) {
  // Note, these values are computed to ensure MatrixNeedsClamping is false
  // for amount in [0..1]
  matrix[0] = 0.213f + 0.787f * amount;
  matrix[1] = 0.715f - 0.715f * amount;
  matrix[2] = 1.f - (matrix[0] + matrix[1]);
  matrix[3] = matrix[4] = 0.f;
  matrix[5] = 0.213f - 0.213f * amount;
  matrix[6] = 0.715f + 0.285f * amount;
  matrix[7] = 1.f - (matrix[5] + matrix[6]);
  matrix[8] = matrix[9] = 0.f;
  matrix[10] = 0.213f - 0.213f * amount;
  matrix[11] = 0.715f - 0.715f * amount;
  matrix[12] = 1.f - (matrix[10] + matrix[11]);
  matrix[13] = matrix[14] = 0.f;
  matrix[15] = matrix[16] = matrix[17] = matrix[19] = 0.f;
  matrix[18] = 1.f;
}

void GetHueRotateMatrix(float hue, base::span<float, 20> matrix) {
  float cos_hue = cosf(base::DegToRad(hue));
  float sin_hue = sinf(base::DegToRad(hue));
  matrix[0] = 0.213f + cos_hue * 0.787f - sin_hue * 0.213f;
  matrix[1] = 0.715f - cos_hue * 0.715f - sin_hue * 0.715f;
  matrix[2] = 0.072f - cos_hue * 0.072f + sin_hue * 0.928f;
  matrix[3] = matrix[4] = 0.f;
  matrix[5] = 0.213f - cos_hue * 0.213f + sin_hue * 0.143f;
  matrix[6] = 0.715f + cos_hue * 0.285f + sin_hue * 0.140f;
  matrix[7] = 0.072f - cos_hue * 0.072f - sin_hue * 0.283f;
  matrix[8] = matrix[9] = 0.f;
  matrix[10] = 0.213f - cos_hue * 0.213f - sin_hue * 0.787f;
  matrix[11] = 0.715f - cos_hue * 0.715f + sin_hue * 0.715f;
  matrix[12] = 0.072f + cos_hue * 0.928f + sin_hue * 0.072f;
  matrix[13] = matrix[14] = 0.f;
  matrix[15] = matrix[16] = matrix[17] = 0.f;
  matrix[18] = 1.f;
  matrix[19] = 0.f;
}

void GetInvertMatrix(float amount, base::span<float, 20> matrix) {
  std::ranges::fill(matrix, 0.0f);
  matrix[0] = matrix[6] = matrix[12] = 1.f - 2.f * amount;
  matrix[4] = matrix[9] = matrix[14] = amount;
  matrix[18] = 1.f;
}

void GetOpacityMatrix(float amount, base::span<float, 20> matrix) {
  std::ranges::fill(matrix, 0.0f);
  matrix[0] = matrix[6] = matrix[12] = 1.f;
  matrix[18] = amount;
}

void GetGrayscaleMatrix(float amount, base::span<float, 20> matrix) {
  // Note, these values are computed to ensure MatrixNeedsClamping is false
  // for amount in [0..1]
  matrix[0] = 0.2126f + 0.7874f * amount;
  matrix[1] = 0.7152f - 0.7152f * amount;
  matrix[2] = 1.f - (matrix[0] + matrix[1]);
  matrix[3] = matrix[4] = 0.f;

  matrix[5] = 0.2126f - 0.2126f * amount;
  matrix[6] = 0.7152f + 0.2848f * amount;
  matrix[7] = 1.f - (matrix[5] + matrix[6]);
  matrix[8] = matrix[9] = 0.f;

  matrix[10] = 0.2126f - 0.2126f * amount;
  matrix[11] = 0.7152f - 0.7152f * amount;
  matrix[12] = 1.f - (matrix[10] + matrix[11]);
  matrix[13] = matrix[14] = 0.f;

  matrix[15] = matrix[16] = matrix[17] = matrix[19] = 0.f;
  matrix[18] = 1.f;
}

void GetSepiaMatrix(float amount, base::span<float, 20> matrix) {
  matrix[0] = 0.393f + 0.607f * amount;
  matrix[1] = 0.769f - 0.769f * amount;
  matrix[2] = 0.189f - 0.189f * amount;
  matrix[3] = matrix[4] = 0.f;

  matrix[5] = 0.349f - 0.349f * amount;
  matrix[6] = 0.686f + 0.314f * amount;
  matrix[7] = 0.168f - 0.168f * amount;
  matrix[8] = matrix[9] = 0.f;

  matrix[10] = 0.272f - 0.272f * amount;
  matrix[11] = 0.534f - 0.534f * amount;
  matrix[12] = 0.131f + 0.869f * amount;
  matrix[13] = matrix[14] = 0.f;

  matrix[15] = matrix[16] = matrix[17] = matrix[19] = 0.f;
  matrix[18] = 1.f;
}

sk_sp<PaintFilter> CreateMatrixImageFilter(const float matrix[20],
                                           sk_sp<PaintFilter> input) {
  return sk_make_sp<ColorFilterPaintFilter>(ColorFilter::MakeMatrix(matrix),
                                            std::move(input));
}

// Wraps an SkRuntimeEffect-backed SkImageFilter for Viz SkiaRenderer execution.
class MdrSkslPaintFilter final : public OneInputPaintFilter {
 public:
  MdrSkslPaintFilter(sk_sp<SkImageFilter> sk_filter, sk_sp<PaintFilter> input)
      : OneInputPaintFilter(PaintFilter::Type::kShader,
                            std::move(input),
                            nullptr) {
    cached_sk_filter_ = std::move(sk_filter);
  }
  ~MdrSkslPaintFilter() override = default;

  size_t SerializedSize() const override {
    return BaseSerializedSize().ValueOrDie();
  }

 protected:
  sk_sp<PaintFilter> SnapshotWithImagesInternal(
      ImageProvider* image_provider) const override {
    return sk_ref_sp(const_cast<MdrSkslPaintFilter*>(this));
  }
};

// Cached SkRuntimeEffect instances per MDR preset ID (1..10).
sk_sp<SkRuntimeEffect> GetMdrRuntimeEffect(int32_t preset_id) {
  static constexpr const char* kEInkSksl = R"(
    uniform shader content;
    uniform float4 params;
    half4 main(float2 coord) {
      half4 src = content.eval(coord);
      float a = max(float(src.a), 0.0001);
      float3 rgb = float3(src.rgb) / a;
      float intensity = clamp(params.x, 0.0, 1.0);
      float luma = dot(rgb, float3(0.2126, 0.7152, 0.0722));
      float contrast = 1.28 + 0.25 * params.y;
      float c = clamp((luma - 0.5) * contrast + 0.52, 0.0, 1.0);
      float bx = mod(floor(coord.x), 4.0);
      float by = mod(floor(coord.y), 4.0);
      float x0 = mod(bx, 2.0);
      float y0 = mod(by, 2.0);
      float x1 = floor(bx * 0.5);
      float y1 = floor(by * 0.5);
      float b0 = mod(x0 * 2.0 + y0 * 3.0, 4.0);
      float b1 = mod(x1 * 2.0 + y1 * 3.0, 4.0);
      float bayer = (b1 + 4.0 * b0) / 16.0 - 0.5;
      float grain = (fract(sin(dot(floor(coord), float2(12.9898, 78.233))) *
                           43758.5453) - 0.5) * 0.025;
      float q = clamp(floor((c + bayer * 0.055) * 15.0 + 0.5) / 15.0 + grain,
                      0.0, 1.0);
      float3 ink = float3(0.11, 0.11, 0.105);
      float3 paper = float3(0.935, 0.922, 0.885);
      float3 eink = mix(ink, paper, q);
      float3 out_rgb = mix(rgb, eink, intensity);
      return half4(half3(out_rgb * float(src.a)), src.a);
    }
  )";

  static constexpr const char* kCrtSksl = R"(
    uniform shader content;
    uniform float4 params;
    uniform float2 resolution;
    half4 main(float2 coord) {
      float intensity = clamp(params.x, 0.0, 1.0);
      float ca = clamp((1.1 + params.y * 0.8) * intensity, 0.0, 2.0);
      half4 base = content.eval(coord);
      half4 cr = content.eval(coord + float2(ca, 0.0));
      half4 cb = content.eval(coord - float2(ca, 0.0));
      float a = max(float(base.a), 0.0001);
      float3 rgb = float3(float(cr.r), float(base.g), float(cb.b)) / a;
      float scan_amp = (0.18 + 0.10 * params.z) * intensity;
      float scan = 1.0 - scan_amp * (0.5 + 0.5 * sin(coord.y * 3.14159265));
      float triad = 1.0 - 0.04 * intensity *
                    (0.5 + 0.5 * sin(coord.x * 2.0943951));
      float3 glow = max(rgb - float3(0.65), float3(0.0)) * (0.20 * intensity);
      float2 uv = (resolution.x > 1.0 && resolution.y > 1.0)
                      ? (coord / resolution)
                      : float2(0.5, 0.5);
      float2 d = uv - float2(0.5, 0.5);
      float vig = clamp(1.0 - dot(d, d) * (0.55 * intensity), 0.35, 1.0);
      float3 crt = clamp((rgb * scan * triad + glow) * vig, 0.0, 1.0);
      float3 orig = float3(base.rgb) / a;
      float3 out_rgb = mix(orig, crt, intensity);
      return half4(half3(out_rgb * float(base.a)), base.a);
    }
  )";

  static constexpr const char* kFrostedWhiteKeySksl = R"(
    uniform float4 params;
    half4 main(half4 inColor) {
      float a = float(inColor.a);
      if (a <= 0.0001) {
        return inColor;
      }
      float3 rgb = float3(inColor.rgb) / a;
      float intensity = clamp(params.x, 0.0, 1.0);
      float luma = dot(rgb, float3(0.2126, 0.7152, 0.0722));
      float maxc = max(rgb.r, max(rgb.g, rgb.b));
      float minc = min(rgb.r, min(rgb.g, rgb.b));
      float sat = (maxc > 0.001) ? ((maxc - minc) / maxc) : 0.0;
      float luma_thresh = clamp(0.94 - params.y * 0.06, 0.80, 0.98);
      float white_key = smoothstep(luma_thresh - 0.03, luma_thresh, luma) *
                        (1.0 - smoothstep(0.05, 0.08, sat));
      float target_alpha = mix(1.0, clamp(0.68 - params.z * 0.25, 0.25, 0.90),
                               intensity);
      float new_a = a * mix(1.0, target_alpha, white_key);
      return half4(half3(rgb * new_a), half(new_a));
    }
  )";

  // Vienot/Machado CVD simulation (presets 4, 5, 6) with NaN-safe sRGB<->linear.
  static constexpr const char* kProtanopiaSksl = R"(
    uniform float4 params;
    float3 toLin(float3 c) {
      return c * (c * (c * 0.305306011 + 0.682171111) + 0.012522878);
    }
    float3 toSrgb(float3 c) {
      float3 s1 = sqrt(c);
      float3 s2 = sqrt(s1);
      float3 s3 = sqrt(s2);
      return clamp(0.662002687 * s1 + 0.684122060 * s2 -
                   0.323583601 * s3 - 0.022541147 * c, 0.0, 1.0);
    }
    half4 main(half4 inColor) {
      float a = float(inColor.a);
      if (a <= 0.0001) return inColor;
      float3 rgb = clamp(float3(inColor.rgb) / a, 0.0, 1.0);
      float3 lin = toLin(rgb);
      float3 sim_lin = clamp(float3(
          0.152286 * lin.r + 1.052583 * lin.g - 0.204868 * lin.b,
          0.114503 * lin.r + 0.786281 * lin.g + 0.099216 * lin.b,
          -0.003882 * lin.r - 0.048116 * lin.g + 1.051998 * lin.b), 0.0, 1.0);
      float3 out_rgb = mix(rgb, toSrgb(sim_lin), clamp(params.x, 0.0, 1.0));
      return half4(half3(out_rgb * a), inColor.a);
    }
  )";

  static constexpr const char* kDeuteranopiaSksl = R"(
    uniform float4 params;
    float3 toLin(float3 c) {
      return c * (c * (c * 0.305306011 + 0.682171111) + 0.012522878);
    }
    float3 toSrgb(float3 c) {
      float3 s1 = sqrt(c);
      float3 s2 = sqrt(s1);
      float3 s3 = sqrt(s2);
      return clamp(0.662002687 * s1 + 0.684122060 * s2 -
                   0.323583601 * s3 - 0.022541147 * c, 0.0, 1.0);
    }
    half4 main(half4 inColor) {
      float a = float(inColor.a);
      if (a <= 0.0001) return inColor;
      float3 rgb = clamp(float3(inColor.rgb) / a, 0.0, 1.0);
      float3 lin = toLin(rgb);
      float3 sim_lin = clamp(float3(
          0.367322 * lin.r + 0.860646 * lin.g - 0.227968 * lin.b,
          0.280085 * lin.r + 0.672501 * lin.g + 0.047413 * lin.b,
          -0.011820 * lin.r + 0.042940 * lin.g + 0.968881 * lin.b), 0.0, 1.0);
      float3 out_rgb = mix(rgb, toSrgb(sim_lin), clamp(params.x, 0.0, 1.0));
      return half4(half3(out_rgb * a), inColor.a);
    }
  )";

  static constexpr const char* kTritanopiaSksl = R"(
    uniform float4 params;
    float3 toLin(float3 c) {
      return c * (c * (c * 0.305306011 + 0.682171111) + 0.012522878);
    }
    float3 toSrgb(float3 c) {
      float3 s1 = sqrt(c);
      float3 s2 = sqrt(s1);
      float3 s3 = sqrt(s2);
      return clamp(0.662002687 * s1 + 0.684122060 * s2 -
                   0.323583601 * s3 - 0.022541147 * c, 0.0, 1.0);
    }
    half4 main(half4 inColor) {
      float a = float(inColor.a);
      if (a <= 0.0001) return inColor;
      float3 rgb = clamp(float3(inColor.rgb) / a, 0.0, 1.0);
      float3 lin = toLin(rgb);
      float3 sim_lin = clamp(float3(
          1.255528 * lin.r - 0.076749 * lin.g - 0.178779 * lin.b,
          -0.078411 * lin.r + 0.930809 * lin.g + 0.147602 * lin.b,
          0.004733 * lin.r + 0.691367 * lin.g + 0.303900 * lin.b), 0.0, 1.0);
      float3 out_rgb = mix(rgb, toSrgb(sim_lin), clamp(params.x, 0.0, 1.0));
      return half4(half3(out_rgb * a), inColor.a);
    }
  )";

  // Real LMS Daltonization error-redistribution shaders (presets 7, 8, 9).
  static constexpr const char* kDaltonizeProtanSksl = R"(
    uniform float4 params;
    half4 main(half4 inColor) {
      float a = float(inColor.a);
      if (a <= 0.0001) return inColor;
      float3 rgb = clamp(float3(inColor.rgb) / a, 0.0, 1.0);
      float L = 17.8824 * rgb.r + 43.5161 * rgb.g + 4.11935 * rgb.b;
      float M = 3.45565 * rgb.r + 27.1554 * rgb.g + 3.86714 * rgb.b;
      float S = 0.0299566 * rgb.r + 0.184309 * rgb.g + 1.46709 * rgb.b;
      float Lp = 2.02344 * M - 2.52581 * S;
      float3 sim = float3(
          0.080944 * Lp - 0.130504 * M + 0.116721 * S,
          -0.0102485 * Lp + 0.0540194 * M - 0.113615 * S,
          -0.000365294 * Lp - 0.00412163 * M + 0.693513 * S);
      float3 err = rgb - sim;
      float3 shift = float3(0.0, 0.7 * err.r + err.g, 0.7 * err.r + err.b);
      float3 out_rgb = clamp(rgb + shift * clamp(params.x, 0.0, 1.0), 0.0, 1.0);
      return half4(half3(out_rgb * a), inColor.a);
    }
  )";

  static constexpr const char* kDaltonizeDeutanSksl = R"(
    uniform float4 params;
    half4 main(half4 inColor) {
      float a = float(inColor.a);
      if (a <= 0.0001) return inColor;
      float3 rgb = clamp(float3(inColor.rgb) / a, 0.0, 1.0);
      float L = 17.8824 * rgb.r + 43.5161 * rgb.g + 4.11935 * rgb.b;
      float M = 3.45565 * rgb.r + 27.1554 * rgb.g + 3.86714 * rgb.b;
      float S = 0.0299566 * rgb.r + 0.184309 * rgb.g + 1.46709 * rgb.b;
      float Md = 0.494207 * L + 1.24827 * S;
      float3 sim = float3(
          0.080944 * L - 0.130504 * Md + 0.116721 * S,
          -0.0102485 * L + 0.0540194 * Md - 0.113615 * S,
          -0.000365294 * L - 0.00412163 * Md + 0.693513 * S);
      float3 err = rgb - sim;
      float3 shift = float3(0.0, 0.7 * err.r + err.g, 0.7 * err.r + err.b);
      float3 out_rgb = clamp(rgb + shift * clamp(params.x, 0.0, 1.0), 0.0, 1.0);
      return half4(half3(out_rgb * a), inColor.a);
    }
  )";

  static constexpr const char* kDaltonizeTritanSksl = R"(
    uniform float4 params;
    half4 main(half4 inColor) {
      float a = float(inColor.a);
      if (a <= 0.0001) return inColor;
      float3 rgb = clamp(float3(inColor.rgb) / a, 0.0, 1.0);
      float L = 17.8824 * rgb.r + 43.5161 * rgb.g + 4.11935 * rgb.b;
      float M = 3.45565 * rgb.r + 27.1554 * rgb.g + 3.86714 * rgb.b;
      float S = 0.0299566 * rgb.r + 0.184309 * rgb.g + 1.46709 * rgb.b;
      float St = -0.395913 * L + 0.801109 * M;
      float3 sim = float3(
          0.080944 * L - 0.130504 * M + 0.116721 * St,
          -0.0102485 * L + 0.0540194 * M - 0.113615 * St,
          -0.000365294 * L - 0.00412163 * M + 0.693513 * St);
      float3 err = rgb - sim;
      float3 shift = float3(err.r + 0.7 * err.b, err.g + 0.7 * err.b, 0.0);
      float3 out_rgb = clamp(rgb + shift * clamp(params.x, 0.0, 1.0), 0.0, 1.0);
      return half4(half3(out_rgb * a), inColor.a);
    }
  )";

  // Low-glare sepia/warm paper reading filter (preset 10).
  static constexpr const char* kWarmPaperSksl = R"(
    uniform float4 params;
    half4 main(half4 inColor) {
      float a = float(inColor.a);
      if (a <= 0.0001) return inColor;
      float3 rgb = clamp(float3(inColor.rgb) / a, 0.0, 1.0);
      float intensity = clamp(params.x, 0.0, 1.0);
      float3 warm_tint = float3(0.96, 0.915, 0.82);
      float3 tinted = rgb * warm_tint + float3(0.025, 0.02, 0.012) * (1.0 - rgb);
      float luma = dot(tinted, float3(0.2126, 0.7152, 0.0722));
      float3 softened = mix(tinted, float3(luma) * warm_tint, 0.12);
      float3 out_rgb = clamp(mix(rgb, softened, intensity), 0.0, 1.0);
      return half4(half3(out_rgb * a), inColor.a);
    }
  )";

  static base::NoDestructor<std::array<sk_sp<SkRuntimeEffect>, 11>> cache([] {
    std::array<sk_sp<SkRuntimeEffect>, 11> effects;
    effects[FilterOperation::kMdrShaderEInk] =
        SkRuntimeEffect::MakeForShader(SkString(kEInkSksl)).effect;
    effects[FilterOperation::kMdrShaderCrt] =
        SkRuntimeEffect::MakeForShader(SkString(kCrtSksl)).effect;
    effects[FilterOperation::kMdrShaderFrostedWhiteKey] =
        SkRuntimeEffect::MakeForColorFilter(SkString(kFrostedWhiteKeySksl))
            .effect;
    effects[FilterOperation::kMdrShaderProtanopia] =
        SkRuntimeEffect::MakeForColorFilter(SkString(kProtanopiaSksl)).effect;
    effects[FilterOperation::kMdrShaderDeuteranopia] =
        SkRuntimeEffect::MakeForColorFilter(SkString(kDeuteranopiaSksl)).effect;
    effects[FilterOperation::kMdrShaderTritanopia] =
        SkRuntimeEffect::MakeForColorFilter(SkString(kTritanopiaSksl)).effect;
    effects[FilterOperation::kMdrShaderDaltonizeProtan] =
        SkRuntimeEffect::MakeForColorFilter(SkString(kDaltonizeProtanSksl))
            .effect;
    effects[FilterOperation::kMdrShaderDaltonizeDeutan] =
        SkRuntimeEffect::MakeForColorFilter(SkString(kDaltonizeDeutanSksl))
            .effect;
    effects[FilterOperation::kMdrShaderDaltonizeTritan] =
        SkRuntimeEffect::MakeForColorFilter(SkString(kDaltonizeTritanSksl))
            .effect;
    effects[FilterOperation::kMdrShaderWarmPaper] =
        SkRuntimeEffect::MakeForColorFilter(SkString(kWarmPaperSksl)).effect;
    return effects;
  }());

  if (preset_id <= 0 || preset_id >= static_cast<int32_t>(cache->size())) {
    return nullptr;
  }
  return (*cache)[static_cast<size_t>(preset_id)];
}

sk_sp<PaintFilter> CreateMdrSkslImageFilter(
    int32_t preset_id,
    const FilterOperation::MdrShaderParams& params,
    const gfx::Rect& layer_bounds,
    sk_sp<PaintFilter> input) {
  sk_sp<SkRuntimeEffect> effect = GetMdrRuntimeEffect(preset_id);
  if (!effect) {
    return input;
  }
  sk_sp<SkImageFilter> sk_input = PaintFilter::GetSkFilter(input.get());
  sk_sp<SkImageFilter> sk_filter;
  if (preset_id == FilterOperation::kMdrShaderEInk ||
      preset_id == FilterOperation::kMdrShaderCrt) {
    SkRuntimeEffectBuilder builder(std::move(effect));
    builder.uniform("params") = params;
    float sample_radius = 0.0f;
    if (preset_id == FilterOperation::kMdrShaderCrt) {
      std::array<float, 2> resolution = {
          static_cast<float>(layer_bounds.width()),
          static_cast<float>(layer_bounds.height())};
      builder.uniform("resolution") = resolution;
      sample_radius = 2.0f;
    }
    sk_filter = SkImageFilters::RuntimeShader(
        builder, sample_radius, "content", std::move(sk_input),
        /*restrictOutputToInputBounds=*/true);
  } else {
    sk_sp<SkData> uniforms =
        SkData::MakeWithCopy(params.data(), sizeof(float) * 4);
    sk_sp<SkColorFilter> cf = effect->makeColorFilter(std::move(uniforms));
    if (cf) {
      sk_filter = SkImageFilters::ColorFilter(std::move(cf),
                                              std::move(sk_input));
    }
  }
  if (!sk_filter) {
    return input;
  }
  return sk_make_sp<MdrSkslPaintFilter>(std::move(sk_filter), std::move(input));
}

}  // namespace

sk_sp<PaintFilter> RenderSurfaceFilters::BuildImageFilter(
    const FilterOperations& filters,
    const gfx::Rect& layer_bounds) {
  sk_sp<PaintFilter> image_filter;
  float matrix[20];
  for (size_t i = 0; i < filters.size(); ++i) {
    const FilterOperation& op = filters.at(i);
    switch (op.type()) {
      case FilterOperation::GRAYSCALE:
        GetGrayscaleMatrix(1.f - op.amount(), matrix);
        image_filter = CreateMatrixImageFilter(matrix, std::move(image_filter));
        break;
      case FilterOperation::SEPIA:
        GetSepiaMatrix(1.f - op.amount(), matrix);
        image_filter = CreateMatrixImageFilter(matrix, std::move(image_filter));
        break;
      case FilterOperation::SATURATE:
        GetSaturateMatrix(op.amount(), matrix);
        image_filter = CreateMatrixImageFilter(matrix, std::move(image_filter));
        break;
      case FilterOperation::HUE_ROTATE:
        GetHueRotateMatrix(op.amount(), matrix);
        image_filter = CreateMatrixImageFilter(matrix, std::move(image_filter));
        break;
      case FilterOperation::INVERT:
        GetInvertMatrix(op.amount(), matrix);
        image_filter = CreateMatrixImageFilter(matrix, std::move(image_filter));
        break;
      case FilterOperation::OPACITY:
        GetOpacityMatrix(op.amount(), matrix);
        image_filter = CreateMatrixImageFilter(matrix, std::move(image_filter));
        break;
      case FilterOperation::BRIGHTNESS:
        GetBrightnessMatrix(op.amount(), matrix);
        image_filter = CreateMatrixImageFilter(matrix, std::move(image_filter));
        break;
      case FilterOperation::CONTRAST:
        GetContrastMatrix(op.amount(), matrix);
        image_filter = CreateMatrixImageFilter(matrix, std::move(image_filter));
        break;
      case FilterOperation::BLUR: {
        // SkImageFilters::Blur requires a crop rect for well-defined tiling
        // behavior when the blur_tile_mode() is not kDecal. When that is not
        // kDecal, setting the crop to the provided layer bounds means that
        // tile mode will be applied to the layer's pixels inside its bounds,
        // but pixels outside its bounds will not be read. Its output will still
        // be cropped to the layer bounds automatically.
        // TODO(b/1451898): The software_renderer does not calculate correct
        // layer bounds (it's always empty), so rely on the legacy clamp
        // handling in Skia for now. Once software_renderer does provide layer
        // bounds, FilterOperations::MapRect could be updated to reflect this
        // cropping, since a clamped blur doesn't actually move pixels.
        SkRect sk_layer_bounds = gfx::RectToSkRect(layer_bounds);
        const PaintFilter::CropRect* crop_rect = nullptr;
        if (!sk_layer_bounds.isEmpty() &&
            op.blur_tile_mode() != SkTileMode::kDecal) {
          crop_rect = &sk_layer_bounds;
        }
        image_filter = sk_make_sp<BlurPaintFilter>(
            op.amount(), op.amount(), op.blur_tile_mode(),
            std::move(image_filter), crop_rect);
        break;
      }
      case FilterOperation::DROP_SHADOW:
        image_filter = sk_make_sp<DropShadowPaintFilter>(
            SkIntToScalar(op.offset().x()), SkIntToScalar(op.offset().y()),
            SkIntToScalar(op.amount()), SkIntToScalar(op.amount()),
            op.drop_shadow_color(),
            DropShadowPaintFilter::ShadowMode::kDrawShadowAndForeground,
            std::move(image_filter));
        break;
      case FilterOperation::COLOR_MATRIX:
        image_filter = CreateMatrixImageFilter(op.matrix().data(),
                                               std::move(image_filter));
        break;
      case FilterOperation::ZOOM: {
        DCHECK_GE(op.amount(), 1.0);
        // ZOOM limits its output to the layer bounds automatically, so if it's
        // empty, then it produces nothing (regardless of prior filter ops).
        if (layer_bounds.IsEmpty()) {
          image_filter = nullptr;
        } else {
          image_filter = sk_make_sp<MagnifierPaintFilter>(
              gfx::RectToSkRect(layer_bounds), op.amount(), op.zoom_inset(),
              std::move(image_filter));
        }
        break;
      }
      case FilterOperation::SATURATING_BRIGHTNESS:
        GetSaturatingBrightnessMatrix(op.amount(), matrix);
        image_filter = CreateMatrixImageFilter(matrix, std::move(image_filter));
        break;
      case FilterOperation::REFERENCE: {
        if (!op.image_filter())
          break;

        sk_sp<ColorFilter> cf;
        bool has_input = false;
        if (op.image_filter()->type() == PaintFilter::Type::kColorFilter &&
            !op.image_filter()->GetCropRect()) {
          auto* color_paint_filter =
              static_cast<ColorFilterPaintFilter*>(op.image_filter().get());
          cf = color_paint_filter->color_filter();
          has_input = !!color_paint_filter->input();
        }

        if (cf && !has_input) {
          image_filter = sk_make_sp<ColorFilterPaintFilter>(
              std::move(cf), std::move(image_filter));
        } else if (image_filter) {
          image_filter = sk_make_sp<ComposePaintFilter>(
              op.image_filter(), std::move(image_filter));
        } else {
          image_filter = op.image_filter();
        }
        break;
      }
      case FilterOperation::ALPHA_THRESHOLD: {
        SkRegion region;
        for (const gfx::Rect& rect : op.shape())
          region.op(gfx::RectToSkIRect(rect), SkRegion::kUnion_Op);
        image_filter = sk_make_sp<AlphaThresholdPaintFilter>(
            region, std::move(image_filter));
        break;
      }
      case FilterOperation::OFFSET: {
        image_filter = sk_make_sp<OffsetPaintFilter>(
            SkIntToScalar(op.offset().x()), SkIntToScalar(op.offset().y()),
            std::move(image_filter));
        break;
      }
      case FilterOperation::MDR_SKSL_SHADER: {
        image_filter = CreateMdrSkslImageFilter(
            op.mdr_shader_id(), op.mdr_shader_params(), layer_bounds,
            std::move(image_filter));
        break;
      }
    }
  }
  return image_filter;
}

}  // namespace cc
