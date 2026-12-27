// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_SERVICES_MDR_MIHOMO_SERVICE_H_
#define CHROME_BROWSER_MDR_SERVICES_MDR_MIHOMO_SERVICE_H_

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "base/callback_list.h"
#include "base/files/file_path.h"
#include "base/functional/callback.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "base/process/process.h"
#include "base/time/time.h"
#include "base/timer/timer.h"
#include "base/values.h"
#include "build/build_config.h"

#if BUILDFLAG(IS_WIN)
#include "base/win/scoped_handle.h"
#endif

class Profile;

namespace mdr {

class MdrCoreService;
struct MdrHttpResponse;

struct MdrMihomoQuickNode {
  std::string name;
  std::string type;
  int delay_ms = -1;
};

struct MdrMihomoPrimarySelection {
  std::string group;          // Primary Selector group (e.g. "🚀 节点选择" / "GLOBAL")
  std::string selected_node;  // Direct `now` entry inside `group`
  std::string resolved_node;  // Leaf outbound node following nested `now` chains
};

struct MdrMihomoRuntimeSnapshot {
  MdrMihomoRuntimeSnapshot();
  MdrMihomoRuntimeSnapshot(const MdrMihomoRuntimeSnapshot&);
  MdrMihomoRuntimeSnapshot& operator=(const MdrMihomoRuntimeSnapshot&);
  MdrMihomoRuntimeSnapshot(MdrMihomoRuntimeSnapshot&&);
  MdrMihomoRuntimeSnapshot& operator=(MdrMihomoRuntimeSnapshot&&);
  ~MdrMihomoRuntimeSnapshot();

  std::string core_mode = "builtin";  // "builtin" | "external"
  bool binary_found = false;
  bool wintun_found = false;
  std::string binary_path;
  std::string home_dir;

  bool running = false;
  bool starting = false;
  bool connected = false;
  bool elevated = false;
  int64_t pid = 0;

  std::string version;
  std::string mode = "rule";  // "rule" | "global" | "direct"
  int mixed_port = 17890;
  int controller_port = 19090;
  std::string endpoint = "http://127.0.0.1:19090";

  bool browser_proxy = true;
  bool system_proxy = false;
  bool tun_enabled = false;
  bool allow_lan = false;
  bool ipv6 = false;
  bool auto_start = false;
  bool keep_alive = true;

  std::string active_group = "Proxy";
  std::string active_group_now = "DIRECT";
  std::string active_node = "DIRECT";
  int active_node_delay_ms = -1;
  std::vector<MdrMihomoQuickNode> quick_nodes;

  int64_t upload_bps = 0;
  int64_t download_bps = 0;
  int64_t upload_total = 0;
  int64_t download_total = 0;
  int connection_count = 0;

  std::string last_error;
};

// Manages MDR Browser's built-in Mihomo (Clash.Meta) proxy core, runtime YAML
// generation/merging, conflict-free port allocation, Browser Proxy & Windows
// System Proxy switching, UAC-elevated TUN mode, and centralized live
// telemetry polling shared by mdr://proxy, the topbar pill, and the Windows
// system tray controller.
class MdrMihomoService {
 public:
  using StatusCallback = base::OnceCallback<void(base::DictValue)>;
  using LogsCallback = base::OnceCallback<void(std::string)>;
  using StateChangedCallback =
      base::RepeatingCallback<void(const MdrMihomoRuntimeSnapshot&)>;

  MdrMihomoService(Profile* profile, MdrCoreService* core);
  MdrMihomoService(const MdrMihomoService&) = delete;
  MdrMihomoService& operator=(const MdrMihomoService&) = delete;
  ~MdrMihomoService();

  // Initializes binary discovery and auto-starts the core if configured.
  void Initialize();

  // Cleanly tears down the built-in process and restores Browser/System proxy.
  void Shutdown();

  // Subscribes to runtime snapshot transitions (used by MdrTrayController).
  base::CallbackListSubscription AddStateListener(StateChangedCallback cb);

  const MdrMihomoRuntimeSnapshot& snapshot() const { return snapshot_; }

  // Returns the currently active REST controller URL and Bearer secret
  // (built-in runtime values in "builtin" mode, or saved user prefs in
  // "external" mode).
  std::string GetEffectiveEndpoint() const;
  std::string GetEffectiveSecret() const;
  bool IsBuiltinMode() const;

  // Serializes current snapshot for RPC responses and `proxy:state` events.
  base::DictValue BuildStatusDict() const;

  // Lifecycle controls.
  void Start(std::optional<std::string> yaml_override,
             std::optional<bool> tun_override,
             StatusCallback callback);
  void Stop(StatusCallback callback);
  void Restart(StatusCallback callback);

  // Persists user YAML to <ProfileDir>/MDR/mihomo/profile_active.yaml, merges
  // runtime controller/port/TUN overrides, and either hot-reloads via
  // `PUT /configs?force=true` or starts the built-in core if requested.
  void ApplyProfileYaml(const std::string& yaml_text,
                        bool start_if_stopped,
                        StatusCallback callback);

  // Updates preferences (`coreMode`, `mixedPort`, `controllerPort`,
  // `browserProxy`, `systemProxy`, `tunEnabled`, `allowLan`, `autoStart`,
  // `keepAlive`, `endpoint`, `secret`) and applies live changes.
  void UpdateSettings(const base::DictValue& patch, StatusCallback callback);

  // Quick control actions (usable from WebUI and System Tray).
  void SwitchMode(const std::string& mode, StatusCallback callback);
  void SelectNode(const std::string& group,
                  const std::string& node,
                  StatusCallback callback);
  void SetBrowserProxyEnabled(bool enabled);
  void SetSystemProxyEnabled(bool enabled);
  void SetTunEnabled(bool enabled, StatusCallback callback);

  // Copies terminal proxy environment commands to clipboard and returns them.
  std::string CopyTerminalProxyCommand(const std::string& shell) const;

  // Reads the tail of <ProfileDir>/MDR/mihomo/mihomo.log asynchronously.
  void ReadRecentLogs(LogsCallback callback);

  // Triggers an immediate telemetry poll.
  void PollNow();

  // Records a mode switch or node selection performed directly via the
  // controller REST proxy (`proxy.request` / `proxy.selectNode`) so builtin
  // persistence and topbar/tray state stay immediately in sync.
  void RecordExternalModeChange(const std::string& mode);
  void RecordExternalNodeSelection(const std::string& group,
                                   const std::string& node);

  // Resolves the primary proxy Selector group (matching emoji-prefixed names
  // like "🚀 节点选择", "Proxy", or structural main groups) and recursively
  // follows nested `now` chains down to the active outbound node.
  static MdrMihomoPrimarySelection ResolvePrimarySelection(
      const base::DictValue& proxies,
      const std::string& mode);

 private:
  struct LaunchResult {
    LaunchResult();
    LaunchResult(LaunchResult&&);
    LaunchResult& operator=(LaunchResult&&);
    ~LaunchResult();

    bool ok = false;
    bool elevated = false;
    int mixed_port = 0;
    int controller_port = 0;
    int64_t pid = 0;
    base::Process process;
#if BUILDFLAG(IS_WIN)
    base::win::ScopedHandle job_handle;
    base::win::ScopedHandle elevated_process_handle;
#endif
    std::string error;
  };

  struct SystemProxyBackup {
    bool captured = false;
    uint32_t proxy_enable = 0;
    std::wstring proxy_server;
    std::wstring proxy_override;
  };

  void LoadPrefsIntoSnapshot();
  void DiscoverBundledAssets();
  void OnLaunchComplete(uint64_t launch_gen,
                        StatusCallback callback,
                        LaunchResult result);
  void StartReadinessProbe(uint64_t launch_gen, int attempt);
  void OnReadinessResponse(uint64_t launch_gen,
                           int attempt,
                           MdrHttpResponse resp);
  void CheckProcessAlive();
  void TerminateManagedProcess(bool allow_uac_kill);

  void ApplyBrowserProxyPref(bool enable);
  void ApplyWindowsSystemProxy(bool enable);
  void RestoreWindowsSystemProxy();

  void UpdatePollingTimer();
  void PollControllerOnce();
  void OnConfigsPolled(MdrHttpResponse resp);
  void OnProxiesPolled(MdrHttpResponse resp);
  void OnConnectionsPolled(MdrHttpResponse resp);
  void OnVersionPolled(MdrHttpResponse resp);

  void SavePreferredModePref(const std::string& mode);
  void SaveSelectedNodePref(const std::string& group, const std::string& node);
  void RestoreSavedSelectionsIfNeeded(const base::DictValue& proxies);
  void CloseActiveConnections();

  void NotifyStateChanged();
  void OnAppTerminating();

  raw_ptr<Profile> profile_;
  raw_ptr<MdrCoreService> core_;

  base::FilePath bundled_dir_;
  base::FilePath mihomo_exe_;
  base::FilePath wintun_dll_;
  base::FilePath home_dir_;
  base::FilePath active_profile_path_;
  base::FilePath runtime_config_path_;
  base::FilePath log_file_path_;

  std::string runtime_secret_;
  std::string preferred_mode_;
  uint64_t launch_generation_ = 0;
  bool shutting_down_ = false;
  bool pending_selection_restore_ = false;
  bool browser_proxy_applied_ = false;
  bool system_proxy_applied_ = false;
  SystemProxyBackup sys_proxy_backup_;

  base::Process child_process_;
#if BUILDFLAG(IS_WIN)
  base::win::ScopedHandle job_handle_;
  base::win::ScopedHandle elevated_process_handle_;
#endif

  MdrMihomoRuntimeSnapshot snapshot_;
  base::TimeTicks last_traffic_ts_;
  int64_t last_upload_total_ = -1;
  int64_t last_download_total_ = -1;

  base::RepeatingTimer poll_timer_;
  base::RepeatingCallbackList<void(const MdrMihomoRuntimeSnapshot&)>
      state_listeners_;
  base::CallbackListSubscription app_terminating_sub_;

  base::WeakPtrFactory<MdrMihomoService> weak_ptr_factory_{this};
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_SERVICES_MDR_MIHOMO_SERVICE_H_
