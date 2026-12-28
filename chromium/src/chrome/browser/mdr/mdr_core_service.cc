// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/mdr_core_service.h"

#include <algorithm>
#include <cmath>
#include <ranges>
#include <utility>

#include "base/functional/bind.h"
#include "base/json/json_writer.h"
#include "base/strings/pattern.h"
#include "base/strings/string_util.h"
#include "base/task/sequenced_task_runner.h"
#include "base/task/thread_pool.h"
#include "chrome/browser/browser_process.h"
#include "chrome/browser/mdr/mdr_background_pages.h"
#include "chrome/browser/mdr/mdr_prefs.h"
#include "chrome/browser/mdr/net/mdr_proxying_url_loader_factory.h"
#include "chrome/browser/mdr/net/mdr_shields_engine.h"
#include "chrome/browser/mdr/net/mdr_xray_telemetry_service.h"
#include "chrome/browser/mdr/services/mdr_file_watcher_service.h"
#include "chrome/browser/mdr/services/mdr_http_gateway.h"
#include "chrome/browser/mdr/services/mdr_local_runner.h"
#include "chrome/browser/mdr/services/mdr_memory_saver_service.h"
#include "chrome/browser/mdr/services/mdr_mihomo_service.h"
#include "chrome/browser/mdr/services/mdr_sync_service.h"
#include "chrome/browser/mdr/mdr_shell_delegate.h"
#include "chrome/browser/mdr/storage/mdr_secret_store.h"
#include "chrome/browser/mdr/webui/mdr_assets_data_source.h"
#include "chrome/browser/mdr/webui/mdr_file_registry.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "components/prefs/pref_service.h"
#include "content/public/browser/storage_partition.h"
#include "url/gurl.h"

namespace mdr {

MdrCoreService::MdrCoreService(Profile* profile)
    : profile_(profile),
      db_runner_(base::ThreadPool::CreateSequencedTaskRunner(
          {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
           base::TaskShutdownBehavior::BLOCK_SHUTDOWN})),
      db_(db_runner_,
          profile->GetPath().Append(FILE_PATH_LITERAL("mdr_store.db"))),
      secret_store_(std::make_unique<MdrSecretStore>(
          g_browser_process ? g_browser_process->os_crypt_async() : nullptr)),
      file_watcher_(std::make_unique<MdrFileWatcherService>(
          base::BindRepeating(&MdrCoreService::OnWatchedFileChanged,
                              base::Unretained(this)))),
      local_runner_(std::make_unique<MdrLocalRunner>()),
      memory_saver_service_(
          std::make_unique<MdrMemorySaverService>(profile, this)),
      mihomo_service_(std::make_unique<MdrMihomoService>(profile, this)),
      file_registry_(std::make_unique<MdrFileRegistry>()),
      shields_engine_(std::make_unique<MdrShieldsEngine>()),
      sync_service_(std::make_unique<MdrSyncService>(profile, this)),
      background_pages_(std::make_unique<MdrBackgroundPages>(profile)),
      xray_telemetry_(std::make_unique<MdrXrayTelemetryService>(
          base::BindRepeating(&MdrCoreService::OnXrayEvent,
                              base::Unretained(this)))) {
  EnsureMdrDataSourcesRegistered(profile_);
  db_.AsyncCall(base::IgnoreResult(&MdrDatabase::Init));
  RefreshRuntimeRules();
  SyncShieldsFromPrefs();
  SyncPageAgentPrefs();
  if (profile_ && profile_->GetPrefs()) {
    shields_pref_registrar_.Init(profile_->GetPrefs());
    auto on_shields_pref = base::BindRepeating(
        &MdrCoreService::SyncShieldsFromPrefs, base::Unretained(this));
    shields_pref_registrar_.Add(prefs::kMdrShieldsEnabled, on_shields_pref);
    shields_pref_registrar_.Add(prefs::kMdrShieldsCosmeticEnabled,
                                on_shields_pref);
    shields_pref_registrar_.Add(prefs::kMdrShieldsPausedHosts, on_shields_pref);
    shields_pref_registrar_.Add(prefs::kMdrShieldsCustomRules, on_shields_pref);
    shields_pref_registrar_.Add(
        prefs::kMdrSettingsJson,
        base::BindRepeating(&MdrCoreService::SyncPageAgentPrefs,
                            base::Unretained(this)));
  }
  if (shields_engine_) {
    shields_engine_->SetBlockedObserver(
        base::BindRepeating(
            [](base::WeakPtr<MdrCoreService> self,
               const MdrShieldsBlockedEntry& e) {
              if (!self) {
                return;
              }
              if (self->xray_telemetry_) {
                self->xray_telemetry_->RecordShieldsBlocked(
                    e.tab_id, e.url, e.resource_type, e.rule);
              }
              base::DictValue payload = e.ToDict();
              payload.Set("tabBlocked",
                          static_cast<double>(
                              self->shields_engine_->GetTabBlockedCount(
                                  e.tab_id)));
              payload.Set("totalBlocked",
                          static_cast<double>(
                              self->shields_engine_->GetTotalBlockedCount()));
              self->BroadcastEvent("shields:blocked",
                                   base::Value(std::move(payload)));
            },
            weak_ptr_factory_.GetWeakPtr()),
        base::SequencedTaskRunner::GetCurrentDefault());
  }
  if (mihomo_service_) {
    mihomo_service_->Initialize();
  }
  if (memory_saver_service_) {
    memory_saver_service_->Initialize();
  }
  if (sync_service_) {
    sync_service_->Initialize();
  }

  // Preload mdr-page-agent.js asynchronously so navigations receive it with
  // zero disk I/O on the UI thread.
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE,
      {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
       base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
      base::BindOnce(&MdrAssetsDataSource::LoadAssetBlocking,
                     std::string(kMdrPageAgentAssetPath)),
      base::BindOnce(&MdrCoreService::OnPageAgentLoaded,
                     weak_ptr_factory_.GetWeakPtr()));
}

MdrCoreService::~MdrCoreService() = default;

void MdrCoreService::Shutdown() {
  shields_pref_registrar_.RemoveAll();
  if (shell_delegate_) {
    shell_delegate_->OnCoreServiceShutdown(profile_);
  }
  background_pages_->Shutdown();
  if (sync_service_) {
    sync_service_->Shutdown();
  }
  if (memory_saver_service_) {
    memory_saver_service_->Shutdown();
  }
  if (mihomo_service_) {
    mihomo_service_->Shutdown();
  }
  if (file_watcher_) {
    file_watcher_->Shutdown();
  }
  http_gateway_.reset();
  weak_ptr_factory_.InvalidateWeakPtrs();
}

MdrHttpGateway* MdrCoreService::http_gateway() {
  if (!http_gateway_ && profile_) {
    if (content::StoragePartition* partition =
            profile_->GetDefaultStoragePartition()) {
      http_gateway_ = std::make_unique<MdrHttpGateway>(
          partition->GetURLLoaderFactoryForBrowserProcess());
    }
  }
  return http_gateway_.get();
}

base::CallbackListSubscription MdrCoreService::AddEventListener(
    EventCallback cb) {
  return event_listeners_.Add(std::move(cb));
}

void MdrCoreService::BroadcastEvent(const std::string& channel,
                                    base::Value payload) {
  event_listeners_.Notify(channel, payload);
}

void MdrCoreService::RefreshRuntimeRules() {
  db_.AsyncCall(&MdrDatabase::LoadRuntimeRuleSnapshot)
      .Then(base::BindOnce(&MdrCoreService::OnRuntimeRulesLoaded,
                           weak_ptr_factory_.GetWeakPtr()));
}

void MdrCoreService::OnRuntimeRulesLoaded(MdrRuntimeRuleSnapshot snapshot) {
  cached_rules_ = std::move(snapshot);
}

void MdrCoreService::UpdateCachedScriptValue(const std::string& script_id,
                                             const std::string& key,
                                             const std::string& value) {
  if (script_id.empty() || key.empty()) {
    return;
  }
  cached_rules_.script_values[script_id][key] = value;
}

void MdrCoreService::OnPageAgentLoaded(std::optional<std::string> agent_js) {
  if (agent_js.has_value()) {
    cached_page_agent_js_ = std::move(*agent_js);
  }
}

void MdrCoreService::SyncPageAgentPrefs() {
  const PrefService* ps = profile_ ? profile_->GetPrefs() : nullptr;
  if (!ps) {
    return;
  }
  base::DictValue snap = prefs::GetSettingsSnapshot(ps);
  if (const base::DictValue* pa = snap.FindDict("pageAgent")) {
    page_agent_flags_.vim_enabled = pa->FindBool("vimNav").value_or(true);
    page_agent_flags_.gestures_enabled =
        pa->FindBool("mouseGestures").value_or(true);
    page_agent_flags_.super_drag_enabled =
        pa->FindBool("superDrag").value_or(true);
    page_agent_flags_.video_gestures_enabled =
        pa->FindBool("videoGestures").value_or(true);
    page_agent_flags_.mini_menu_enabled =
        pa->FindBool("miniMenu").value_or(true);
    page_agent_flags_.dwell_index_enabled =
        pa->FindBool("dwellIndex").value_or(true);
  }
}

// static
std::string MdrCoreService::ResolveAgentModuleAssetPath(
    std::string_view module_name) {
  if (module_name == "core") {
    return std::string(kMdrPageAgentAssetPath);
  }
  if (module_name == "reading" || module_name == "uiux" ||
      module_name == "advanced" || module_name == "page-tools") {
    return std::string(kMdrPageAgentModulesPrefix) + std::string(module_name) +
           ".js";
  }
  return std::string();
}

std::optional<std::string> MdrCoreService::GetCachedAgentModuleJs(
    std::string_view module_name) const {
  if (module_name == "core") {
    if (!cached_page_agent_js_.empty()) {
      return cached_page_agent_js_;
    }
    return std::nullopt;
  }
  auto it = cached_agent_modules_.find(std::string(module_name));
  if (it != cached_agent_modules_.end() && !it->second.empty()) {
    return it->second;
  }
  return std::nullopt;
}

void MdrCoreService::LoadAgentModuleAsync(
    const std::string& module_name,
    base::OnceCallback<void(const std::string&)> callback) {
  if (auto cached = GetCachedAgentModuleJs(module_name)) {
    std::move(callback).Run(*cached);
    return;
  }
  const std::string asset_path = ResolveAgentModuleAssetPath(module_name);
  if (asset_path.empty()) {
    std::move(callback).Run(std::string());
    return;
  }
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE,
      {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
       base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
      base::BindOnce(&MdrAssetsDataSource::LoadAssetBlocking, asset_path),
      base::BindOnce(&MdrCoreService::OnAgentModuleLoaded,
                     weak_ptr_factory_.GetWeakPtr(), module_name,
                     std::move(callback)));
}

void MdrCoreService::OnAgentModuleLoaded(
    std::string module_name,
    base::OnceCallback<void(const std::string&)> callback,
    std::optional<std::string> module_js) {
  if (module_js.has_value() && !module_js->empty()) {
    if (module_name == "core") {
      cached_page_agent_js_ = *module_js;
    } else {
      cached_agent_modules_[module_name] = *module_js;
    }
    std::move(callback).Run(*module_js);
    return;
  }
  std::move(callback).Run(std::string());
}

void MdrCoreService::OnWatchedFileChanged(const std::string& watch_id,
                                          const base::FilePath& file_path,
                                          int64_t mtime_ms) {
  base::DictValue payload;
  payload.Set("watchId", watch_id);
  payload.Set("path", file_path.AsUTF8Unsafe());
  payload.Set("mtimeMs", static_cast<double>(mtime_ms));
  // Emit both channel names to satisfy mdr://reader ('fileChanged') and
  // docs/rpc-contract.md ('file:changed').
  BroadcastEvent("fileChanged", base::Value(payload.Clone()));
  BroadcastEvent("file:changed", base::Value(std::move(payload)));
}

void MdrCoreService::OnXrayEvent(base::DictValue event) {
  BroadcastEvent("xray:event", base::Value(std::move(event)));
}

void MdrCoreService::SyncShieldsFromPrefs() {
  const PrefService* ps = profile_ ? profile_->GetPrefs() : nullptr;
  if (!ps || !shields_engine_) {
    return;
  }
  shields_engine_->SetGlobalEnabled(ps->GetBoolean(prefs::kMdrShieldsEnabled));
  shields_engine_->SetCosmeticEnabled(
      ps->GetBoolean(prefs::kMdrShieldsCosmeticEnabled));
  shields_engine_->LoadPausedHosts(ps->GetList(prefs::kMdrShieldsPausedHosts));
  shields_engine_->SetCustomRules(ps->GetString(prefs::kMdrShieldsCustomRules));
  BroadcastEvent("shields:changed",
                 base::Value(shields_engine_->GetStatusDict(0, "")));
}

// static
bool MdrCoreService::MatchesHostPattern(std::string_view pattern,
                                        std::string_view host) {
  if (pattern.empty() || host.empty()) {
    return false;
  }
  if (pattern == "*" || pattern == "<all_urls>") {
    return true;
  }
  const std::string lower_pat = base::ToLowerASCII(pattern);
  const std::string lower_host = base::ToLowerASCII(host);
  if (lower_pat == lower_host) {
    return true;
  }
  if (lower_pat.starts_with("*.")) {
    std::string_view suffix = std::string_view(lower_pat).substr(1);
    std::string_view bare = std::string_view(lower_pat).substr(2);
    return lower_host == bare || lower_host.ends_with(suffix);
  }
  return base::MatchPattern(lower_host, lower_pat);
}

// static
bool MdrCoreService::MatchesUrlPattern(std::string_view pattern,
                                       const GURL& url) {
  if (pattern.empty() || !url.is_valid()) {
    return false;
  }
  if (pattern == "*" || pattern == "<all_urls>" || pattern == "*://*/*") {
    return url.SchemeIsHTTPOrHTTPS();
  }
  if (pattern.find("://") == std::string_view::npos) {
    return MatchesHostPattern(pattern, url.host());
  }
  return base::MatchPattern(url.spec(), pattern);
}

mojom::MdrDomainPayloadPtr MdrCoreService::BuildDomainPayloadForUrl(
    const GURL& url) const {
  auto payload = mojom::MdrDomainPayload::New();
  if (!url.is_valid() || !url.SchemeIsHTTPOrHTTPS()) {
    return payload;
  }

  payload->vim_enabled = page_agent_flags_.vim_enabled;
  payload->gestures_enabled = page_agent_flags_.gestures_enabled;
  payload->super_drag_enabled = page_agent_flags_.super_drag_enabled;
  payload->video_gestures_enabled = page_agent_flags_.video_gestures_enabled;
  payload->mini_menu_enabled = page_agent_flags_.mini_menu_enabled;
  payload->dwell_index_enabled = page_agent_flags_.dwell_index_enabled;

  const PrefService* pref_service = profile_ ? profile_->GetPrefs() : nullptr;
  if (pref_service) {
    payload->time_dilation = pref_service->GetDouble(prefs::kMdrTimeDilation);
  }

  const std::string_view host = url.host();
  for (const auto& sp : cached_rules_.site_prefs) {
    if (MatchesHostPattern(sp.host, host)) {
      payload->god_mode = sp.god_mode;
      payload->auto_reader = sp.auto_reader;
      payload->video_rate = sp.video_rate;
      payload->block_autoplay = sp.block_autoplay;
      break;
    }
  }

  bool has_dom_patch = false;
  for (const auto& p : cached_rules_.patches) {
    if (p.enabled && MatchesHostPattern(p.host_pattern, host)) {
      if (p.kind == "dom") {
        has_dom_patch = true;
      }
      auto mp = mojom::MdrDomPatch::New();
      mp->id = p.id;
      mp->kind = p.kind;
      mp->selector = p.selector;
      mp->payload = p.payload;
      payload->patches.push_back(std::move(mp));
    }
  }

  // ADR-0002 D4: Inject Built-in Shields cosmetic CSS hiding rules at
  // document-start alongside user DOM patches.
  if (shields_engine_) {
    std::string cosmetic_css = shields_engine_->GetCosmeticCssForHost(host);
    if (!cosmetic_css.empty()) {
      auto mp = mojom::MdrDomPatch::New();
      mp->id = "mdr_shields_cosmetic";
      mp->kind = "css";
      mp->payload = std::move(cosmetic_css);
      payload->patches.push_back(std::move(mp));
    }
  }

  // ADR-0002 D3: Only include the micro core stub when at least one passive
  // feature, per-site automation, or DOM patch requires document-end injection;
  // otherwise send empty JS so zero isolated V8 context is created.
  const bool needs_eager_agent =
      payload->vim_enabled || payload->gestures_enabled ||
      payload->super_drag_enabled || payload->video_gestures_enabled ||
      payload->mini_menu_enabled || payload->dwell_index_enabled ||
      payload->auto_reader || payload->god_mode || payload->block_autoplay ||
      std::abs(payload->video_rate - 1.0) > 1e-6 || has_dom_patch;
  if (needs_eager_agent) {
    payload->page_agent_js = cached_page_agent_js_;
  }

  for (const auto& sc : cached_rules_.scripts) {
    if (!sc.enabled) {
      continue;
    }
    bool matched = sc.matches.empty();
    for (const auto& m : sc.matches) {
      if (MatchesUrlPattern(m, url)) {
        matched = true;
        break;
      }
    }
    if (!matched) {
      continue;
    }
    auto ms = mojom::MdrUserScript::New();
    ms->id = sc.id;
    ms->name = sc.name;
    ms->run_at = sc.run_at.empty() ? "document-end" : sc.run_at;
    ms->grants = sc.grants;
    ms->code = sc.code;
    ms->main_world = sc.grants.empty() ||
                     std::ranges::contains(sc.grants, std::string("none"));
    auto kv_it = cached_rules_.script_values.find(sc.id);
    if (kv_it != cached_rules_.script_values.end() && !kv_it->second.empty()) {
      base::DictValue kv_dict;
      for (const auto& [k, v] : kv_it->second) {
        kv_dict.Set(k, v);
      }
      ms->values_json = base::WriteJson(kv_dict).value_or("{}");
    } else {
      ms->values_json = "{}";
    }
    payload->scripts.push_back(std::move(ms));
  }

  return payload;
}

namespace {

bool MatchesMockPattern(std::string_view raw_pattern, const GURL& url) {
  std::string_view pattern =
      base::TrimWhitespaceASCII(raw_pattern, base::TRIM_ALL);
  if (pattern.empty() || !url.is_valid()) {
    return false;
  }
  if (MdrCoreService::MatchesUrlPattern(pattern, url) ||
      base::MatchPattern(url.spec(), pattern)) {
    return true;
  }
  if (pattern.find("://") == std::string_view::npos) {
    if (pattern.starts_with('/')) {
      return base::MatchPattern(url.PathForRequest(), pattern);
    }
    if (pattern.find('/') != std::string_view::npos ||
        pattern.find(':') != std::string_view::npos) {
      return base::MatchPattern(url.spec(), "*://" + std::string(pattern));
    }
  }
  return false;
}

}  // namespace

std::optional<MdrCachedMockRule> MdrCoreService::MatchMockRule(
    const GURL& url,
    std::string_view method) const {
  if (!url.is_valid() || cached_rules_.mock_rules.empty()) {
    return std::nullopt;
  }
  const std::string upper_method = base::ToUpperASCII(method);
  for (const auto& rule : cached_rules_.mock_rules) {
    if (!rule.enabled || rule.url_pattern.empty()) {
      continue;
    }
    const std::string lower_kind = base::ToLowerASCII(rule.kind);
    if (lower_kind == "cors-bypass" || lower_kind == "csp-bypass") {
      continue;
    }
    if (!rule.method.empty() && rule.method != "*" &&
        base::ToUpperASCII(rule.method) != upper_method) {
      continue;
    }
    if (MatchesMockPattern(rule.url_pattern, url)) {
      return rule;
    }
  }
  return std::nullopt;
}

bool MdrCoreService::ShouldBypassCorsCsp(const GURL& url) const {
  if (!url.is_valid()) {
    return false;
  }
  if (IsCorsBypassHost(url.host())) {
    return true;
  }
  for (const auto& rule : cached_rules_.mock_rules) {
    if (!rule.enabled || rule.url_pattern.empty()) {
      continue;
    }
    const std::string lower_kind = base::ToLowerASCII(rule.kind);
    if (lower_kind != "cors-bypass" && lower_kind != "csp-bypass") {
      continue;
    }
    if (MatchesMockPattern(rule.url_pattern, url)) {
      return true;
    }
  }
  return false;
}

void MdrCoreService::SetCorsBypassHost(const std::string& host, bool enabled) {
  const std::string lower = base::ToLowerASCII(host);
  if (lower.empty()) {
    return;
  }
  if (enabled) {
    cors_bypass_hosts_.insert(lower);
  } else {
    cors_bypass_hosts_.erase(lower);
  }
}

bool MdrCoreService::IsCorsBypassHost(std::string_view host) const {
  if (cors_bypass_hosts_.empty()) {
    return false;
  }
  const std::string lower = base::ToLowerASCII(host);
  for (const auto& pat : cors_bypass_hosts_) {
    if (MatchesHostPattern(pat, lower)) {
      return true;
    }
  }
  return false;
}

base::ListValue MdrCoreService::ListCorsBypassHosts() const {
  base::ListValue list;
  for (const auto& h : cors_bypass_hosts_) {
    list.Append(h);
  }
  return list;
}

bool MdrCoreService::ShouldProxyNetworkRequests() const {
  return MdrProxyingURLLoaderFactory::ShouldProxyRequests(
      xray_telemetry_.get(),
      MdrProxyingURLLoaderFactory::HasActiveMockOrCorsRules(
          cached_rules_.mock_rules, !cors_bypass_hosts_.empty()));
}

void MdrCoreService::SetFocusTimerState(base::DictValue state) {
  focus_timer_state_ = state.Clone();
  BroadcastEvent("focus:timer", base::Value(std::move(state)));
}

base::DictValue MdrCoreService::SetPendingSelectionTranslate(
    base::DictValue payload) {
  ++pending_selection_seq_;
  payload.Set("seq", static_cast<double>(pending_selection_seq_));
  payload.Set(
      "timestampMs",
      static_cast<double>(base::Time::Now().InMillisecondsSinceUnixEpoch()));
  pending_selection_translate_ = payload.Clone();
  pending_selection_time_ = base::TimeTicks::Now();
  return payload;
}

std::optional<base::DictValue>
MdrCoreService::ConsumePendingSelectionTranslate() {
  if (!pending_selection_translate_.has_value()) {
    return std::nullopt;
  }
  if (base::TimeTicks::Now() - pending_selection_time_ > base::Seconds(60)) {
    pending_selection_translate_.reset();
    return std::nullopt;
  }
  base::DictValue out = std::move(*pending_selection_translate_);
  pending_selection_translate_.reset();
  return out;
}

base::DictValue MdrCoreService::SetPendingRecordRegion(
    base::DictValue payload) {
  ++pending_record_region_seq_;
  payload.Set("seq", static_cast<double>(pending_record_region_seq_));
  payload.Set(
      "timestampMs",
      static_cast<double>(base::Time::Now().InMillisecondsSinceUnixEpoch()));
  pending_record_region_ = payload.Clone();
  pending_record_region_time_ = base::TimeTicks::Now();
  return payload;
}

std::optional<base::DictValue> MdrCoreService::ConsumePendingRecordRegion() {
  if (!pending_record_region_.has_value()) {
    return std::nullopt;
  }
  if (base::TimeTicks::Now() - pending_record_region_time_ >
      base::Seconds(120)) {
    pending_record_region_.reset();
    return std::nullopt;
  }
  base::DictValue out = std::move(*pending_record_region_);
  pending_record_region_.reset();
  return out;
}

void MdrCoreService::SetRecordingStatus(base::DictValue status) {
  recording_status_ = status.Clone();
  BroadcastEvent("record:status", base::Value(std::move(status)));
}

}  // namespace mdr
