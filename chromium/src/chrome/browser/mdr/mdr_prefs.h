// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_MDR_PREFS_H_
#define CHROME_BROWSER_MDR_MDR_PREFS_H_

#include <string>

#include "base/values.h"

class PrefService;

namespace user_prefs {
class PrefRegistrySyncable;
}

namespace mdr::prefs {

inline constexpr char kMatrixSession[] = "mdr.matrix.session";

// Profile preference keys owned by MDR Browser.
inline constexpr char kMdrSettingsJson[] = "mdr.settings.json";
inline constexpr char kMdrShaderPresetId[] = "mdr.shader.preset_id";
inline constexpr char kMdrShaderIntensity[] = "mdr.shader.intensity";
inline constexpr char kMdrHudEnabled[] = "mdr.hud.enabled";
inline constexpr char kMdrTimeDilation[] = "mdr.time_dilation";
inline constexpr char kMdrTrackingStripEnabled[] = "mdr.tracking_strip.enabled";
inline constexpr char kMdrProxyEndpoint[] = "mdr.proxy.endpoint";
inline constexpr char kMdrProxySecret[] = "mdr.proxy.secret";
inline constexpr char kMdrProxyCoreMode[] = "mdr.proxy.core_mode";
inline constexpr char kMdrProxyMixedPort[] = "mdr.proxy.mixed_port";
inline constexpr char kMdrProxyControllerPort[] = "mdr.proxy.controller_port";
inline constexpr char kMdrProxyBrowserProxy[] = "mdr.proxy.browser_proxy";
inline constexpr char kMdrProxySystemProxy[] = "mdr.proxy.system_proxy";
inline constexpr char kMdrProxyTunEnabled[] = "mdr.proxy.tun_enabled";
inline constexpr char kMdrProxyAllowLan[] = "mdr.proxy.allow_lan";
inline constexpr char kMdrProxyIpv6[] = "mdr.proxy.ipv6";
inline constexpr char kMdrProxyAutoStart[] = "mdr.proxy.auto_start";
inline constexpr char kMdrProxyKeepAlive[] = "mdr.proxy.keep_alive";
inline constexpr char kMdrProxyMode[] = "mdr.proxy.mode";
inline constexpr char kMdrProxySelectedNodes[] = "mdr.proxy.selected_nodes";
inline constexpr char kMdrAiRoutingJson[] = "mdr.ai.routing_json";
inline constexpr char kMdrToolbarLayoutJson[] = "mdr.toolbar.layout";
inline constexpr char kMdrEasyFilesEnabled[] = "mdr.easy_files.enabled";

// ADR-0002 D4: Built-in Network-Layer Shields (Adblock & Tracker Blocker).
inline constexpr char kMdrShieldsEnabled[] = "mdr.shields.enabled";
inline constexpr char kMdrShieldsCosmeticEnabled[] =
    "mdr.shields.cosmetic_enabled";
inline constexpr char kMdrShieldsPausedHosts[] = "mdr.shields.paused_hosts";
inline constexpr char kMdrShieldsCustomRules[] = "mdr.shields.custom_rules";

// ADR-0002 D5: Windows 11 Modern Shell & De-clutter preferences.
inline constexpr char kMdrShellMicaMode[] = "mdr.shell.mica_mode";
inline constexpr char kMdrShellRoundedViewport[] =
    "mdr.shell.rounded_viewport";
inline constexpr char kMdrShellOverlayScrollbar[] =
    "mdr.shell.overlay_scrollbar";
inline constexpr char kMdrShellVerticalTabs[] = "mdr.shell.vertical_tabs";
inline constexpr char kMdrShellCompactMode[] = "mdr.shell.compact_mode";
inline constexpr char kMdrShellDeclutterContextMenu[] =
    "mdr.shell.declutter_context_menu";

// ADR-0002 D6: Sleeping Tabs / Memory Saver preferences.
inline constexpr char kMdrMemorySaverEnabled[] = "mdr.memory_saver.enabled";
inline constexpr char kMdrMemorySaverIdleMinutes[] =
    "mdr.memory_saver.idle_minutes";
inline constexpr char kMdrMemorySaverAllowlist[] =
    "mdr.memory_saver.allowlist";
inline constexpr char kMdrMemorySaverExcludePinned[] =
    "mdr.memory_saver.exclude_pinned";
inline constexpr char kMdrMemorySaverExcludeAudible[] =
    "mdr.memory_saver.exclude_audible";
inline constexpr char kMdrMemorySaverFadeSleeping[] =
    "mdr.memory_saver.fade_sleeping";

// ADR-0002 D7: Decentralized BYOS Sync non-secret configuration JSON.
inline constexpr char kMdrSyncConfigJson[] = "mdr.sync.config_json";

// Registers MDR profile preferences.
void RegisterProfilePrefs(user_prefs::PrefRegistrySyncable* registry);

// Returns the default MdrSettingsSnapshot dictionary matching mdr-bridge.ts.
base::DictValue DefaultSettingsSnapshot();

// Reads the current MdrSettingsSnapshot merged over defaults.
base::DictValue GetSettingsSnapshot(const PrefService* pref_service);

// Applies a partial patch (deep-merging `theme` and `fonts`), persists to
// PrefService (also updating dedicated scalar prefs such as tracking strip),
// and returns the merged snapshot.
base::DictValue UpdateSettingsSnapshot(PrefService* pref_service,
                                       const base::DictValue& patch);

// Reads/writes AI routing configuration.
base::DictValue GetAiRoutingConfig(const PrefService* pref_service);
base::DictValue SetAiRoutingConfig(PrefService* pref_service,
                                   const base::DictValue& routing);

}  // namespace mdr::prefs

#endif  // CHROME_BROWSER_MDR_MDR_PREFS_H_
