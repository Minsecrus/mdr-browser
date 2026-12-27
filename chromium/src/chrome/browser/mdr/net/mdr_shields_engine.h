// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_NET_MDR_SHIELDS_ENGINE_H_
#define CHROME_BROWSER_MDR_NET_MDR_SHIELDS_ENGINE_H_

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "base/containers/flat_map.h"
#include "base/containers/flat_set.h"
#include "base/functional/callback.h"
#include "base/memory/ref_counted.h"
#include "base/memory/scoped_refptr.h"
#include "base/synchronization/lock.h"
#include "base/task/sequenced_task_runner.h"
#include "base/thread_annotations.h"
#include "base/values.h"
#include "third_party/blink/public/mojom/loader/resource_load_info.mojom-shared.h"
#include "url/gurl.h"
#include "url/origin.h"

namespace network {
struct ResourceRequest;
}  // namespace network

namespace mdr {

// Compact bitmask-compatible resource types aligned with EasyList / uBO filter
// type modifiers ($script, $image, $xhr, $subdocument, etc.).
enum class MdrResourceType : uint16_t {
  kOther = 1u << 0,
  kDocument = 1u << 1,
  kSubDocument = 1u << 2,
  kScript = 1u << 3,
  kImage = 1u << 4,
  kStylesheet = 1u << 5,
  kXhr = 1u << 6,
  kFont = 1u << 7,
  kMedia = 1u << 8,
  kPing = 1u << 9,
  kObject = 1u << 10,
  kWebSocket = 1u << 11,
};

// Returns a short canonical lowercase name ("script", "image", "xhr", etc.).
std::string_view MdrResourceTypeToString(MdrResourceType type);

struct MdrShieldsMatchResult {
  MdrShieldsMatchResult();
  MdrShieldsMatchResult(const MdrShieldsMatchResult&);
  MdrShieldsMatchResult& operator=(const MdrShieldsMatchResult&);
  MdrShieldsMatchResult(MdrShieldsMatchResult&&) noexcept;
  MdrShieldsMatchResult& operator=(MdrShieldsMatchResult&&) noexcept;
  ~MdrShieldsMatchResult();

  bool blocked = false;
  std::string matched_rule;

  explicit operator bool() const { return blocked; }
};

struct MdrShieldsBlockedEntry {
  MdrShieldsBlockedEntry();
  MdrShieldsBlockedEntry(const MdrShieldsBlockedEntry&);
  MdrShieldsBlockedEntry& operator=(const MdrShieldsBlockedEntry&);
  MdrShieldsBlockedEntry(MdrShieldsBlockedEntry&&) noexcept;
  MdrShieldsBlockedEntry& operator=(MdrShieldsBlockedEntry&&) noexcept;
  ~MdrShieldsBlockedEntry();

  uint64_t id = 0;
  int tab_id = 0;
  std::string url;
  std::string host;
  std::string page_host;
  std::string initiator_host;
  std::string resource_type;
  std::string rule;
  int64_t timestamp_ms = 0;

  base::DictValue ToDict() const;
};

// Fast, compact, immutable-snapshot adblock & tracker-blocking rule engine
// (ADR-0002 D4) supporting EasyList / EasyPrivacy / uBO core syntax:
//   - Domain anchors: ||example.com^, ||ads.example.com/pixel.js
//   - Left/right anchors (|... / ...|), substring/path patterns, *, ^
//   - Modifiers: $third-party / $3p, $~third-party / $first-party / $1p,
//     $script, $image, $stylesheet/$css, $xhr/$xmlhttprequest/$fetch,
//     $subdocument/$frame, $document, $font, $media, $ping/$beacon, $object,
//     $websocket, $other, $domain=a.com|~b.com, $important, $match-case
//   - Exception (allowlist) rules: @@||...
//   - Cosmetic CSS hiding rules: ##selector, domain.com,~sub.domain.com##sel,
//     plus cosmetic exceptions (#@#)
//
// Reads evaluate against a RefCountedThreadSafe immutable Snapshot with zero
// UI-thread dictionary copying and safe cross-thread access from
// MdrShieldsThrottle and off-UI-thread subresource factories.
class MdrShieldsEngine {
 public:
  using BlockedCallback =
      base::RepeatingCallback<void(const MdrShieldsBlockedEntry&)>;

  // Forward-declared immutable compiled ruleset snapshot.
  struct Snapshot;

  // Thread-safe lifetime anchor shared with throttles and off-UI-thread
  // subresource factories so they never hold dangling pointers to Profile or
  // MdrCoreService during shutdown.
  class SharedState : public base::RefCountedThreadSafe<SharedState> {
   public:
    SharedState();

    bool IsGlobalEnabled() const {
      return global_enabled_.load(std::memory_order_acquire);
    }

    bool IsCosmeticEnabled() const {
      return cosmetic_enabled_.load(std::memory_order_acquire);
    }

    bool IsHostPaused(std::string_view host) const;

    MdrShieldsMatchResult Evaluate(
        const GURL& url,
        const std::optional<url::Origin>& initiator,
        MdrResourceType resource_type,
        std::string_view page_host = "") const;

    std::string GetCosmeticCssForHost(std::string_view host) const;

    void RecordBlocked(int tab_id,
                       const GURL& url,
                       std::string_view page_host,
                       std::string_view initiator_host,
                       MdrResourceType resource_type,
                       std::string_view matched_rule);

    void ResetTabBlockedCount(int tab_id);
    uint64_t GetTotalBlockedCount() const;
    uint64_t GetTabBlockedCount(int tab_id) const;
    base::ListValue GetRecentBlocked(int tab_id, size_t limit) const;
    base::DictValue GetStatusDict(int tab_id, std::string_view host) const;
    void ClearStats();

    void SetGlobalEnabled(bool enabled);
    void SetCosmeticEnabled(bool enabled);
    void SetHostPaused(const std::string& host, bool paused);
    void LoadPausedHosts(const std::vector<std::string>& hosts);
    void LoadPausedHosts(const base::ListValue& hosts);
    std::vector<std::string> GetPausedHosts() const;
    base::ListValue ListPausedHosts() const;

    void SetCustomRules(const std::string& rules_text);
    void AppendCustomRules(const std::string& rules_text);
    std::string GetCustomRules() const;

    void SetBlockedObserver(
        BlockedCallback callback,
        scoped_refptr<base::SequencedTaskRunner> callback_runner);

   private:
    friend class base::RefCountedThreadSafe<SharedState>;
    ~SharedState();

    scoped_refptr<const Snapshot> GetSnapshot() const;
    void RebuildSnapshotLocked() EXCLUSIVE_LOCKS_REQUIRED(config_lock_);

    static constexpr size_t kMaxRecentBlocked = 200;

    std::atomic<bool> global_enabled_{true};
    std::atomic<bool> cosmetic_enabled_{true};
    std::atomic<uint64_t> total_blocked_{0};
    std::atomic<uint64_t> next_entry_id_{1};

    mutable base::Lock snapshot_lock_;
    scoped_refptr<const Snapshot> snapshot_ GUARDED_BY(snapshot_lock_);

    mutable base::Lock config_lock_;
    base::flat_set<std::string> paused_hosts_ GUARDED_BY(config_lock_);
    std::string custom_rules_text_ GUARDED_BY(config_lock_);

    mutable base::Lock stats_lock_;
    base::flat_map<int, uint64_t> blocked_by_tab_ GUARDED_BY(stats_lock_);
    std::deque<MdrShieldsBlockedEntry> recent_blocked_ GUARDED_BY(stats_lock_);
    BlockedCallback on_blocked_callback_ GUARDED_BY(stats_lock_);
    scoped_refptr<base::SequencedTaskRunner> callback_runner_
        GUARDED_BY(stats_lock_);
  };

  MdrShieldsEngine();
  MdrShieldsEngine(const MdrShieldsEngine&) = delete;
  MdrShieldsEngine& operator=(const MdrShieldsEngine&) = delete;
  ~MdrShieldsEngine();

  // Returns the thread-safe ref-counted state for throttles & subresource
  // factories.
  scoped_refptr<SharedState> shared_state() const { return state_; }

  // Maps a Chromium network::ResourceRequest (or Blink ResourceType int) to
  // MdrResourceType with zero heap allocations.
  static MdrResourceType ResolveResourceType(
      const network::ResourceRequest& request);
  static MdrResourceType FromBlinkResourceType(
      blink::mojom::ResourceType blink_type);

  // Global enable/disable & cosmetic CSS toggles (lock-free reads).
  void SetGlobalEnabled(bool enabled);
  bool IsGlobalEnabled() const;
  void SetCosmeticEnabled(bool enabled);
  bool IsCosmeticEnabled() const;

  // Per-host pause/allowlist (pausing "example.com" also pauses subdomains).
  void SetHostPaused(const std::string& host, bool paused);
  bool IsHostPaused(std::string_view host) const;
  void LoadPausedHosts(const std::vector<std::string>& hosts);
  void LoadPausedHosts(const base::ListValue& hosts);
  std::vector<std::string> GetPausedHosts() const;
  base::ListValue ListPausedHosts() const;

  // User custom rules / filter list text merged on top of built-in defaults.
  void SetCustomRules(const std::string& rules_text);
  void AppendCustomRules(const std::string& rules_text);
  std::string GetCustomRules() const;

  // Evaluates whether |url| should be blocked for |initiator| / |resource_type|.
  MdrShieldsMatchResult Evaluate(
      const GURL& url,
      const std::optional<url::Origin>& initiator,
      MdrResourceType resource_type,
      std::string_view page_host = "") const;

  bool ShouldBlock(const GURL& url,
                   const std::optional<url::Origin>& initiator,
                   MdrResourceType resource_type,
                   std::string_view page_host = "",
                   std::string* matched_rule_out = nullptr) const;

  bool ShouldBlock(const GURL& url,
                   const std::optional<url::Origin>& initiator,
                   blink::mojom::ResourceType resource_type,
                   std::string_view page_host = "",
                   std::string* matched_rule_out = nullptr) const;

  // Returns combined document-start CSS hiding rules for |host| (empty when
  // Shields is globally disabled or paused on |host|).
  std::string GetCosmeticCssForHost(std::string_view host) const;

  // Blocked request counters & recent log ring buffer.
  void RecordBlocked(int tab_id,
                     const GURL& url,
                     std::string_view page_host,
                     std::string_view initiator_host,
                     MdrResourceType resource_type,
                     std::string_view matched_rule);
  void ResetTabBlockedCount(int tab_id);
  uint64_t GetTotalBlockedCount() const;
  uint64_t GetTabBlockedCount(int tab_id) const;
  base::ListValue GetRecentBlocked(int tab_id = 0, size_t limit = 100) const;
  base::DictValue GetStatusDict(int tab_id = 0,
                                std::string_view host = "") const;
  void ClearStats();

  // Optional observer invoked asynchronously on |callback_runner| whenever a
  // request is blocked (e.g. to notify UI badges or active X-Ray sessions).
  void SetBlockedObserver(
      BlockedCallback callback,
      scoped_refptr<base::SequencedTaskRunner> callback_runner);

 private:
  scoped_refptr<SharedState> state_;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_NET_MDR_SHIELDS_ENGINE_H_
