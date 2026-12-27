// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_SERVICES_MDR_MEMORY_SAVER_SERVICE_H_
#define CHROME_BROWSER_MDR_SERVICES_MDR_MEMORY_SAVER_SERVICE_H_

#include <cstdint>
#include <string>
#include <string_view>
#include <vector>

#include "base/memory/raw_ptr.h"
#include "base/timer/timer.h"
#include "base/values.h"
#include "components/prefs/pref_change_registrar.h"

class GURL;
class Profile;

namespace content {
class WebContents;
}

namespace mdr {

class MdrCoreService;

// User-configurable Sleeping Tabs / Memory Saver policy (ADR-0002 D6).
struct MemorySaverPolicy {
  MemorySaverPolicy();
  MemorySaverPolicy(const MemorySaverPolicy&);
  MemorySaverPolicy& operator=(const MemorySaverPolicy&);
  ~MemorySaverPolicy();

  bool enabled = true;
  // Idle timeout in minutes before inactive background tabs are put to sleep.
  // Preset options in UI: 5, 15, 30, 60 (clamped to [5, 1440]).
  int idle_timeout_minutes = 15;
  // Hostnames or wildcard patterns (e.g. "localhost", "*.figma.com") that
  // never sleep automatically or via one-click sleep.
  std::vector<std::string> allowlist_hosts;
  bool exclude_pinned_tabs = true;
  bool exclude_audible_tabs = true;
  // Maps to Chromium 160's kDiscardRingTreatmentEnabled for faded sleeping
  // tab favicons and discard ring indicator.
  bool fade_sleeping_tabs = true;
};

// Live per-tab memory & sleep-state snapshot returned to hover cards and
// mdr://settings dashboard.
struct TabMemoryInfo {
  TabMemoryInfo();
  TabMemoryInfo(const TabMemoryInfo&);
  TabMemoryInfo& operator=(const TabMemoryInfo&);
  ~TabMemoryInfo();

  int tab_id = 0;
  std::string title;
  std::string url;
  std::string host;
  double memory_mb = 0.0;
  double saved_memory_mb = 0.0;
  bool sleeping = false;
  bool active = false;
  bool pinned = false;
  bool audible = false;
  bool allowlisted = false;
  bool can_sleep = false;
  int64_t idle_seconds = 0;
};

// Profile-scoped Sleeping Tabs / Memory Saver coordinator (ADR-0002 D6).
// Bridges MDR Browser's fine-grained idle policy (5 / 15 / 30 / 60 min) with
// Chromium 160's native UserPerformanceTuningManager, TabLifecycleUnitExternal,
// and TabResourceUsageTabHelper / TabResourceUsageCollector.
class MdrMemorySaverService {
 public:
  MdrMemorySaverService(Profile* profile, MdrCoreService* core_service);
  MdrMemorySaverService(const MdrMemorySaverService&) = delete;
  MdrMemorySaverService& operator=(const MdrMemorySaverService&) = delete;
  ~MdrMemorySaverService();

  // Loads policy from Profile Prefs, syncs native Chromium 160 Memory Saver &
  // tab hover card memory prefs, and starts the periodic idle sweep timer.
  void Initialize();

  // Stops timers and releases pref observations cleanly during Profile tear-down.
  void Shutdown();

  const MemorySaverPolicy& policy() const { return policy_; }
  base::DictValue GetPolicyDict() const;

  // Merges |patch| into the Memory Saver policy, persists via mdr_prefs, syncs
  // to Chromium's native Memory Saver prefs/manager, and returns the updated
  // policy dictionary.
  base::DictValue UpdatePolicy(const base::DictValue& patch);

  // Re-reads policy fields from an MDR settings snapshot dict (e.g. after
  // settings.update) and re-syncs native Chromium prefs & timer.
  void SyncFromSettingsSnapshot(const base::DictValue& settings_snapshot);

  bool IsHostAllowlisted(std::string_view host) const;
  bool AddAllowlistHost(const std::string& host);
  bool RemoveAllowlistHost(const std::string& host);

  // Live telemetry queries for hover cards and mdr://settings dashboard.
  std::vector<TabMemoryInfo> GetTabMemorySnapshot() const;
  base::DictValue GetDashboardSnapshot() const;
  base::DictValue GetTabMemoryInfoForWebContents(
      content::WebContents* web_contents) const;

  // Triggers an asynchronous PrivateMemoryFootprint refresh via Chromium's
  // TabResourceUsageCollector for all open tabs.
  void RequestMemoryRefresh();

  // Immediately sleeps all eligible inactive background tabs (respecting
  // pinned/audible/allowlist/active/internal exclusions).
  // Returns { sleptCount, freedMemoryMb, skippedCount, summary }.
  base::DictValue SleepInactiveTabsNow();

  // Manually sleeps or wakes a single tab identified by SessionTabHelper ID.
  bool SleepTabById(int tab_id);
  bool WakeTabById(int tab_id);

 private:
  void LoadPolicyFromPrefs();
  void OnMemorySaverPrefsChanged();
  void SyncToChromiumMemorySaver();
  void UpdateSweepTimer();
  void RunIdleTabSweep();

  bool IsUrlEligibleForSleep(const GURL& url) const;
  bool IsWebContentsEligibleForSleep(content::WebContents* wc,
                                     bool is_active_or_visible,
                                     bool is_pinned) const;
  bool DiscardWebContents(content::WebContents* wc, double* freed_mb_out);
  base::DictValue BuildSummaryDict(
      const std::vector<TabMemoryInfo>& tabs) const;
  void BroadcastMemoryStats();

  raw_ptr<Profile> profile_;
  raw_ptr<MdrCoreService> core_service_;
  MemorySaverPolicy policy_;

  int session_tabs_slept_ = 0;
  uint64_t session_memory_saved_kib_ = 0;

  PrefChangeRegistrar pref_registrar_;
  base::RepeatingTimer sweep_timer_;
  base::OneShotTimer startup_refresh_timer_;
  bool initialized_ = false;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_SERVICES_MDR_MEMORY_SAVER_SERVICE_H_
