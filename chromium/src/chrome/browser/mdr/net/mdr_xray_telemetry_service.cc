// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/net/mdr_xray_telemetry_service.h"

#include <algorithm>
#include <utility>

#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "base/time/time.h"
#include "net/base/load_timing_info.h"
#include "net/http/http_response_headers.h"
#include "net/http/http_version.h"

namespace mdr {

namespace {

double DeltaMs(base::TimeTicks start, base::TimeTicks end) {
  if (start.is_null() || end.is_null() || end < start) {
    return 0.0;
  }
  return (end - start).InMillisecondsF();
}

std::string NormalizeProtocolString(const std::string& protocol,
                                    const net::HttpResponseHeaders* headers,
                                    bool was_mocked) {
  const std::string lower = base::ToLowerASCII(protocol);
  if (!protocol.empty() && lower != "unknown" && lower != "unspecified") {
    return protocol;
  }
  if (was_mocked) {
    return "mdr/mock";
  }
  if (headers) {
    const net::HttpVersion ver = headers->GetHttpVersion();
    if (ver.major_value() > 0) {
      if (ver.major_value() == 2) {
        return "h2";
      }
      if (ver.major_value() == 3) {
        return "h3";
      }
      return "http/" + base::NumberToString(ver.major_value()) + "." +
             base::NumberToString(ver.minor_value());
    }
  }
  return "http/1.1";
}

base::DictValue BuildEmptySnapshot() {
  base::DictValue snap;
  snap.Set("url", "");
  snap.Set("protocol", "idle");
  snap.Set("dnsMs", 0.0);
  snap.Set("tcpMs", 0.0);
  snap.Set("tlsMs", 0.0);
  snap.Set("ttfbMs", 0.0);
  snap.Set("downloadMs", 0.0);
  snap.Set("domInteractiveMs", 0.0);
  snap.Set("layoutPaintMs", 0.0);
  snap.Set("sizeBytes", 0.0);
  snap.Set("requestHeaders", base::DictValue());
  snap.Set("headers", base::DictValue());
  snap.Set("corsNotes", base::ListValue());
  snap.Set("cspNotes", base::ListValue());
  snap.Set("cacheNote", "No network requests captured yet");
  snap.Set("entries", base::ListValue());
  return snap;
}

}  // namespace

MdrXrayTelemetryService::ScopedSubscriber::Counter::Counter() = default;
MdrXrayTelemetryService::ScopedSubscriber::Counter::~Counter() = default;

MdrXrayTelemetryService::ScopedSubscriber::ScopedSubscriber() = default;

MdrXrayTelemetryService::ScopedSubscriber::ScopedSubscriber(
    scoped_refptr<Counter> counter)
    : counter_(std::move(counter)) {
  if (counter_) {
    counter_->count.fetch_add(1, std::memory_order_acq_rel);
  }
}

MdrXrayTelemetryService::ScopedSubscriber::ScopedSubscriber(
    ScopedSubscriber&& other) noexcept = default;

MdrXrayTelemetryService::ScopedSubscriber&
MdrXrayTelemetryService::ScopedSubscriber::operator=(
    ScopedSubscriber&& other) noexcept {
  if (this != &other) {
    Reset();
    counter_ = std::move(other.counter_);
  }
  return *this;
}

MdrXrayTelemetryService::ScopedSubscriber::~ScopedSubscriber() {
  Reset();
}

void MdrXrayTelemetryService::ScopedSubscriber::Reset() {
  if (!counter_) {
    return;
  }
  int current = counter_->count.load(std::memory_order_acquire);
  while (current > 0 &&
         !counter_->count.compare_exchange_weak(
             current, current - 1, std::memory_order_acq_rel,
             std::memory_order_acquire)) {
  }
  counter_.reset();
}

MdrXrayTelemetryService::MdrXrayTelemetryService(EventCallback on_event)
    : on_event_(std::move(on_event)),
      subscriber_counter_(base::MakeRefCounted<ScopedSubscriber::Counter>()) {}

MdrXrayTelemetryService::~MdrXrayTelemetryService() = default;

MdrXrayTelemetryService::ScopedSubscriber
MdrXrayTelemetryService::Subscribe() {
  return ScopedSubscriber(subscriber_counter_);
}

void MdrXrayTelemetryService::AddSubscriber() {
  subscriber_counter_->count.fetch_add(1, std::memory_order_acq_rel);
}

void MdrXrayTelemetryService::RemoveSubscriber() {
  int current = subscriber_counter_->count.load(std::memory_order_acquire);
  while (current > 0 &&
         !subscriber_counter_->count.compare_exchange_weak(
             current, current - 1, std::memory_order_acq_rel,
             std::memory_order_acquire)) {
  }
}

bool MdrXrayTelemetryService::HasActiveSubscribers() const {
  return subscriber_counter_->count.load(std::memory_order_acquire) > 0;
}

size_t MdrXrayTelemetryService::ActiveSubscriberCount() const {
  const int count = subscriber_counter_->count.load(std::memory_order_acquire);
  return count > 0 ? static_cast<size_t>(count) : 0u;
}

void MdrXrayTelemetryService::SetRecordingEnabled(bool enabled) {
  recording_enabled_.store(enabled, std::memory_order_release);
}

bool MdrXrayTelemetryService::IsRecordingEnabled() const {
  return recording_enabled_.load(std::memory_order_acquire);
}

bool MdrXrayTelemetryService::IsActive() const {
  return HasActiveSubscribers() || IsRecordingEnabled();
}

std::string MdrXrayTelemetryService::RecordShieldsBlocked(
    int tab_id,
    const std::string& url,
    std::string_view resource_type,
    std::string_view matched_rule) {
  if (!IsActive()) {
    return {};
  }
  base::DictValue meta;
  if (!resource_type.empty()) {
    meta.Set("x-mdr-resource-type", resource_type);
  }
  if (!matched_rule.empty()) {
    meta.Set("x-mdr-shields-rule", matched_rule);
  }
  return RecordResponse(tab_id, url, "GET", "mdr/shields", meta, nullptr,
                        nullptr, /*size_bytes=*/0, /*download_ms=*/0.0,
                        /*from_cache=*/false, /*was_mocked=*/true,
                        /*cors_bypassed=*/false, /*status_override=*/0);
}

std::string MdrXrayTelemetryService::RecordResponse(
    int tab_id,
    const std::string& url,
    const std::string& method,
    const std::string& protocol,
    const base::DictValue& request_headers,
    const net::HttpResponseHeaders* headers,
    const net::LoadTimingInfo* timing,
    int64_t size_bytes,
    double download_ms,
    bool from_cache,
    bool was_mocked,
    bool cors_bypassed,
    int status_override) {
  const std::string event_id =
      "xray_" +
      base::NumberToString(next_event_id_.fetch_add(1, std::memory_order_relaxed));
  const int64_t clamped_size = std::max<int64_t>(0, size_bytes);
  const double clamped_download_ms = std::max(0.0, download_ms);

  base::DictValue evt;
  evt.Set("id", event_id);
  evt.Set("tabId", tab_id);
  evt.Set("url", url);
  evt.Set("method", method);
  evt.Set("protocol", NormalizeProtocolString(protocol, headers, was_mocked));
  evt.Set("fromCache", from_cache);
  evt.Set("wasMocked", was_mocked);
  evt.Set("mocked", was_mocked);
  evt.Set("corsBypassed", cors_bypassed);
  evt.Set("sizeBytes", static_cast<double>(clamped_size));
  evt.Set("encodedDataLength", static_cast<double>(clamped_size));
  evt.Set("timestampMs",
          static_cast<double>(base::Time::Now().InMillisecondsSinceUnixEpoch()));

  double dns_ms = 0.0;
  double tcp_ms = 0.0;
  double tls_ms = 0.0;
  double ttfb_ms = 0.0;
  if (timing) {
    dns_ms = DeltaMs(timing->connect_timing.domain_lookup_start,
                     timing->connect_timing.domain_lookup_end);
    tcp_ms = DeltaMs(timing->connect_timing.connect_start,
                     timing->connect_timing.connect_end);
    tls_ms = DeltaMs(timing->connect_timing.ssl_start,
                     timing->connect_timing.ssl_end);
    ttfb_ms = DeltaMs(timing->send_start, timing->receive_headers_start);
  }
  evt.Set("dnsMs", dns_ms);
  evt.Set("tcpMs", tcp_ms);
  evt.Set("tlsMs", tls_ms);
  evt.Set("ttfbMs", ttfb_ms);
  evt.Set("downloadMs", clamped_download_ms);
  evt.Set("domInteractiveMs", 0.0);
  evt.Set("layoutPaintMs", 0.0);

  base::DictValue hdr_dict;
  base::ListValue cors_notes;
  base::ListValue csp_notes;
  base::ListValue cookie_notes;
  std::string cache_note = from_cache ? "Served from HTTP cache" : "Network fetch";

  int status_code = status_override;
  if (headers) {
    status_code = headers->response_code();
    size_t iter = 0;
    std::string name;
    std::string value;
    while (headers->EnumerateHeaderLines(&iter, &name, &value)) {
      const std::string lower = base::ToLowerASCII(name);
      if (lower == "set-cookie") {
        cookie_notes.Append(value);
      }
      if (const std::string* prev = hdr_dict.FindString(lower)) {
        hdr_dict.Set(lower, *prev + ", " + value);
      } else {
        hdr_dict.Set(lower, value);
      }
    }

    if (const std::string* acao =
            hdr_dict.FindString("access-control-allow-origin")) {
      cors_notes.Append("ACAO: " + *acao);
    } else {
      cors_notes.Append("No Access-Control-Allow-Origin header");
    }
    if (const std::string* acac =
            hdr_dict.FindString("access-control-allow-credentials")) {
      cors_notes.Append("Credentials: " + *acac);
    }
    if (cors_bypassed) {
      cors_notes.Append("MDR CORS/CSP bypass rule active");
    }

    if (const std::string* csp = hdr_dict.FindString("content-security-policy")) {
      csp_notes.Append(*csp);
    }
    if (const std::string* csp_ro =
            hdr_dict.FindString("content-security-policy-report-only")) {
      csp_notes.Append("[Report-Only] " + *csp_ro);
    }

    if (const std::string* cc = hdr_dict.FindString("cache-control")) {
      cache_note = (from_cache ? "Cache HIT · " : "Cache-Control: ") + *cc;
    } else if (status_code == 304) {
      cache_note = "304 Not Modified (revalidated)";
    }
  } else if (was_mocked) {
    cache_note = protocol == "mdr/shields"
                     ? "Blocked by MDR Shields"
                     : "Intercepted by MDR Local Mock Rule";
    if (clamped_size > 0) {
      hdr_dict.Set("content-type", "application/json; charset=utf-8");
      hdr_dict.Set("content-length", base::NumberToString(clamped_size));
    }
  }

  evt.Set("status", status_code);
  evt.Set("requestHeaders", request_headers.Clone());
  evt.Set("headers", std::move(hdr_dict));
  evt.Set("corsNotes", std::move(cors_notes));
  evt.Set("cspNotes", std::move(csp_notes));
  evt.Set("cookieNotes", std::move(cookie_notes));
  evt.Set("cacheNote", cache_note);

  base::DictValue broadcast_copy = evt.Clone();
  {
    base::AutoLock auto_lock(lock_);
    if (tab_id > 0) {
      auto& tab_q = by_tab_[tab_id];
      tab_q.push_back(evt.Clone());
      if (tab_q.size() > kMaxEventsPerTab) {
        tab_q.pop_front();
      }
    }
    global_events_.push_back(std::move(evt));
    if (global_events_.size() > kMaxGlobalEvents) {
      global_events_.pop_front();
    }
  }

  if (on_event_) {
    on_event_.Run(std::move(broadcast_copy));
  }
  return event_id;
}

void MdrXrayTelemetryService::UpdateTransferSize(const std::string& event_id,
                                                 int tab_id,
                                                 int64_t size_bytes,
                                                 double download_ms) {
  if (event_id.empty()) {
    return;
  }
  const int64_t clamped_size = std::max<int64_t>(0, size_bytes);
  const double clamped_download_ms = std::max(0.0, download_ms);
  auto update_deque = [&](std::deque<base::DictValue>& q) {
    for (auto it = q.rbegin(); it != q.rend(); ++it) {
      const std::string* id = it->FindString("id");
      if (id && *id == event_id) {
        it->Set("sizeBytes", static_cast<double>(clamped_size));
        it->Set("encodedDataLength", static_cast<double>(clamped_size));
        if (clamped_download_ms > 0.0) {
          it->Set("downloadMs", clamped_download_ms);
        }
        return;
      }
    }
  };
  base::AutoLock auto_lock(lock_);
  if (tab_id > 0) {
    auto it = by_tab_.find(tab_id);
    if (it != by_tab_.end()) {
      update_deque(it->second);
    }
  }
  update_deque(global_events_);
}

base::DictValue MdrXrayTelemetryService::GetSnapshot(int tab_id) const {
  base::AutoLock auto_lock(lock_);
  const std::deque<base::DictValue>* source = nullptr;
  if (tab_id > 0) {
    auto it = by_tab_.find(tab_id);
    if (it != by_tab_.end() && !it->second.empty()) {
      source = &it->second;
    }
  }
  if (!source && !global_events_.empty()) {
    source = &global_events_;
  }
  if (!source || source->empty()) {
    return BuildEmptySnapshot();
  }

  base::DictValue snap = source->back().Clone();
  base::ListValue entries;
  const size_t start = source->size() > 100 ? source->size() - 100 : 0;
  for (size_t i = start; i < source->size(); ++i) {
    entries.Append((*source)[i].Clone());
  }
  snap.Set("entries", std::move(entries));
  return snap;
}

base::ListValue MdrXrayTelemetryService::ListEvents(int tab_id,
                                                    size_t limit) const {
  base::AutoLock auto_lock(lock_);
  base::ListValue out;
  const std::deque<base::DictValue>* source = &global_events_;
  if (tab_id > 0) {
    auto it = by_tab_.find(tab_id);
    if (it == by_tab_.end()) {
      return out;
    }
    source = &it->second;
  }
  const size_t cap = std::clamp<size_t>(limit == 0 ? 100 : limit, 1, 400);
  const size_t start = source->size() > cap ? source->size() - cap : 0;
  for (size_t i = start; i < source->size(); ++i) {
    out.Append((*source)[i].Clone());
  }
  return out;
}

void MdrXrayTelemetryService::Clear(int tab_id) {
  base::AutoLock auto_lock(lock_);
  if (tab_id > 0) {
    by_tab_.erase(tab_id);
  } else {
    by_tab_.clear();
    global_events_.clear();
  }
}

}  // namespace mdr
