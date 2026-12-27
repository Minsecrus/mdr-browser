// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_NET_MDR_XRAY_TELEMETRY_SERVICE_H_
#define CHROME_BROWSER_MDR_NET_MDR_XRAY_TELEMETRY_SERVICE_H_

#include <atomic>
#include <cstdint>
#include <deque>
#include <optional>
#include <string>
#include <string_view>

#include "base/containers/flat_map.h"
#include "base/functional/callback.h"
#include "base/memory/ref_counted.h"
#include "base/memory/scoped_refptr.h"
#include "base/synchronization/lock.h"
#include "base/thread_annotations.h"
#include "base/values.h"

namespace net {
class HttpResponseHeaders;
struct LoadTimingInfo;
}  // namespace net

namespace mdr {

// Captures real-time browser & network pipeline telemetry (DNS/TCP/TLS/TTFB,
// HTTP/2 & HTTP/3 ALPN protocol, cache status, CORS/CSP/Cookie diagnostics)
// per tab and globally for mdr://xray.
class MdrXrayTelemetryService {
 public:
  using EventCallback = base::RepeatingCallback<void(base::DictValue)>;

  // Lifetime-safe RAII token tracking an active mdr://xray WebUI subscriber.
  // Safe even if the token outlives MdrXrayTelemetryService during shutdown.
  class ScopedSubscriber {
   public:
    ScopedSubscriber();
    ScopedSubscriber(ScopedSubscriber&& other) noexcept;
    ScopedSubscriber& operator=(ScopedSubscriber&& other) noexcept;
    ScopedSubscriber(const ScopedSubscriber&) = delete;
    ScopedSubscriber& operator=(const ScopedSubscriber&) = delete;
    ~ScopedSubscriber();

    void Reset();
    explicit operator bool() const { return counter_ != nullptr; }

   private:
    friend class MdrXrayTelemetryService;
    struct Counter : public base::RefCountedThreadSafe<Counter> {
      Counter();
      std::atomic<int> count{0};

     private:
      friend class base::RefCountedThreadSafe<Counter>;
      ~Counter();
    };

    explicit ScopedSubscriber(scoped_refptr<Counter> counter);

    scoped_refptr<Counter> counter_;
  };

  explicit MdrXrayTelemetryService(EventCallback on_event);
  MdrXrayTelemetryService(const MdrXrayTelemetryService&) = delete;
  MdrXrayTelemetryService& operator=(const MdrXrayTelemetryService&) = delete;
  ~MdrXrayTelemetryService();

  // Lock-free subscriber & recording state (ADR-0002 D2 fast-path).
  // Call Subscribe() (or AddSubscriber()/RemoveSubscriber()) when mdr://xray
  // WebUI connects/disconnects so network proxying & header capture are
  // bypassed completely during normal browsing.
  ScopedSubscriber Subscribe();
  void AddSubscriber();
  void RemoveSubscriber();
  bool HasActiveSubscribers() const;
  size_t ActiveSubscriberCount() const;

  void SetRecordingEnabled(bool enabled);
  bool IsRecordingEnabled() const;

  // Returns true iff at least one mdr://xray subscriber is connected OR
  // recording has been explicitly enabled via SetRecordingEnabled(true).
  bool IsActive() const;

  // Records a lightweight Shields block event ONLY when IsActive() is true
  // (no-op with zero allocations when X-Ray is inactive).
  std::string RecordShieldsBlocked(int tab_id,
                                   const std::string& url,
                                   std::string_view resource_type,
                                   std::string_view matched_rule);

  // Records a completed or responded network transaction from
  // MdrProxyingURLLoaderFactory or navigation hooks. Returns a unique event ID
  // that can later be passed to UpdateTransferSize().
  std::string RecordResponse(int tab_id,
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
                             int status_override = 0);

  // Updates transfer size and download duration on an existing recorded event
  // once the URLLoader completes.
  void UpdateTransferSize(const std::string& event_id,
                          int tab_id,
                          int64_t size_bytes,
                          double download_ms);

  // Returns the XrayTraceSnapshot dictionary matching mdr-bridge.ts for
  // |tab_id| (or latest overall when |tab_id| <= 0), plus an `entries` array
  // containing recent waterfall requests.
  base::DictValue GetSnapshot(int tab_id) const;

  // Returns up to |limit| recent X-Ray events for |tab_id| (or all tabs if
  // |tab_id| <= 0).
  base::ListValue ListEvents(int tab_id, size_t limit) const;

  void Clear(int tab_id);

 private:
  static constexpr size_t kMaxEventsPerTab = 200;
  static constexpr size_t kMaxGlobalEvents = 400;

  EventCallback on_event_;
  scoped_refptr<ScopedSubscriber::Counter> subscriber_counter_;
  std::atomic<bool> recording_enabled_{false};
  std::atomic<uint64_t> next_event_id_{1};
  mutable base::Lock lock_;
  base::flat_map<int, std::deque<base::DictValue>> by_tab_ GUARDED_BY(lock_);
  std::deque<base::DictValue> global_events_ GUARDED_BY(lock_);
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_NET_MDR_XRAY_TELEMETRY_SERVICE_H_
