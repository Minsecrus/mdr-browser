// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/mdr_prefs.h"

#include <string_view>

#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/strings/string_util.h"
#include "components/pref_registry/pref_registry_syncable.h"
#include "components/prefs/pref_service.h"

namespace mdr::prefs {

namespace {

constexpr char kLegacyDefaultToolbarLayoutJson[] =
    "[\"back\",\"forward\",\"reload\",\"spacer\",\"omnibox\",\"pills\","
    "\"extensions\",\"sidesheet\",\"menu\"]";

constexpr char kDefaultToolbarLayoutJson[] =
    "[\"back\",\"forward\",\"reload\",\"omnibox\",\"pills\",\"extensions\","
    "\"pinned\",\"avatar\",\"menu\"]";

base::DictValue DefaultThemeConfig() {
  base::DictValue theme;
  theme.Set("mode", "system");
  theme.Set("seedColor", "#1A73E8");
  theme.Set("adaptiveSiteColor", true);
  theme.Set("highContrast", false);
  theme.Set("reducedMotion", false);
  return theme;
}

std::string CanonicalizeFontFamily(std::string_view raw) {
  std::string_view trimmed = base::TrimWhitespaceASCII(raw, base::TRIM_ALL);
  while (trimmed.size() >= 2 &&
         ((trimmed.front() == '\'' && trimmed.back() == '\'') ||
          (trimmed.front() == '"' && trimmed.back() == '"'))) {
    trimmed.remove_prefix(1);
    trimmed.remove_suffix(1);
    trimmed = base::TrimWhitespaceASCII(trimmed, base::TRIM_ALL);
  }
  if (trimmed.empty()) {
    return std::string();
  }
  const std::string lower = base::ToLowerASCII(trimmed);
  if (lower == "inter") {
    return "Inter";
  }
  if (lower == "quicksand") {
    return "Quicksand";
  }
  if (lower == "outfit") {
    return "Outfit";
  }
  if (lower == "ibm-plex-sans" || lower == "ibm plex sans") {
    return "IBM Plex Sans";
  }
  if (lower == "maple-mono" || lower == "maple mono") {
    return "Maple Mono";
  }
  if (lower == "fira-code" || lower == "fira code") {
    return "Fira Code";
  }
  if (lower == "jetbrains-mono" || lower == "jetbrains mono") {
    return "JetBrains Mono";
  }
  if (lower == "source-han-sans" || lower == "source han sans sc" ||
      lower == "noto-sans-sc" || lower == "noto sans sc") {
    return "Source Han Sans SC";
  }
  if (lower == "harmonyos-sans" || lower == "harmonyos sans sc") {
    return "HarmonyOS Sans SC";
  }
  if (lower == "lxgw-wenkai" || lower == "lxgw wenkai" ||
      lower == "lxgw-wenkai-lite" || lower == "lxgw wenkai lite") {
    return "LXGW WenKai";
  }
  return std::string(trimmed);
}

void CanonicalizeFontDict(base::DictValue& fonts) {
  static constexpr const char* kFontKeys[] = {
      "uiEn",      "uiZh",   "numeric",     "readingEn", "readingZh",
      "mono",      "uiSans", "readingBody", "cjk",
  };
  for (const char* key : kFontKeys) {
    if (const std::string* val = fonts.FindString(key)) {
      std::string canonical = CanonicalizeFontFamily(*val);
      if (!canonical.empty() && canonical != *val) {
        fonts.Set(key, std::move(canonical));
      }
    }
  }
}

base::DictValue DefaultFontConfig() {
  base::DictValue fonts;
  fonts.Set("uiEn", "Inter");
  fonts.Set("uiZh", "Source Han Sans SC");
  fonts.Set("numeric", "Inter");
  fonts.Set("readingEn", "Inter");
  fonts.Set("readingZh", "LXGW WenKai");
  fonts.Set("mono", "Maple Mono");
  fonts.Set("uiSize", 13.5);
  fonts.Set("monoSize", 13);
  fonts.Set("readingSize", 18);
  fonts.Set("uiSans", "Inter");
  fonts.Set("readingBody", "Inter");
  fonts.Set("cjk", "Source Han Sans SC");
  fonts.Set("baseSizePx", 18);
  fonts.Set("monoSizePx", 13);
  fonts.Set("lineHeight", 1.7);
  fonts.Set("ligatures", true);
  return fonts;
}

base::DictValue DefaultAiRouting() {
  base::DictValue routing;
  routing.Set("translate", "ollama-local");
  routing.Set("reasoning", "ollama-local");
  routing.Set("summary", "ollama-local");
  routing.Set("cards", "ollama-local");
  routing.Set("fallback", base::ListValue());
  return routing;
}

base::DictValue DefaultPageAgentConfig() {
  base::DictValue pa;
  pa.Set("superDrag", true);
  pa.Set("mouseGestures", true);
  pa.Set("vimNav", true);
  pa.Set("videoGestures", true);
  pa.Set("miniMenu", true);
  pa.Set("dwellIndex", true);
  return pa;
}

base::DictValue DefaultShieldsConfig() {
  base::DictValue sh;
  sh.Set("enabled", true);
  sh.Set("cosmeticEnabled", true);
  sh.Set("pausedHosts", base::ListValue());
  sh.Set("customRules", "");
  return sh;
}

base::DictValue DefaultShellConfig() {
  base::DictValue sh;
  sh.Set("micaMode", "mica");
  sh.Set("roundedViewport", true);
  sh.Set("overlayScrollbar", true);
  sh.Set("verticalTabs", true);
  sh.Set("compactMode", false);
  sh.Set("declutterContextMenu", true);
  return sh;
}

base::DictValue DefaultMemorySaverConfig() {
  base::DictValue ms;
  ms.Set("enabled", true);
  ms.Set("idleTimeoutMinutes", 15);
  ms.Set("allowlistHosts", base::ListValue());
  ms.Set("excludePinnedTabs", true);
  ms.Set("excludeAudibleTabs", true);
  ms.Set("fadeSleepingTabs", true);
  return ms;
}

void DeepMergeDict(base::DictValue& target, const base::DictValue& patch) {
  for (const auto [key, value] : patch) {
    if (value.is_dict()) {
      if (base::DictValue* existing = target.FindDict(key)) {
        DeepMergeDict(*existing, value.GetDict());
        continue;
      }
    }
    target.Set(key, value.Clone());
  }
}

}  // namespace

void RegisterProfilePrefs(user_prefs::PrefRegistrySyncable* registry) {
  registry->RegisterStringPref(kMatrixSession, "");
  registry->RegisterStringPref(kMdrSettingsJson, "");
  registry->RegisterIntegerPref(kMdrShaderPresetId, 0);
  registry->RegisterDoublePref(kMdrShaderIntensity, 1.0);
  registry->RegisterBooleanPref(kMdrHudEnabled, false);
  registry->RegisterDoublePref(kMdrTimeDilation, 1.0);
  registry->RegisterBooleanPref(kMdrTrackingStripEnabled, true);
  registry->RegisterStringPref(kMdrProxyEndpoint, "http://127.0.0.1:9090");
  registry->RegisterStringPref(kMdrProxySecret, "");
  registry->RegisterStringPref(kMdrProxyCoreMode, "builtin");
  registry->RegisterIntegerPref(kMdrProxyMixedPort, 17890);
  registry->RegisterIntegerPref(kMdrProxyControllerPort, 19090);
  registry->RegisterBooleanPref(kMdrProxyBrowserProxy, true);
  registry->RegisterBooleanPref(kMdrProxySystemProxy, false);
  registry->RegisterBooleanPref(kMdrProxyTunEnabled, false);
  registry->RegisterBooleanPref(kMdrProxyAllowLan, false);
  registry->RegisterBooleanPref(kMdrProxyIpv6, false);
  registry->RegisterBooleanPref(kMdrProxyAutoStart, false);
  registry->RegisterBooleanPref(kMdrProxyKeepAlive, true);
  registry->RegisterStringPref(kMdrProxyMode, "");
  registry->RegisterDictionaryPref(kMdrProxySelectedNodes);
  registry->RegisterStringPref(kMdrAiRoutingJson, "");
  registry->RegisterStringPref(kMdrToolbarLayoutJson,
                               kDefaultToolbarLayoutJson);
  registry->RegisterBooleanPref(kMdrEasyFilesEnabled, true);

  // D4: Shields
  registry->RegisterBooleanPref(kMdrShieldsEnabled, true);
  registry->RegisterBooleanPref(kMdrShieldsCosmeticEnabled, true);
  registry->RegisterListPref(kMdrShieldsPausedHosts);
  registry->RegisterStringPref(kMdrShieldsCustomRules, "");

  // D5: Win11 Modern Shell
  registry->RegisterStringPref(kMdrShellMicaMode, "mica");
  registry->RegisterBooleanPref(kMdrShellRoundedViewport, true);
  registry->RegisterBooleanPref(kMdrShellOverlayScrollbar, true);
  registry->RegisterBooleanPref(kMdrShellVerticalTabs, true);
  registry->RegisterBooleanPref(kMdrShellCompactMode, false);
  registry->RegisterBooleanPref(kMdrShellDeclutterContextMenu, true);

  // D6: Sleeping Tabs / Memory Saver
  registry->RegisterBooleanPref(kMdrMemorySaverEnabled, true);
  registry->RegisterIntegerPref(kMdrMemorySaverIdleMinutes, 15);
  registry->RegisterListPref(kMdrMemorySaverAllowlist);
  registry->RegisterBooleanPref(kMdrMemorySaverExcludePinned, true);
  registry->RegisterBooleanPref(kMdrMemorySaverExcludeAudible, true);
  registry->RegisterBooleanPref(kMdrMemorySaverFadeSleeping, true);

  // D7: BYOS Sync
  registry->RegisterStringPref(kMdrSyncConfigJson, "");
}

base::DictValue DefaultSettingsSnapshot() {
  base::DictValue root;
  root.Set("theme", DefaultThemeConfig());
  root.Set("fonts", DefaultFontConfig());
  root.Set("pageAgent", DefaultPageAgentConfig());
  root.Set("shields", DefaultShieldsConfig());
  root.Set("shell", DefaultShellConfig());
  root.Set("memorySaver", DefaultMemorySaverConfig());
  root.Set("locale", "zh");
  root.Set("adaptiveTopbar", true);
  root.Set("stripTrackingParams", true);
  root.Set("hitokotoEnabled", true);
  root.Set("hitokotoMode", "newtab");
  root.Set("hitokotoSource", "builtin");
  root.Set("easyFilesEnabled", true);
  root.Set("customFonts", base::ListValue());
  return root;
}

base::DictValue GetSettingsSnapshot(const PrefService* pref_service) {
  base::DictValue merged = DefaultSettingsSnapshot();
  if (!pref_service) {
    return merged;
  }

  const std::string& raw = pref_service->GetString(kMdrSettingsJson);
  if (!raw.empty()) {
    if (auto parsed = base::JSONReader::ReadDict(
            raw, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
      DeepMergeDict(merged, *parsed);
    }
  }
  if (base::DictValue* fonts = merged.FindDict("fonts")) {
    CanonicalizeFontDict(*fonts);
  }
  merged.Set("stripTrackingParams",
             pref_service->GetBoolean(kMdrTrackingStripEnabled));
  merged.Set("easyFilesEnabled",
             pref_service->GetBoolean(kMdrEasyFilesEnabled));

  // Sync dedicated D4 Shields prefs into snapshot.
  if (base::DictValue* shields = merged.FindDict("shields")) {
    shields->Set("enabled", pref_service->GetBoolean(kMdrShieldsEnabled));
    shields->Set("cosmeticEnabled",
                 pref_service->GetBoolean(kMdrShieldsCosmeticEnabled));
    shields->Set("pausedHosts",
                 pref_service->GetList(kMdrShieldsPausedHosts).Clone());
    shields->Set("customRules",
                 pref_service->GetString(kMdrShieldsCustomRules));
  }

  // Sync dedicated D5 Shell prefs into snapshot.
  if (base::DictValue* shell = merged.FindDict("shell")) {
    shell->Set("micaMode", pref_service->GetString(kMdrShellMicaMode));
    shell->Set("roundedViewport",
               pref_service->GetBoolean(kMdrShellRoundedViewport));
    shell->Set("overlayScrollbar",
               pref_service->GetBoolean(kMdrShellOverlayScrollbar));
    shell->Set("verticalTabs",
               pref_service->GetBoolean(kMdrShellVerticalTabs));
    shell->Set("compactMode", pref_service->GetBoolean(kMdrShellCompactMode));
    shell->Set("declutterContextMenu",
               pref_service->GetBoolean(kMdrShellDeclutterContextMenu));
  }

  // Sync dedicated D6 Memory Saver prefs into snapshot.
  if (base::DictValue* ms = merged.FindDict("memorySaver")) {
    ms->Set("enabled", pref_service->GetBoolean(kMdrMemorySaverEnabled));
    ms->Set("idleTimeoutMinutes",
            pref_service->GetInteger(kMdrMemorySaverIdleMinutes));
    ms->Set("allowlistHosts",
            pref_service->GetList(kMdrMemorySaverAllowlist).Clone());
    ms->Set("excludePinnedTabs",
            pref_service->GetBoolean(kMdrMemorySaverExcludePinned));
    ms->Set("excludeAudibleTabs",
            pref_service->GetBoolean(kMdrMemorySaverExcludeAudible));
    ms->Set("fadeSleepingTabs",
            pref_service->GetBoolean(kMdrMemorySaverFadeSleeping));
  }

  // Normalize legacy nested pageAgent.prefs wrapper if present.
  if (base::DictValue* pa = merged.FindDict("pageAgent")) {
    if (base::DictValue* inner = pa->FindDict("prefs")) {
      base::DictValue unwrapped = inner->Clone();
      pa->Remove("prefs");
      DeepMergeDict(*pa, unwrapped);
    }
  }

  const std::string& layout_raw =
      pref_service->GetString(kMdrToolbarLayoutJson);
  const std::string_view effective_layout =
      (layout_raw.empty() || layout_raw == kLegacyDefaultToolbarLayoutJson)
          ? std::string_view(kDefaultToolbarLayoutJson)
          : std::string_view(layout_raw);
  if (auto parsed_layout = base::JSONReader::ReadList(
          effective_layout, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
    merged.Set("toolbarLayout", std::move(*parsed_layout));
  }
  return merged;
}

base::DictValue UpdateSettingsSnapshot(PrefService* pref_service,
                                       const base::DictValue& patch) {
  base::DictValue next = GetSettingsSnapshot(pref_service);
  DeepMergeDict(next, patch);
  if (base::DictValue* fonts = next.FindDict("fonts")) {
    CanonicalizeFontDict(*fonts);
  }

  if (pref_service) {
    if (auto strip = next.FindBool("stripTrackingParams")) {
      pref_service->SetBoolean(kMdrTrackingStripEnabled, *strip);
    }
    if (auto easy_files = next.FindBool("easyFilesEnabled")) {
      pref_service->SetBoolean(kMdrEasyFilesEnabled, *easy_files);
    }
    if (const base::DictValue* shields = next.FindDict("shields")) {
      if (auto v = shields->FindBool("enabled")) {
        pref_service->SetBoolean(kMdrShieldsEnabled, *v);
      }
      if (auto v = shields->FindBool("cosmeticEnabled")) {
        pref_service->SetBoolean(kMdrShieldsCosmeticEnabled, *v);
      }
      if (const base::ListValue* list = shields->FindList("pausedHosts")) {
        pref_service->SetList(kMdrShieldsPausedHosts, list->Clone());
      }
      if (const std::string* rules = shields->FindString("customRules")) {
        pref_service->SetString(kMdrShieldsCustomRules, *rules);
      }
    }
    if (const base::DictValue* shell = next.FindDict("shell")) {
      if (const std::string* mode = shell->FindString("micaMode")) {
        pref_service->SetString(kMdrShellMicaMode, *mode);
      }
      if (auto v = shell->FindBool("roundedViewport")) {
        pref_service->SetBoolean(kMdrShellRoundedViewport, *v);
      }
      if (auto v = shell->FindBool("overlayScrollbar")) {
        pref_service->SetBoolean(kMdrShellOverlayScrollbar, *v);
      }
      if (auto v = shell->FindBool("verticalTabs")) {
        pref_service->SetBoolean(kMdrShellVerticalTabs, *v);
      }
      if (auto v = shell->FindBool("compactMode")) {
        pref_service->SetBoolean(kMdrShellCompactMode, *v);
      }
      if (auto v = shell->FindBool("declutterContextMenu")) {
        pref_service->SetBoolean(kMdrShellDeclutterContextMenu, *v);
      }
    }
    if (const base::DictValue* ms = next.FindDict("memorySaver")) {
      if (auto v = ms->FindBool("enabled")) {
        pref_service->SetBoolean(kMdrMemorySaverEnabled, *v);
      }
      if (auto v = ms->FindInt("idleTimeoutMinutes")) {
        pref_service->SetInteger(kMdrMemorySaverIdleMinutes, *v);
      } else if (auto vd = ms->FindDouble("idleTimeoutMinutes")) {
        pref_service->SetInteger(kMdrMemorySaverIdleMinutes,
                                 static_cast<int>(*vd));
      }
      if (const base::ListValue* list = ms->FindList("allowlistHosts")) {
        pref_service->SetList(kMdrMemorySaverAllowlist, list->Clone());
      }
      if (auto v = ms->FindBool("excludePinnedTabs")) {
        pref_service->SetBoolean(kMdrMemorySaverExcludePinned, *v);
      }
      if (auto v = ms->FindBool("excludeAudibleTabs")) {
        pref_service->SetBoolean(kMdrMemorySaverExcludeAudible, *v);
      }
      if (auto v = ms->FindBool("fadeSleepingTabs")) {
        pref_service->SetBoolean(kMdrMemorySaverFadeSleeping, *v);
      }
    }
    if (const base::ListValue* layout = next.FindList("toolbarLayout")) {
      if (auto layout_json = base::WriteJson(*layout)) {
        pref_service->SetString(kMdrToolbarLayoutJson, *layout_json);
      }
    }
    if (auto serialized = base::WriteJson(next)) {
      pref_service->SetString(kMdrSettingsJson, *serialized);
    }
  }
  return next;
}

base::DictValue GetAiRoutingConfig(const PrefService* pref_service) {
  base::DictValue routing = DefaultAiRouting();
  if (!pref_service) {
    return routing;
  }
  const std::string& raw = pref_service->GetString(kMdrAiRoutingJson);
  if (!raw.empty()) {
    if (auto parsed = base::JSONReader::ReadDict(
            raw, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
      DeepMergeDict(routing, *parsed);
    }
  }
  return routing;
}

base::DictValue SetAiRoutingConfig(PrefService* pref_service,
                                   const base::DictValue& routing) {
  base::DictValue merged = DefaultAiRouting();
  DeepMergeDict(merged, routing);
  if (pref_service) {
    if (auto serialized = base::WriteJson(merged)) {
      pref_service->SetString(kMdrAiRoutingJson, *serialized);
    }
  }
  return merged;
}

}  // namespace mdr::prefs
