// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/services/mdr_memory_saver_service.h"

#include <algorithm>
#include <cmath>
#include <utility>

#include "base/byte_size.h"
#include "base/functional/bind.h"
#include "base/json/values_util.h"
#include "base/memory/weak_ptr.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"
#include "base/time/time.h"
#include "chrome/browser/browser_process.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_prefs.h"
#include "chrome/browser/performance_manager/public/user_tuning/user_performance_tuning_manager.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/resource_coordinator/lifecycle_unit_state.mojom.h"
#include "chrome/browser/resource_coordinator/resource_coordinator_parts.h"
#include "chrome/browser/resource_coordinator/tab_lifecycle_unit_external.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/browser_window/public/profile_browser_collection.h"
#include "chrome/browser/ui/performance_controls/tab_resource_usage_collector.h"
#include "chrome/browser/ui/performance_controls/tab_resource_usage_tab_helper.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "chrome/common/pref_names.h"
#include "components/performance_manager/public/performance_manager.h"
#include "components/performance_manager/public/user_tuning/prefs.h"
#include "components/prefs/pref_service.h"
#include "components/sessions/content/session_tab_helper.h"
#include "components/tabs/public/tab_interface.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/visibility.h"
#include "content/public/browser/web_contents.h"
#include "url/gurl.h"

namespace mdr {

namespace {

constexpr int kMinIdleTimeoutMinutes = 5;
constexpr int kMaxIdleTimeoutMinutes = 1440;
constexpr base::TimeDelta kIdleSweepInterval = base::Seconds(60);
constexpr base::TimeDelta kStartupMemoryRefreshDelay = base::Seconds(5);

double RoundToOneDecimal(double val) {
  return std::round(val * 10.0) / 10.0;
}

std::string NormalizeHostPattern(std::string_view raw) {
  std::string_view trimmed = base::TrimWhitespaceASCII(raw, base::TRIM_ALL);
  if (trimmed.empty()) {
    return std::string();
  }
  // If the user pasted a full URL (e.g. "https://music.youtube.com/watch"),
  // extract its host cleanly.
  if (trimmed.find("://") != std::string_view::npos) {
    GURL parsed(trimmed);
    if (parsed.is_valid() && parsed.has_host()) {
      return base::ToLowerASCII(parsed.host());
    }
  }
  // Strip trailing slash / path if entered as "example.com/foo".
  if (const size_t slash = trimmed.find('/'); slash != std::string_view::npos) {
    trimmed = trimmed.substr(0, slash);
  }
  return base::ToLowerASCII(trimmed);
}

resource_coordinator::TabLifecycleUnitExternal* GetLifecycleUnitSafe(
    content::WebContents* wc) {
  if (!wc || !g_browser_process ||
      !g_browser_process->resource_coordinator_parts() ||
      !g_browser_process->resource_coordinator_parts()
           ->tab_lifecycle_unit_source()) {
    return nullptr;
  }
  return resource_coordinator::TabLifecycleUnitExternal::FromWebContents(wc);
}

base::ByteSize GetLiveMemoryFootprint(content::WebContents* wc) {
  if (!wc) {
    return base::ByteSize(0);
  }
  if (tabs::TabInterface* tab = tabs::TabInterface::MaybeGetFromContents(wc)) {
    if (TabResourceUsageTabHelper* helper =
            TabResourceUsageTabHelper::From(tab)) {
      return helper->GetMemoryUsage();
    }
  }
  return base::ByteSize(0);
}

base::ByteSize GetSavedMemoryFootprint(content::WebContents* wc) {
  if (!wc || !wc->WasDiscarded()) {
    return base::ByteSize(0);
  }
  if (const auto* pre_discard = performance_manager::user_tuning::
          UserPerformanceTuningManager::PreDiscardResourceUsage::
              FromWebContents(wc)) {
    return pre_discard->memory_footprint_estimate();
  }
  return base::ByteSize(0);
}

base::DictValue TabMemoryInfoToDict(const TabMemoryInfo& info) {
  base::DictValue d;
  d.Set("tabId", info.tab_id);
  d.Set("title", info.title);
  d.Set("url", info.url);
  d.Set("host", info.host);
  d.Set("memoryMb", RoundToOneDecimal(info.memory_mb));
  d.Set("savedMemoryMb", RoundToOneDecimal(info.saved_memory_mb));
  d.Set("sleeping", info.sleeping);
  d.Set("active", info.active);
  d.Set("pinned", info.pinned);
  d.Set("audible", info.audible);
  d.Set("allowlisted", info.allowlisted);
  d.Set("canSleep", info.can_sleep);
  d.Set("idleSeconds", static_cast<double>(info.idle_seconds));
  return d;
}

}  // namespace

MemorySaverPolicy::MemorySaverPolicy() = default;
MemorySaverPolicy::MemorySaverPolicy(const MemorySaverPolicy&) = default;
MemorySaverPolicy& MemorySaverPolicy::operator=(const MemorySaverPolicy&) =
    default;
MemorySaverPolicy::~MemorySaverPolicy() = default;

TabMemoryInfo::TabMemoryInfo() = default;
TabMemoryInfo::TabMemoryInfo(const TabMemoryInfo&) = default;
TabMemoryInfo& TabMemoryInfo::operator=(const TabMemoryInfo&) = default;
TabMemoryInfo::~TabMemoryInfo() = default;

MdrMemorySaverService::MdrMemorySaverService(Profile* profile,
                                             MdrCoreService* core_service)
    : profile_(profile), core_service_(core_service) {}

MdrMemorySaverService::~MdrMemorySaverService() {
  Shutdown();
}

void MdrMemorySaverService::Initialize() {
  if (initialized_) {
    return;
  }
  initialized_ = true;

  LoadPolicyFromPrefs();

  if (profile_ && profile_->GetPrefs()) {
    pref_registrar_.Init(profile_->GetPrefs());
    auto on_change = base::BindRepeating(
        &MdrMemorySaverService::OnMemorySaverPrefsChanged,
        base::Unretained(this));
    pref_registrar_.Add(prefs::kMdrMemorySaverEnabled, on_change);
    pref_registrar_.Add(prefs::kMdrMemorySaverIdleMinutes, on_change);
    pref_registrar_.Add(prefs::kMdrMemorySaverAllowlist, on_change);
    pref_registrar_.Add(prefs::kMdrMemorySaverExcludePinned, on_change);
    pref_registrar_.Add(prefs::kMdrMemorySaverExcludeAudible, on_change);
    pref_registrar_.Add(prefs::kMdrMemorySaverFadeSleeping, on_change);
  }

  SyncToChromiumMemorySaver();
  UpdateSweepTimer();

  // Trigger one early memory footprint sample shortly after startup so
  // hover cards and settings show live usage without waiting for the first
  // 2-minute periodic collector tick.
  startup_refresh_timer_.Start(FROM_HERE, kStartupMemoryRefreshDelay, this,
                               &MdrMemorySaverService::RequestMemoryRefresh);
}

void MdrMemorySaverService::Shutdown() {
  startup_refresh_timer_.Stop();
  sweep_timer_.Stop();
  pref_registrar_.RemoveAll();
  initialized_ = false;
}

void MdrMemorySaverService::LoadPolicyFromPrefs() {
  const PrefService* pref_service = profile_ ? profile_->GetPrefs() : nullptr;
  if (!pref_service) {
    return;
  }
  policy_.enabled = pref_service->GetBoolean(prefs::kMdrMemorySaverEnabled);
  policy_.idle_timeout_minutes = std::clamp(
      pref_service->GetInteger(prefs::kMdrMemorySaverIdleMinutes),
      kMinIdleTimeoutMinutes, kMaxIdleTimeoutMinutes);
  policy_.exclude_pinned_tabs =
      pref_service->GetBoolean(prefs::kMdrMemorySaverExcludePinned);
  policy_.exclude_audible_tabs =
      pref_service->GetBoolean(prefs::kMdrMemorySaverExcludeAudible);
  policy_.fade_sleeping_tabs =
      pref_service->GetBoolean(prefs::kMdrMemorySaverFadeSleeping);

  policy_.allowlist_hosts.clear();
  const base::ListValue& raw_list =
      pref_service->GetList(prefs::kMdrMemorySaverAllowlist);
  for (const base::Value& entry : raw_list) {
    if (!entry.is_string()) {
      continue;
    }
    std::string normalized = NormalizeHostPattern(entry.GetString());
    if (!normalized.empty() &&
        std::find(policy_.allowlist_hosts.begin(), policy_.allowlist_hosts.end(),
                  normalized) == policy_.allowlist_hosts.end()) {
      policy_.allowlist_hosts.push_back(std::move(normalized));
    }
  }
}

void MdrMemorySaverService::OnMemorySaverPrefsChanged() {
  LoadPolicyFromPrefs();
  SyncToChromiumMemorySaver();
  UpdateSweepTimer();
  BroadcastMemoryStats();
}

base::DictValue MdrMemorySaverService::GetPolicyDict() const {
  base::DictValue dict;
  dict.Set("enabled", policy_.enabled);
  dict.Set("idleTimeoutMinutes", policy_.idle_timeout_minutes);
  base::ListValue hosts;
  for (const std::string& h : policy_.allowlist_hosts) {
    hosts.Append(h);
  }
  dict.Set("allowlistHosts", std::move(hosts));
  dict.Set("excludePinnedTabs", policy_.exclude_pinned_tabs);
  dict.Set("excludeAudibleTabs", policy_.exclude_audible_tabs);
  dict.Set("fadeSleepingTabs", policy_.fade_sleeping_tabs);
  return dict;
}

base::DictValue MdrMemorySaverService::UpdatePolicy(
    const base::DictValue& patch) {
  base::DictValue ms_patch;
  if (auto v = patch.FindBool("enabled")) {
    ms_patch.Set("enabled", *v);
  }
  if (auto v = patch.FindInt("idleTimeoutMinutes")) {
    ms_patch.Set("idleTimeoutMinutes",
                 std::clamp(*v, kMinIdleTimeoutMinutes, kMaxIdleTimeoutMinutes));
  } else if (auto vd = patch.FindDouble("idleTimeoutMinutes")) {
    ms_patch.Set("idleTimeoutMinutes",
                 std::clamp(static_cast<int>(*vd), kMinIdleTimeoutMinutes,
                            kMaxIdleTimeoutMinutes));
  }
  if (const base::ListValue* list = patch.FindList("allowlistHosts")) {
    base::ListValue cleaned;
    std::vector<std::string> seen;
    for (const base::Value& item : *list) {
      if (!item.is_string()) {
        continue;
      }
      std::string normalized = NormalizeHostPattern(item.GetString());
      if (!normalized.empty() &&
          std::find(seen.begin(), seen.end(), normalized) == seen.end()) {
        seen.push_back(normalized);
        cleaned.Append(std::move(normalized));
      }
    }
    ms_patch.Set("allowlistHosts", std::move(cleaned));
  }
  if (auto v = patch.FindBool("excludePinnedTabs")) {
    ms_patch.Set("excludePinnedTabs", *v);
  }
  if (auto v = patch.FindBool("excludeAudibleTabs")) {
    ms_patch.Set("excludeAudibleTabs", *v);
  }
  if (auto v = patch.FindBool("fadeSleepingTabs")) {
    ms_patch.Set("fadeSleepingTabs", *v);
  }

  if (profile_ && profile_->GetPrefs() && !ms_patch.empty()) {
    base::DictValue root_patch;
    root_patch.Set("memorySaver", std::move(ms_patch));
    base::DictValue updated =
        prefs::UpdateSettingsSnapshot(profile_->GetPrefs(), root_patch);
    LoadPolicyFromPrefs();
    SyncToChromiumMemorySaver();
    UpdateSweepTimer();
    if (core_service_) {
      core_service_->BroadcastEvent("settings:changed",
                                    base::Value(std::move(updated)));
    }
    BroadcastMemoryStats();
  }
  return GetPolicyDict();
}

void MdrMemorySaverService::SyncFromSettingsSnapshot(
    const base::DictValue& settings_snapshot) {
  if (const base::DictValue* ms = settings_snapshot.FindDict("memorySaver")) {
    if (auto v = ms->FindBool("enabled")) {
      policy_.enabled = *v;
    }
    if (auto v = ms->FindInt("idleTimeoutMinutes")) {
      policy_.idle_timeout_minutes =
          std::clamp(*v, kMinIdleTimeoutMinutes, kMaxIdleTimeoutMinutes);
    } else if (auto vd = ms->FindDouble("idleTimeoutMinutes")) {
      policy_.idle_timeout_minutes = std::clamp(
          static_cast<int>(*vd), kMinIdleTimeoutMinutes, kMaxIdleTimeoutMinutes);
    }
    if (const base::ListValue* list = ms->FindList("allowlistHosts")) {
      policy_.allowlist_hosts.clear();
      for (const base::Value& entry : *list) {
        if (!entry.is_string()) {
          continue;
        }
        std::string normalized = NormalizeHostPattern(entry.GetString());
        if (!normalized.empty() &&
            std::find(policy_.allowlist_hosts.begin(),
                      policy_.allowlist_hosts.end(),
                      normalized) == policy_.allowlist_hosts.end()) {
          policy_.allowlist_hosts.push_back(std::move(normalized));
        }
      }
    }
    if (auto v = ms->FindBool("excludePinnedTabs")) {
      policy_.exclude_pinned_tabs = *v;
    }
    if (auto v = ms->FindBool("excludeAudibleTabs")) {
      policy_.exclude_audible_tabs = *v;
    }
    if (auto v = ms->FindBool("fadeSleepingTabs")) {
      policy_.fade_sleeping_tabs = *v;
    }
  } else {
    LoadPolicyFromPrefs();
  }

  SyncToChromiumMemorySaver();
  UpdateSweepTimer();
}

void MdrMemorySaverService::SyncToChromiumMemorySaver() {
  namespace pm_prefs = performance_manager::user_tuning::prefs;
  using performance_manager::user_tuning::UserPerformanceTuningManager;

  // 1. Sync global local_state prefs & UserPerformanceTuningManager.
  if (UserPerformanceTuningManager::HasInstance()) {
    UserPerformanceTuningManager* manager =
        UserPerformanceTuningManager::GetInstance();
    if (manager && !manager->IsMemorySaverModeManaged()) {
      manager->SetMemorySaverModeEnabled(policy_.enabled);
    }
  }

  if (PrefService* local_state =
          g_browser_process ? g_browser_process->local_state() : nullptr) {
    const pm_prefs::MemorySaverModeAggressiveness aggressiveness =
        policy_.idle_timeout_minutes <= 15
            ? pm_prefs::MemorySaverModeAggressiveness::kAggressive
            : (policy_.idle_timeout_minutes <= 30
                   ? pm_prefs::MemorySaverModeAggressiveness::kMedium
                   : pm_prefs::MemorySaverModeAggressiveness::kConservative);
    local_state->SetInteger(pm_prefs::kMemorySaverModeAggressiveness,
                            static_cast<int>(aggressiveness));
    local_state->SetBoolean(pm_prefs::kDiscardRingTreatmentEnabled,
                            policy_.fade_sleeping_tabs);
    // Keep native tab hover-card live memory badge enabled.
    local_state->SetBoolean(::prefs::kHoverCardMemoryUsageEnabled, true);
  }

  // 2. Sync allowlist hosts to Profile's native Chromium discard exceptions.
  if (PrefService* profile_prefs = profile_ ? profile_->GetPrefs() : nullptr) {
    base::ListValue exceptions_list;
    base::DictValue exceptions_with_time;
    const base::Value now_val = base::TimeToValue(base::Time::Now());
    for (const std::string& host : policy_.allowlist_hosts) {
      exceptions_list.Append(host);
      exceptions_with_time.Set(host, now_val.Clone());
    }
    profile_prefs->SetList(pm_prefs::kTabDiscardingExceptions,
                           std::move(exceptions_list));
    profile_prefs->SetDict(pm_prefs::kTabDiscardingExceptionsWithTime,
                           std::move(exceptions_with_time));
  }
}

void MdrMemorySaverService::UpdateSweepTimer() {
  if (!policy_.enabled) {
    sweep_timer_.Stop();
    return;
  }
  if (!sweep_timer_.IsRunning()) {
    sweep_timer_.Start(FROM_HERE, kIdleSweepInterval, this,
                       &MdrMemorySaverService::RunIdleTabSweep);
  }
}

bool MdrMemorySaverService::IsHostAllowlisted(std::string_view host) const {
  if (host.empty()) {
    return false;
  }
  for (const std::string& pattern : policy_.allowlist_hosts) {
    if (MdrCoreService::MatchesHostPattern(pattern, host)) {
      return true;
    }
  }
  return false;
}

bool MdrMemorySaverService::AddAllowlistHost(const std::string& host) {
  std::string normalized = NormalizeHostPattern(host);
  if (normalized.empty()) {
    return false;
  }
  if (std::find(policy_.allowlist_hosts.begin(), policy_.allowlist_hosts.end(),
                normalized) != policy_.allowlist_hosts.end()) {
    return false;
  }
  base::ListValue next_list;
  for (const std::string& existing : policy_.allowlist_hosts) {
    next_list.Append(existing);
  }
  next_list.Append(std::move(normalized));
  base::DictValue patch;
  patch.Set("allowlistHosts", std::move(next_list));
  UpdatePolicy(patch);
  return true;
}

bool MdrMemorySaverService::RemoveAllowlistHost(const std::string& host) {
  std::string normalized = NormalizeHostPattern(host);
  if (normalized.empty()) {
    return false;
  }
  bool removed = false;
  base::ListValue next_list;
  for (const std::string& existing : policy_.allowlist_hosts) {
    if (base::EqualsCaseInsensitiveASCII(existing, normalized)) {
      removed = true;
      continue;
    }
    next_list.Append(existing);
  }
  if (!removed) {
    return false;
  }
  base::DictValue patch;
  patch.Set("allowlistHosts", std::move(next_list));
  UpdatePolicy(patch);
  return true;
}

bool MdrMemorySaverService::IsUrlEligibleForSleep(const GURL& url) const {
  if (!url.is_valid()) {
    return false;
  }
  // Never discard MDR internal pages, Chrome UI, DevTools, or blank tabs.
  return url.SchemeIsHTTPOrHTTPS();
}

bool MdrMemorySaverService::IsWebContentsEligibleForSleep(
    content::WebContents* wc,
    bool is_active_or_visible,
    bool is_pinned) const {
  if (!wc || wc->WasDiscarded() || is_active_or_visible) {
    return false;
  }
  if (wc->GetVisibility() == content::Visibility::VISIBLE) {
    return false;
  }
  const GURL& url = wc->GetLastCommittedURL();
  if (!IsUrlEligibleForSleep(url)) {
    return false;
  }
  if (policy_.exclude_pinned_tabs && is_pinned) {
    return false;
  }
  if (policy_.exclude_audible_tabs && wc->IsCurrentlyAudible()) {
    return false;
  }
  if (IsHostAllowlisted(url.host())) {
    return false;
  }
  if (auto* unit = GetLifecycleUnitSafe(wc)) {
    if (!unit->IsAutoDiscardable() ||
        unit->GetTabState() == ::mojom::LifecycleUnitState::DISCARDED) {
      return false;
    }
  }
  return true;
}

bool MdrMemorySaverService::DiscardWebContents(content::WebContents* wc,
                                               double* freed_mb_out) {
  auto* unit = GetLifecycleUnitSafe(wc);
  if (!unit) {
    return false;
  }
  const base::ByteSize live_mem = GetLiveMemoryFootprint(wc);
  // TabLifecycleUnit::DiscardTab expects memory_footprint_estimate in KiB
  // (see tab_lifecycle_unit.cc:467 -> base::KiB(tab_memory_footprint_estimate)).
  const uint64_t mem_kib = live_mem.InKiB();
  const bool discarded =
      unit->DiscardTab(::mojom::LifecycleUnitDiscardReason::PROACTIVE, mem_kib);
  if (discarded) {
    ++session_tabs_slept_;
    session_memory_saved_kib_ += mem_kib;
    if (freed_mb_out) {
      *freed_mb_out = live_mem.InMiBF();
    }
  }
  return discarded;
}

void MdrMemorySaverService::RunIdleTabSweep() {
  if (!policy_.enabled || !profile_) {
    return;
  }
  ProfileBrowserCollection* collection =
      ProfileBrowserCollection::GetForProfile(profile_);
  if (!collection) {
    return;
  }

  const base::Time now = base::Time::Now();
  const base::TimeDelta threshold =
      base::Minutes(policy_.idle_timeout_minutes);
  std::vector<base::WeakPtr<content::WebContents>> candidates;

  collection->ForEach(
      [&](BrowserWindowInterface* browser) {
        TabStripModel* model = browser ? browser->GetTabStripModel() : nullptr;
        if (!model) {
          return true;
        }
        const int active_index = model->active_index();
        for (int i = 0; i < model->count(); ++i) {
          content::WebContents* wc = model->GetWebContentsAt(i);
          if (!wc) {
            continue;
          }
          const bool is_pinned = model->IsTabPinned(i);
          const tabs::TabInterface* tab = model->GetTabAtIndex(i);
          const bool is_active =
              (i == active_index) || (tab && tab->IsActivated());
          if (!IsWebContentsEligibleForSleep(wc, is_active, is_pinned)) {
            continue;
          }
          auto* unit = GetLifecycleUnitSafe(wc);
          if (!unit) {
            continue;
          }
          const base::Time last_focused = unit->GetLastFocusedTime();
          if (last_focused.is_null() || last_focused == base::Time::Max()) {
            continue;
          }
          if ((now - last_focused) >= threshold) {
            candidates.push_back(wc->GetWeakPtr());
          }
        }
        return true;
      },
      BrowserCollection::Order::kActivation);

  int slept_now = 0;
  for (const auto& weak_wc : candidates) {
    if (content::WebContents* wc = weak_wc.get()) {
      if (DiscardWebContents(wc, /*freed_mb_out=*/nullptr)) {
        ++slept_now;
      }
    }
  }

  if (slept_now > 0) {
    BroadcastMemoryStats();
  }
}

std::vector<TabMemoryInfo> MdrMemorySaverService::GetTabMemorySnapshot() const {
  std::vector<TabMemoryInfo> result;
  if (!profile_) {
    return result;
  }
  ProfileBrowserCollection* collection =
      ProfileBrowserCollection::GetForProfile(profile_);
  if (!collection) {
    return result;
  }

  const base::Time now = base::Time::Now();
  collection->ForEach(
      [&](BrowserWindowInterface* browser) {
        TabStripModel* model = browser ? browser->GetTabStripModel() : nullptr;
        if (!model) {
          return true;
        }
        const int active_index = model->active_index();
        for (int i = 0; i < model->count(); ++i) {
          content::WebContents* wc = model->GetWebContentsAt(i);
          if (!wc) {
            continue;
          }
          const tabs::TabInterface* tab = model->GetTabAtIndex(i);
          const bool is_pinned = model->IsTabPinned(i);
          const bool is_active =
              (i == active_index) || (tab && tab->IsActivated()) ||
              wc->GetVisibility() == content::Visibility::VISIBLE;
          const GURL& url = wc->GetLastCommittedURL();

          TabMemoryInfo info;
          info.tab_id = sessions::SessionTabHelper::IdForTab(wc).id();
          info.title = base::UTF16ToUTF8(wc->GetTitle());
          info.url = url.spec();
          info.host = url.has_host() ? base::ToLowerASCII(url.host()) : "";
          info.sleeping = wc->WasDiscarded();
          info.active = is_active;
          info.pinned = is_pinned;
          info.audible = wc->IsCurrentlyAudible();
          info.allowlisted = IsHostAllowlisted(info.host);

          if (info.sleeping) {
            info.memory_mb = 0.0;
            info.saved_memory_mb = GetSavedMemoryFootprint(wc).InMiBF();
          } else {
            info.memory_mb = GetLiveMemoryFootprint(wc).InMiBF();
            info.saved_memory_mb = 0.0;
          }

          if (auto* unit = GetLifecycleUnitSafe(wc)) {
            if (unit->GetTabState() == ::mojom::LifecycleUnitState::DISCARDED) {
              info.sleeping = true;
            }
            const base::Time last_focused = unit->GetLastFocusedTime();
            if (!last_focused.is_null() && last_focused != base::Time::Max() &&
                now > last_focused) {
              info.idle_seconds = (now - last_focused).InSeconds();
            }
          }

          info.can_sleep =
              IsWebContentsEligibleForSleep(wc, is_active, is_pinned);
          result.push_back(std::move(info));
        }
        return true;
      },
      BrowserCollection::Order::kActivation);

  return result;
}

base::DictValue MdrMemorySaverService::BuildSummaryDict(
    const std::vector<TabMemoryInfo>& tabs) const {
  int sleeping_tabs = 0;
  int active_tabs = 0;
  double total_memory_mb = 0.0;
  double current_saved_mb = 0.0;

  for (const TabMemoryInfo& t : tabs) {
    if (t.sleeping) {
      ++sleeping_tabs;
      current_saved_mb += t.saved_memory_mb;
    } else {
      ++active_tabs;
      total_memory_mb += t.memory_mb;
    }
  }

  const double session_saved_mb =
      static_cast<double>(session_memory_saved_kib_) / 1024.0;
  const double estimated_saved_mb = std::max(current_saved_mb, session_saved_mb);

  base::DictValue summary;
  summary.Set("totalTabs", static_cast<int>(tabs.size()));
  summary.Set("activeTabs", active_tabs);
  summary.Set("sleepingTabs", sleeping_tabs);
  summary.Set("totalMemoryMb", RoundToOneDecimal(total_memory_mb));
  summary.Set("estimatedSavedMb", RoundToOneDecimal(estimated_saved_mb));
  summary.Set("sessionTabsSlept", session_tabs_slept_);
  return summary;
}

base::DictValue MdrMemorySaverService::GetDashboardSnapshot() const {
  const std::vector<TabMemoryInfo> tabs = GetTabMemorySnapshot();
  base::DictValue root;
  root.Set("policy", GetPolicyDict());
  root.Set("summary", BuildSummaryDict(tabs));

  base::ListValue tab_list;
  for (const TabMemoryInfo& t : tabs) {
    tab_list.Append(TabMemoryInfoToDict(t));
  }
  root.Set("tabs", std::move(tab_list));
  return root;
}

base::DictValue MdrMemorySaverService::GetTabMemoryInfoForWebContents(
    content::WebContents* wc) const {
  base::DictValue dict;
  if (!wc) {
    return dict;
  }
  const bool sleeping = wc->WasDiscarded();
  const double memory_mb =
      sleeping ? 0.0 : GetLiveMemoryFootprint(wc).InMiBF();
  const double saved_mb =
      sleeping ? GetSavedMemoryFootprint(wc).InMiBF() : 0.0;

  dict.Set("tabId", sessions::SessionTabHelper::IdForTab(wc).id());
  dict.Set("memoryMb", RoundToOneDecimal(memory_mb));
  dict.Set("savedMemoryMb", RoundToOneDecimal(saved_mb));
  dict.Set("sleeping", sleeping);
  const GURL& url = wc->GetLastCommittedURL();
  dict.Set("allowlisted",
           url.has_host() && IsHostAllowlisted(url.host()));
  return dict;
}

void MdrMemorySaverService::RequestMemoryRefresh() {
  if (!performance_manager::PerformanceManager::IsAvailable() ||
      !g_browser_process || !g_browser_process->resource_coordinator_parts()) {
    return;
  }
  if (TabResourceUsageCollector* collector = TabResourceUsageCollector::Get()) {
    collector->ImmediatelyRefreshMetricsForAllTabs();
  }
}

base::DictValue MdrMemorySaverService::SleepInactiveTabsNow() {
  int slept_count = 0;
  int skipped_count = 0;
  double freed_mb = 0.0;

  if (profile_) {
    if (ProfileBrowserCollection* collection =
            ProfileBrowserCollection::GetForProfile(profile_)) {
      std::vector<base::WeakPtr<content::WebContents>> candidates;
      collection->ForEach(
          [&](BrowserWindowInterface* browser) {
            TabStripModel* model =
                browser ? browser->GetTabStripModel() : nullptr;
            if (!model) {
              return true;
            }
            const int active_index = model->active_index();
            for (int i = 0; i < model->count(); ++i) {
              content::WebContents* wc = model->GetWebContentsAt(i);
              if (!wc || wc->WasDiscarded()) {
                continue;
              }
              const bool is_pinned = model->IsTabPinned(i);
              const tabs::TabInterface* tab = model->GetTabAtIndex(i);
              const bool is_active =
                  (i == active_index) || (tab && tab->IsActivated());
              if (IsWebContentsEligibleForSleep(wc, is_active, is_pinned)) {
                candidates.push_back(wc->GetWeakPtr());
              } else {
                ++skipped_count;
              }
            }
            return true;
          },
          BrowserCollection::Order::kActivation);

      for (const auto& weak_wc : candidates) {
        if (content::WebContents* wc = weak_wc.get()) {
          double tab_freed = 0.0;
          if (DiscardWebContents(wc, &tab_freed)) {
            ++slept_count;
            freed_mb += tab_freed;
          } else {
            ++skipped_count;
          }
        }
      }
    }
  }

  BroadcastMemoryStats();

  const std::vector<TabMemoryInfo> tabs = GetTabMemorySnapshot();
  base::DictValue result;
  result.Set("sleptCount", slept_count);
  result.Set("freedMemoryMb", RoundToOneDecimal(freed_mb));
  result.Set("skippedCount", skipped_count);
  result.Set("summary", BuildSummaryDict(tabs));
  return result;
}

bool MdrMemorySaverService::SleepTabById(int tab_id) {
  if (!profile_ || tab_id <= 0) {
    return false;
  }
  ProfileBrowserCollection* collection =
      ProfileBrowserCollection::GetForProfile(profile_);
  if (!collection) {
    return false;
  }

  base::WeakPtr<content::WebContents> target;
  collection->ForEach(
      [&](BrowserWindowInterface* browser) {
        TabStripModel* model = browser ? browser->GetTabStripModel() : nullptr;
        if (!model) {
          return true;
        }
        for (int i = 0; i < model->count(); ++i) {
          content::WebContents* wc = model->GetWebContentsAt(i);
          if (wc && sessions::SessionTabHelper::IdForTab(wc).id() == tab_id) {
            const bool is_active = (i == model->active_index());
            if (!is_active && !wc->WasDiscarded() &&
                IsUrlEligibleForSleep(wc->GetLastCommittedURL())) {
              target = wc->GetWeakPtr();
            }
            return false;
          }
        }
        return true;
      },
      BrowserCollection::Order::kActivation);

  if (!target) {
    return false;
  }
  const bool ok = DiscardWebContents(target.get(), /*freed_mb_out=*/nullptr);
  if (ok) {
    BroadcastMemoryStats();
  }
  return ok;
}

bool MdrMemorySaverService::WakeTabById(int tab_id) {
  if (!profile_ || tab_id <= 0) {
    return false;
  }
  ProfileBrowserCollection* collection =
      ProfileBrowserCollection::GetForProfile(profile_);
  if (!collection) {
    return false;
  }

  bool woke = false;
  collection->ForEach(
      [&](BrowserWindowInterface* browser) {
        TabStripModel* model = browser ? browser->GetTabStripModel() : nullptr;
        if (!model) {
          return true;
        }
        for (int i = 0; i < model->count(); ++i) {
          content::WebContents* wc = model->GetWebContentsAt(i);
          if (wc && sessions::SessionTabHelper::IdForTab(wc).id() == tab_id) {
            if (wc->WasDiscarded()) {
              wc->GetController().LoadIfNecessary();
              woke = true;
            }
            return false;
          }
        }
        return true;
      },
      BrowserCollection::Order::kActivation);

  if (woke) {
    BroadcastMemoryStats();
  }
  return woke;
}

void MdrMemorySaverService::BroadcastMemoryStats() {
  if (!core_service_) {
    return;
  }
  const std::vector<TabMemoryInfo> tabs = GetTabMemorySnapshot();
  base::DictValue payload;
  payload.Set("policy", GetPolicyDict());
  payload.Set("summary", BuildSummaryDict(tabs));
  core_service_->BroadcastEvent("memory:stats", base::Value(std::move(payload)));
}

}  // namespace mdr
