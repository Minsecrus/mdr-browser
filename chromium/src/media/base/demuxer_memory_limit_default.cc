// Copyright 2018 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "media/base/demuxer_memory_limit.h"

#include <algorithm>
#include <atomic>
#include <cmath>

#include "base/system/sys_info.h"

namespace media {

namespace {

std::atomic<double> g_mdr_time_dilation_hint{1.0};

double EffectiveMdrBufferScale(double playback_rate) {
  double factor = g_mdr_time_dilation_hint.load(std::memory_order_relaxed);
  if (!std::isfinite(factor) || factor < 1.0) {
    factor = 1.0;
  }
  if (std::isfinite(playback_rate) && playback_rate > factor) {
    factor = playback_rate;
  }
  return std::clamp(factor, 1.0, 160.0);
}

}  // namespace

void SetMdrTimeDilationHint(double factor) {
  if (!std::isfinite(factor)) {
    factor = 1.0;
  }
  g_mdr_time_dilation_hint.store(std::clamp(factor, 0.1, 10.0),
                                 std::memory_order_relaxed);
}

double GetMdrTimeDilationHint() {
  return g_mdr_time_dilation_hint.load(std::memory_order_relaxed);
}

base::ByteSize GetDemuxerStreamAudioMemoryLimitForRate(
    double playback_rate,
    const AudioDecoderConfig* /*audio_config*/) {
  if (base::SysInfo::IsLowEndDevice()) {
    return internal::kDemuxerStreamAudioMemoryLimitLow;
  }
  const double scale = EffectiveMdrBufferScale(playback_rate);
  // Desktop baseline 48 MiB at 1x, scaling smoothly up to 256 MiB at >=16x.
  const uint64_t limit_mb = std::clamp<uint64_t>(
      static_cast<uint64_t>(48.0 + (scale - 1.0) * 14.0), 48, 256);
  return base::MiB(limit_mb);
}

base::ByteSize GetDemuxerStreamVideoMemoryLimitForRate(
    DemuxerType /*demuxer_type*/,
    double playback_rate,
    const VideoDecoderConfig* /*video_config*/) {
  if (base::SysInfo::IsLowEndDevice()) {
    return internal::kDemuxerStreamVideoMemoryLimitLow;
  }
  const double scale = EffectiveMdrBufferScale(playback_rate);
  // Desktop baseline 512 MiB at 1x, scaling smoothly up to 2048 MiB at >=16x.
  const uint64_t limit_mb = std::clamp<uint64_t>(
      static_cast<uint64_t>(512.0 + (scale - 1.0) * 102.4), 512, 2048);
  return base::MiB(limit_mb);
}

base::ByteSize GetDemuxerStreamAudioMemoryLimit(
    const AudioDecoderConfig* audio_config) {
  return GetDemuxerStreamAudioMemoryLimitForRate(GetMdrTimeDilationHint(),
                                                 audio_config);
}

base::ByteSize GetDemuxerStreamVideoMemoryLimit(
    DemuxerType demuxer_type,
    const VideoDecoderConfig* video_config) {
  return GetDemuxerStreamVideoMemoryLimitForRate(
      demuxer_type, GetMdrTimeDilationHint(), video_config);
}

base::ByteSize GetDemuxerMemoryLimit(DemuxerType demuxer_type) {
  return GetDemuxerStreamAudioMemoryLimit(nullptr) +
         GetDemuxerStreamVideoMemoryLimit(demuxer_type, nullptr);
}

}  // namespace media
