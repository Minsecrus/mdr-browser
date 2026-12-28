// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_MDR_CORE_SERVICE_H_
#define CHROME_BROWSER_MDR_MDR_CORE_SERVICE_H_

#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "base/callback_list.h"
#include "base/containers/flat_map.h"
#include "base/containers/flat_set.h"
#include "base/files/file_path.h"
#include "base/functional/callback.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/scoped_refptr.h"
#include "base/memory/weak_ptr.h"
#include "base/task/sequenced_task_runner.h"
#include "base/threading/sequence_bound.h"
#include "base/time/time.h"
#include "base/values.h"
#include "chrome/browser/mdr/storage/mdr_database.h"
#include "chrome/common/mdr/mdr_frame.mojom.h"
#include "components/keyed_service/core/keyed_service.h"
#include "components/prefs/pref_change_registrar.h"

class GURL;
class Profile;

namespace mdr {

class MdrFileRegistry;
class MdrFileWatcherService;
class MdrHttpGateway;
class MdrLocalRunner;
class MdrMemorySaverService;
class MdrMihomoService;
class MdrSecretStore;
class MdrShellDelegate;
class MdrShieldsEngine;
class MdrBackgroundPages;
class MdrSyncService;
class MdrXrayTelemetryService;

// Central Profile-scoped coordinator owning MDR Browser's SQLite FTS5 store,
// DPAPI secret store, HTTP/AI gateway, local file watcher, sandboxed compiler
// runner, capability token file registry, X-Ray telemetry ring buffer, and
// UI-thread rule caches.
class MdrCoreService : public KeyedService {
 public:
  using EventCallback =
      base::RepeatingCallback<void(const std::string& channel,
                                   const base::Value& payload)>;

  explicit MdrCoreService(Profile* profile);
  MdrCoreService(const MdrCoreService&) = delete;
  MdrCoreService& operator=(const MdrCoreService&) = delete;
  ~MdrCoreService() override;

  // KeyedService:
  void Shutdown() override;

  Profile* profile() const { return profile_; }
  base::SequenceBound<MdrDatabase>& db() { return db_; }
  MdrSecretStore* secret_store() { return secret_store_.get(); }
  MdrHttpGateway* http_gateway();
  MdrFileWatcherService* file_watcher() { return file_watcher_.get(); }
  MdrLocalRunner* local_runner() { return local_runner_.get(); }
  MdrMemorySaverService* memory_saver_service() {
    return memory_saver_service_.get();
  }
  MdrMihomoService* mihomo_service() { return mihomo_service_.get(); }
  MdrFileRegistry* file_registry() { return file_registry_.get(); }
  MdrShieldsEngine* shields_engine() { return shields_engine_.get(); }
  MdrSyncService* sync_service() { return sync_service_.get(); }
  MdrBackgroundPages* background_pages() { return background_pages_.get(); }
  MdrXrayTelemetryService* xray_telemetry() { return xray_telemetry_.get(); }

  // Synchronizes MdrShieldsEngine runtime state from Profile Prefs.
  void SyncShieldsFromPrefs();

  // Synchronizes cached passive page-agent feature flags from Profile Prefs.
  void SyncPageAgentPrefs();

  // Resolves "core" or a named lazy module ("reading", "uiux", "advanced",
  // "page-tools") to its asset path inside mdr_assets.zip. Returns empty on
  // unknown module names.
  static std::string ResolveAgentModuleAssetPath(std::string_view module_name);

  // Returns cached JS for "core" or a lazy module if already loaded in memory.
  std::optional<std::string> GetCachedAgentModuleJs(
      std::string_view module_name) const;

  // Loads "core" or a named lazy module asynchronously (returning immediately
  // when already cached) and invokes |callback| with the JS source or "".
  void LoadAgentModuleAsync(
      const std::string& module_name,
      base::OnceCallback<void(const std::string&)> callback);

  void SetShellDelegate(MdrShellDelegate* delegate) {
    shell_delegate_ = delegate;
  }
  MdrShellDelegate* shell_delegate() const { return shell_delegate_; }

  base::WeakPtr<MdrCoreService> GetWeakPtr() {
    return weak_ptr_factory_.GetWeakPtr();
  }

  // Subscribes an mdr:// WebUI handler to receive asynchronous push events.
  base::CallbackListSubscription AddEventListener(EventCallback cb);

  // Broadcasts an event to all connected mdr:// WebUI listeners.
  void BroadcastEvent(const std::string& channel, base::Value payload);

  // Refreshes the in-memory UI-thread rule snapshot from SQLite after any
  // patch / script / mock rule / site pref mutation.
  void RefreshRuntimeRules();

  // Builds a zero-flicker domain payload synchronously on the UI thread for
  // |url| (matched DOM patches, UserScripts, site prefs, time dilation, and
  // cached mdr-page-agent.js).
  mojom::MdrDomainPayloadPtr BuildDomainPayloadForUrl(const GURL& url) const;

  // Updates the in-memory UI-thread UserScript KV cache synchronously so
  // subsequent navigations receive updated GM_getValue entries immediately.
  void UpdateCachedScriptValue(const std::string& script_id,
                               const std::string& key,
                               const std::string& value);

  // Synchronous UI-thread mock rule lookup for URLLoader proxies.
  std::optional<MdrCachedMockRule> MatchMockRule(
      const GURL& url,
      std::string_view method) const;

  // Per-host CORS & CSP bypass control (including enabled cors-bypass /
  // csp-bypass rules stored in mock_rules).
  void SetCorsBypassHost(const std::string& host, bool enabled);
  bool IsCorsBypassHost(std::string_view host) const;
  bool ShouldBypassCorsCsp(const GURL& url) const;
  base::ListValue ListCorsBypassHosts() const;

  // Returns true if network proxy should inspect requests (X-Ray always
  // captures lightweight HTTP/HTTPS metadata, or mock/CORS rules are active).
  bool ShouldProxyNetworkRequests() const;

  // Focus Pomodoro timer state shared with topbar / sidepanel / mdr://focus.
  void SetFocusTimerState(base::DictValue state);
  const base::DictValue& focus_timer_state() const {
    return focus_timer_state_;
  }

  // Pending selection-to-translate payload cached across cold Side Sheet
  // startup or async tab mounting.
  base::DictValue SetPendingSelectionTranslate(base::DictValue payload);
  std::optional<base::DictValue> ConsumePendingSelectionTranslate();

  // Pending custom region/lasso selection passed from the in-page picker
  // (Alt+Shift+4) to mdr://record Studio.
  base::DictValue SetPendingRecordRegion(base::DictValue payload);
  std::optional<base::DictValue> ConsumePendingRecordRegion();

  // Live screen-recording state synchronized with top-bar status pill and
  // mdr://record Studio.
  void SetRecordingStatus(base::DictValue status);
  const base::DictValue& recording_status() const { return recording_status_; }

  // Matches a wildcard host pattern ("*", "example.com", "*.example.com") or
  // UserScript @match pattern ("*://*.example.com/*", "<all_urls>").
  static bool MatchesHostPattern(std::string_view pattern,
                                 std::string_view host);
  static bool MatchesUrlPattern(std::string_view pattern, const GURL& url);

 private:
  void OnRuntimeRulesLoaded(MdrRuntimeRuleSnapshot snapshot);
  void OnPageAgentLoaded(std::optional<std::string> agent_js);
  void OnAgentModuleLoaded(
      std::string module_name,
      base::OnceCallback<void(const std::string&)> callback,
      std::optional<std::string> module_js);
  void OnWatchedFileChanged(const std::string& watch_id,
                            const base::FilePath& file_path,
                            int64_t mtime_ms);
  void OnXrayEvent(base::DictValue event);

  raw_ptr<Profile> profile_;
  scoped_refptr<base::SequencedTaskRunner> db_runner_;
  base::SequenceBound<MdrDatabase> db_;
  std::unique_ptr<MdrSecretStore> secret_store_;
  std::unique_ptr<MdrHttpGateway> http_gateway_;
  std::unique_ptr<MdrFileWatcherService> file_watcher_;
  std::unique_ptr<MdrLocalRunner> local_runner_;
  std::unique_ptr<MdrMemorySaverService> memory_saver_service_;
  std::unique_ptr<MdrMihomoService> mihomo_service_;
  std::unique_ptr<MdrFileRegistry> file_registry_;
  std::unique_ptr<MdrShieldsEngine> shields_engine_;
  std::unique_ptr<MdrSyncService> sync_service_;
  std::unique_ptr<MdrBackgroundPages> background_pages_;
  std::unique_ptr<MdrXrayTelemetryService> xray_telemetry_;
  PrefChangeRegistrar shields_pref_registrar_;

  raw_ptr<MdrShellDelegate> shell_delegate_ = nullptr;

  struct PageAgentFlags {
    bool vim_enabled = true;
    bool gestures_enabled = true;
    bool super_drag_enabled = true;
    bool video_gestures_enabled = true;
    bool mini_menu_enabled = true;
    bool dwell_index_enabled = true;
  };

  MdrRuntimeRuleSnapshot cached_rules_;
  PageAgentFlags page_agent_flags_;
  std::string cached_page_agent_js_;
  base::flat_map<std::string, std::string> cached_agent_modules_;
  base::flat_set<std::string> cors_bypass_hosts_;
  base::DictValue focus_timer_state_;
  int64_t pending_selection_seq_ = 0;
  std::optional<base::DictValue> pending_selection_translate_;
  base::TimeTicks pending_selection_time_;
  int64_t pending_record_region_seq_ = 0;
  std::optional<base::DictValue> pending_record_region_;
  base::TimeTicks pending_record_region_time_;
  base::DictValue recording_status_;

  base::RepeatingCallbackList<void(const std::string&, const base::Value&)>
      event_listeners_;

  base::WeakPtrFactory<MdrCoreService> weak_ptr_factory_{this};
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_MDR_CORE_SERVICE_H_
