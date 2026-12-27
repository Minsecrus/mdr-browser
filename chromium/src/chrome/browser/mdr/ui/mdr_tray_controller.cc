// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/ui/mdr_tray_controller.h"

#include <algorithm>
#include <cstdio>
#include <memory>
#include <sstream>
#include <string>
#include <utility>

#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/utf_string_conversions.h"
#include "build/build_config.h"
#include "cc/paint/paint_flags.h"
#include "chrome/browser/browser_process.h"
#include "chrome/browser/lifetime/application_lifetime.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/profiles/keep_alive/profile_keep_alive_types.h"
#include "chrome/browser/profiles/keep_alive/scoped_profile_keep_alive.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/profiles/profile_manager.h"
#include "chrome/browser/status_icons/status_icon.h"
#include "chrome/browser/status_icons/status_icon_menu_model.h"
#include "chrome/browser/status_icons/status_tray.h"
#include "chrome/browser/ui/browser_commands.h"
#include "chrome/browser/ui/browser_tabstrip.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/browser_window/public/profile_browser_collection.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "components/keep_alive_registry/keep_alive_types.h"
#include "components/keep_alive_registry/scoped_keep_alive.h"
#include "content/public/browser/web_contents.h"
#include "third_party/skia/include/core/SkColor.h"
#include "ui/base/base_window.h"
#include "ui/gfx/canvas.h"
#include "ui/gfx/geometry/point_f.h"
#include "ui/gfx/geometry/rect_f.h"
#include "ui/gfx/geometry/size.h"
#include "ui/gfx/image/image_family.h"
#include "ui/gfx/image/image_skia.h"
#include "ui/menus/simple_menu_model.h"
#include "url/gurl.h"

#if BUILDFLAG(IS_WIN)
#include "chrome/browser/win/app_icon.h"
#endif

namespace mdr {

namespace {

constexpr int kModeRadioGroupId = 1;
constexpr int kNodeRadioGroupId = 2;

enum TrayCommandId : int {
  kCmdStatusSummary = 1001,
  kCmdModeRule = 1010,
  kCmdModeGlobal = 1011,
  kCmdModeDirect = 1012,
  kCmdNodesSubmenu = 1020,
  kCmdToggleBrowserProxy = 1030,
  kCmdToggleSystemProxy = 1031,
  kCmdToggleTun = 1032,
  kCmdToggleKeepAlive = 1033,
  kCmdCopyEnvSubmenu = 1040,
  kCmdCopyEnvPs = 1041,
  kCmdCopyEnvCmd = 1042,
  kCmdCopyEnvBash = 1043,
  kCmdOpenProxyPanel = 1050,
  kCmdNewWindow = 1051,
  kCmdRestartCore = 1060,
  kCmdStopCore = 1061,
  kCmdQuitBrowser = 1070,
  kCmdPickNodeBase = 2000,
};

std::string FormatSpeedCompact(int64_t bps) {
  if (bps <= 0) {
    return "0 B/s";
  }
  char buf[32];
  if (bps < 1024) {
    std::snprintf(buf, sizeof(buf), "%lld B/s", static_cast<long long>(bps));
    return buf;
  }
  if (bps < 1024 * 1024) {
    std::snprintf(buf, sizeof(buf), "%.1f KB/s",
                  static_cast<double>(bps) / 1024.0);
    return buf;
  }
  std::snprintf(buf, sizeof(buf), "%.2f MB/s",
                static_cast<double>(bps) / (1024.0 * 1024.0));
  return buf;
}

std::string ModeDisplayZh(const std::string& mode) {
  if (mode == "global") {
    return "\xE5\x85\xA8\xE5\xB1\x80";  // 全局
  }
  if (mode == "direct") {
    return "\xE7\x9B\xB4\xE8\xBF\x9E";  // 直连
  }
  return "\xE8\xA7\x84\xE5\x88\x99";  // 规则
}

std::u16string TruncateU16(const std::u16string& s, size_t max_len) {
  if (s.size() <= max_len) {
    return s;
  }
  if (max_len <= 1) {
    return s.substr(0, max_len);
  }
  size_t cut = max_len - 1;
  // Never split a UTF-16 surrogate pair (e.g. emoji/flag in Mihomo node names).
  if (cut > 0 && s[cut - 1] >= 0xD800 && s[cut - 1] <= 0xDBFF) {
    --cut;
  }
  // Avoid leaving a dangling variation selector or single regional indicator.
  if (cut >= 2 && s[cut - 2] == 0xD83C && s[cut - 1] >= 0xDDE6 &&
      s[cut - 1] <= 0xDDFF && cut + 1 < s.size() && s[cut] == 0xD83C &&
      s[cut + 1] >= 0xDDE6 && s[cut + 1] <= 0xDDFF) {
    cut -= 2;
  }
  return s.substr(0, cut) + u"\u2026";
}

}  // namespace

MdrTrayController::MdrTrayController(Profile* profile, MdrCoreService* core)
    : profile_(profile), core_(core) {
  if (core_ && core_->mihomo_service()) {
    mihomo_state_sub_ = core_->mihomo_service()->AddStateListener(
        base::BindRepeating(&MdrTrayController::OnMihomoStateChanged,
                            weak_factory_.GetWeakPtr()));
  }
}

MdrTrayController::~MdrTrayController() {
  Shutdown();
}

void MdrTrayController::SyncNow() {
  if (!core_ || !core_->mihomo_service()) {
    return;
  }
  OnMihomoStateChanged(core_->mihomo_service()->snapshot());
}

void MdrTrayController::Shutdown() {
  mihomo_state_sub_ = {};
  RemoveTrayIcon();
  UpdateKeepAlive(false);
}

void MdrTrayController::OnMihomoStateChanged(
    const MdrMihomoRuntimeSnapshot& snapshot) {
  if (exiting_) {
    RemoveTrayIcon();
    UpdateKeepAlive(false);
    return;
  }

  const bool is_builtin = snapshot.core_mode != "external";
  const bool should_show_tray =
      (is_builtin && (snapshot.running || snapshot.starting)) ||
      (!is_builtin && snapshot.connected);

  if (!should_show_tray) {
    RemoveTrayIcon();
    UpdateKeepAlive(false);
    return;
  }

  // Keep Chromium alive when closing all browser windows while built-in
  // Mihomo is active and keepAlive is enabled.
  const bool should_keep_alive =
      is_builtin && snapshot.running && snapshot.keep_alive;
  UpdateKeepAlive(should_keep_alive);

  EnsureTrayIconCreated(snapshot);
  if (!status_icon_) {
    return;
  }

  UpdateTrayIconImageIfNeeded(snapshot);
  UpdateTooltip(snapshot);
  RebuildContextMenuIfNeeded(snapshot);
}

void MdrTrayController::EnsureTrayIconCreated(
    const MdrMihomoRuntimeSnapshot& snapshot) {
  if (status_icon_) {
    return;
  }
#if !BUILDFLAG(IS_MAC) && !BUILDFLAG(IS_CHROMEOS)
  if (!status_tray_ && g_browser_process) {
    status_tray_ = g_browser_process->status_tray();
  }
#endif
  if (!status_tray_) {
    return;
  }

  last_icon_key_.clear();
  last_menu_signature_.clear();
  last_tooltip_.clear();

  status_icon_ = status_tray_->CreateStatusIcon(
      StatusTray::OTHER_ICON, BuildBadgedTrayIcon(snapshot), u"MDR Mihomo");
  if (!status_icon_) {
    return;
  }
  status_icon_->AddObserver(this);
}

void MdrTrayController::RemoveTrayIcon() {
  if (status_icon_) {
    status_icon_->RemoveObserver(this);
    if (status_tray_) {
      status_tray_->RemoveStatusIcon(status_icon_);
    }
    status_icon_ = nullptr;
  }
  active_submenus_.clear();
  quick_node_names_.clear();
  last_icon_key_.clear();
  last_menu_signature_.clear();
  last_tooltip_.clear();
}

void MdrTrayController::UpdateKeepAlive(bool should_keep_alive) {
  if (should_keep_alive) {
    if (!keep_alive_) {
      keep_alive_ = std::make_unique<ScopedKeepAlive>(
          KeepAliveOrigin::BACKGROUND_MODE_MANAGER,
          KeepAliveRestartOption::ENABLED);
    }
    if (!profile_keep_alive_ && profile_ && g_browser_process &&
        g_browser_process->profile_manager() &&
        g_browser_process->profile_manager()->IsValidProfile(profile_)) {
      profile_keep_alive_ = std::make_unique<ScopedProfileKeepAlive>(
          profile_, ProfileKeepAliveOrigin::kBackgroundMode);
    }
  } else {
    profile_keep_alive_.reset();
    keep_alive_.reset();
  }
}

gfx::ImageSkia MdrTrayController::BuildBadgedTrayIcon(
    const MdrMihomoRuntimeSnapshot& snapshot) {
#if BUILDFLAG(IS_WIN)
  gfx::Size size = GetSmallAppIconSize();
  if (size.IsEmpty()) {
    size = gfx::Size(32, 32);
  }
  gfx::ImageSkia base_icon;
  if (std::unique_ptr<gfx::ImageFamily> family = GetAppIconImageFamily()) {
    base_icon = family->CreateExact(size).AsImageSkia();
  }
#else
  gfx::Size size(32, 32);
  gfx::ImageSkia base_icon;
#endif

  gfx::Canvas canvas(size, /*image_scale=*/1.0f, /*is_opaque=*/false);
  const float w = static_cast<float>(size.width());
  const float h = static_cast<float>(size.height());

  if (!base_icon.isNull()) {
    canvas.DrawImageInt(base_icon, 0, 0, base_icon.width(), base_icon.height(),
                        0, 0, size.width(), size.height(), /*filter=*/true);
  } else {
    cc::PaintFlags bg;
    bg.setAntiAlias(true);
    bg.setColor(SkColorSetRGB(0x1A, 0x73, 0xE8));
    canvas.DrawRoundRect(gfx::RectF(1.0f, 1.0f, w - 2.0f, h - 2.0f), w * 0.25f,
                         bg);
  }

  // Determine status badge color:
  //   TUN active      -> Vivid Teal (#00BFA5)
  //   Starting        -> Sky Blue (#0EA5E9)
  //   Global mode     -> Amber (#F59E0B)
  //   Direct mode     -> Cool Slate (#64748B)
  //   Rule connected  -> Emerald (#16A34A)
  SkColor dot_color = SkColorSetRGB(0x16, 0xA3, 0x4A);
  if (snapshot.starting && !snapshot.connected) {
    dot_color = SkColorSetRGB(0x0E, 0xA5, 0xE9);
  } else if (snapshot.tun_enabled) {
    dot_color = SkColorSetRGB(0x00, 0xBF, 0xA5);
  } else if (snapshot.mode == "global") {
    dot_color = SkColorSetRGB(0xF5, 0x9E, 0x0B);
  } else if (snapshot.mode == "direct") {
    dot_color = SkColorSetRGB(0x64, 0x74, 0x8B);
  }

  const float radius = std::max(3.6f, w * 0.23f);
  const gfx::PointF center(w - radius - 1.2f, h - radius - 1.2f);

  // Crisp contrast halo so badge stays legible on both dark & light taskbars.
  cc::PaintFlags halo;
  halo.setAntiAlias(true);
  halo.setStyle(cc::PaintFlags::kFill_Style);
  halo.setColor(SkColorSetARGB(0xEE, 0xFF, 0xFF, 0xFF));
  canvas.DrawCircle(center, radius + 1.4f, halo);

  cc::PaintFlags dot;
  dot.setAntiAlias(true);
  dot.setStyle(cc::PaintFlags::kFill_Style);
  dot.setColor(dot_color);
  canvas.DrawCircle(center, radius, dot);

  // Accent outer ring when Windows System Proxy or TUN is taking over host traffic.
  if (snapshot.system_proxy || snapshot.tun_enabled) {
    cc::PaintFlags ring;
    ring.setAntiAlias(true);
    ring.setStyle(cc::PaintFlags::kStroke_Style);
    ring.setStrokeWidth(std::max(1.2f, w * 0.06f));
    ring.setColor(snapshot.tun_enabled ? SkColorSetRGB(0x0D, 0x94, 0x88)
                                       : SkColorSetRGB(0x25, 0x63, 0xEB));
    canvas.DrawCircle(center, radius + 1.1f, ring);
  }

  return gfx::ImageSkia::CreateFrom1xBitmap(canvas.GetBitmap());
}

void MdrTrayController::UpdateTrayIconImageIfNeeded(
    const MdrMihomoRuntimeSnapshot& snapshot) {
  std::string key = (snapshot.starting ? "1" : "0") + std::string("|") +
                    (snapshot.connected ? "1" : "0") + "|" + snapshot.mode +
                    "|" + (snapshot.system_proxy ? "1" : "0") + "|" +
                    (snapshot.tun_enabled ? "1" : "0");
  if (key == last_icon_key_) {
    return;
  }
  last_icon_key_ = std::move(key);
  status_icon_->SetImage(BuildBadgedTrayIcon(snapshot));
}

void MdrTrayController::UpdateTooltip(
    const MdrMihomoRuntimeSnapshot& snapshot) {
  std::string scope;
  if (snapshot.tun_enabled && snapshot.system_proxy) {
    scope = "TUN+\xE7\xB3\xBB\xE7\xBB\x9F";  // TUN+系统
  } else if (snapshot.tun_enabled) {
    scope = "TUN";
  } else if (snapshot.system_proxy) {
    scope = "\xE7\xB3\xBB\xE7\xBB\x9F\xE4\xBB\xA3\xE7\x90\x86";  // 系统代理
  } else if (snapshot.browser_proxy) {
    scope = "\xE6\xB5\x8F\xE8\xA7\x88\xE5\x99\xA8";  // 浏览器
  } else {
    scope = "\xE4\xBB\x85\xE5\x86\x85\xE6\xA0\xB8";  // 仅内核
  }

  std::string line1 = "MDR Proxy \xC2\xB7 ";
  if (snapshot.starting && !snapshot.connected) {
    line1 += "\xE5\x90\xAF\xE5\x8A\xA8\xE4\xB8\xAD\xE2\x80\xA6";  // 启动中…
  } else {
    line1 += ModeDisplayZh(snapshot.mode) + " [" + scope + "]";
  }

  std::u16string node_u16 =
      TruncateU16(base::UTF8ToUTF16(snapshot.active_node), 26);
  std::u16string line2 = u"\u8282\u70B9: " + node_u16;
  if (snapshot.active_node_delay_ms > 0) {
    line2 += u" (" + base::NumberToString16(snapshot.active_node_delay_ms) +
             u"ms)";
  }

  std::string line3 =
      "\xE2\x86\x93 " + FormatSpeedCompact(snapshot.download_bps) +
      "  \xE2\x86\x91 " + FormatSpeedCompact(snapshot.upload_bps) +
      " \xC2\xB7 :" + base::NumberToString(snapshot.mixed_port);

  // Windows NOTIFYICONDATAW.szTip limit is 127 wide chars.
  std::u16string tip = base::UTF8ToUTF16(line1) + u"\n" + line2 + u"\n" +
                       base::UTF8ToUTF16(line3);
  if (tip.size() > 125) {
    tip = TruncateU16(tip, 125);
  }
  if (tip != last_tooltip_) {
    last_tooltip_ = tip;
    status_icon_->SetToolTip(tip);
  }
}

void MdrTrayController::RebuildContextMenuIfNeeded(
    const MdrMihomoRuntimeSnapshot& snapshot) {
  // Compute structural signature excluding live traffic speed so updating
  // upload/download rates never closes an open context menu!
  std::ostringstream sig;
  sig << snapshot.core_mode << "|" << snapshot.running << "|"
      << snapshot.starting << "|" << snapshot.connected << "|"
      << snapshot.mode << "|" << snapshot.mixed_port << "|"
      << snapshot.browser_proxy << "|" << snapshot.system_proxy << "|"
      << snapshot.tun_enabled << "|" << snapshot.keep_alive << "|"
      << snapshot.active_group << "|" << snapshot.active_group_now << "|"
      << snapshot.active_node << "|"
      << snapshot.active_node_delay_ms << "|" << snapshot.version << "|";
  for (const auto& n : snapshot.quick_nodes) {
    sig << n.name << ":" << n.delay_ms << ";";
  }

  const std::string next_sig = sig.str();
  if (next_sig == last_menu_signature_) {
    return;
  }
  last_menu_signature_ = next_sig;

  std::vector<std::unique_ptr<StatusIconMenuModel>> new_submenus;
  auto menu = std::make_unique<StatusIconMenuModel>(this);

  // 1. Header title & current node status
  std::string header = "MDR Mihomo";
  if (!snapshot.version.empty()) {
    header += " " + snapshot.version;
  }
  header += " (:" + base::NumberToString(snapshot.mixed_port) + ")";
  menu->AddTitle(base::UTF8ToUTF16(header));

  std::u16string node_info;
  if (snapshot.starting && !snapshot.connected) {
    node_info = u"\u5185\u6838\u542F\u52A8\u4E2D\u2026";  // 内核启动中…
  } else {
    node_info = u"\u5F53\u524D\u8282\u70B9: " +
                TruncateU16(base::UTF8ToUTF16(snapshot.active_node), 30);
    if (snapshot.active_node_delay_ms > 0) {
      node_info +=
          u" (" + base::NumberToString16(snapshot.active_node_delay_ms) +
          u" ms)";
    }
  }
  menu->AddItem(kCmdStatusSummary, node_info);
  menu->SetCommandIdEnabled(kCmdStatusSummary, false);
  menu->AddSeparator(ui::NORMAL_SEPARATOR);

  // 2. Proxy Mode radio group
  menu->AddRadioItem(kCmdModeRule, u"\u89C4\u5219\u6A21\u5F0F (Rule)",
                     kModeRadioGroupId);
  menu->AddRadioItem(kCmdModeGlobal, u"\u5168\u5C40\u6A21\u5F0F (Global)",
                     kModeRadioGroupId);
  menu->AddRadioItem(kCmdModeDirect, u"\u76F4\u8FDE\u6A21\u5F0F (Direct)",
                     kModeRadioGroupId);
  menu->SetCommandIdChecked(kCmdModeRule, snapshot.mode == "rule");
  menu->SetCommandIdChecked(kCmdModeGlobal, snapshot.mode == "global");
  menu->SetCommandIdChecked(kCmdModeDirect, snapshot.mode == "direct");
  menu->SetCommandIdEnabled(kCmdModeRule, snapshot.connected);
  menu->SetCommandIdEnabled(kCmdModeGlobal, snapshot.connected);
  menu->SetCommandIdEnabled(kCmdModeDirect, snapshot.connected);

  // 3. Quick Node Switcher Submenu
  active_group_for_menu_ = snapshot.active_group;
  quick_node_names_.clear();
  if (snapshot.connected && !snapshot.quick_nodes.empty()) {
    auto nodes_menu = std::make_unique<StatusIconMenuModel>(this);
    for (size_t i = 0; i < snapshot.quick_nodes.size(); ++i) {
      const auto& node = snapshot.quick_nodes[i];
      const int cmd_id = kCmdPickNodeBase + static_cast<int>(i);
      std::u16string label = TruncateU16(base::UTF8ToUTF16(node.name), 36);
      if (node.delay_ms > 0) {
        label += u"  [" + base::NumberToString16(node.delay_ms) + u" ms]";
      }
      nodes_menu->AddRadioItem(cmd_id, label, kNodeRadioGroupId);
      const std::string& checked_item = !snapshot.active_group_now.empty()
                                            ? snapshot.active_group_now
                                            : snapshot.active_node;
      nodes_menu->SetCommandIdChecked(cmd_id, node.name == checked_item);
      quick_node_names_.push_back(node.name);
    }
    std::u16string submenu_label =
        u"\u5207\u6362\u8282\u70B9 (" +
        TruncateU16(base::UTF8ToUTF16(snapshot.active_group), 18) + u")";
    menu->AddSubMenu(kCmdNodesSubmenu, submenu_label, nodes_menu.get());
    new_submenus.push_back(std::move(nodes_menu));
  }

  menu->AddSeparator(ui::NORMAL_SEPARATOR);

  // 4. Traffic takeover toggles (Browser Proxy / System Proxy / TUN / KeepAlive)
  const bool is_builtin = snapshot.core_mode != "external";
  if (is_builtin) {
    menu->AddCheckItem(kCmdToggleBrowserProxy,
                       u"\u6D4F\u89C8\u5668\u4EE3\u7406 (MDR Browser)");
    menu->SetCommandIdChecked(kCmdToggleBrowserProxy, snapshot.browser_proxy);

    menu->AddCheckItem(kCmdToggleSystemProxy,
                       u"\u7CFB\u7EDF\u4EE3\u7406 (Windows)");
    menu->SetCommandIdChecked(kCmdToggleSystemProxy, snapshot.system_proxy);

    std::u16string tun_label =
        snapshot.tun_enabled
            ? u"TUN \u5168\u5C40\u6A21\u5F0F (\u5DF2\u542F\u7528)"
            : u"TUN \u5168\u5C40\u6A21\u5F0F (\u9700\u7BA1\u7406\u5458)";
    menu->AddCheckItem(kCmdToggleTun, tun_label);
    menu->SetCommandIdChecked(kCmdToggleTun, snapshot.tun_enabled);
    menu->SetCommandIdEnabled(kCmdToggleTun, snapshot.wintun_found);

    menu->AddCheckItem(
        kCmdToggleKeepAlive,
        u"\u5173\u7A97\u4FDD\u6301\u6258\u76D8\u540E\u53F0\u8FD0\u884C");
    menu->SetCommandIdChecked(kCmdToggleKeepAlive, snapshot.keep_alive);
    menu->AddSeparator(ui::NORMAL_SEPARATOR);
  }

  // 5. Copy Terminal Proxy Env Submenu + Panel / Window actions
  {
    auto env_menu = std::make_unique<StatusIconMenuModel>(this);
    env_menu->AddItem(kCmdCopyEnvPs, u"PowerShell ($env:HTTP_PROXY=...)");
    env_menu->AddItem(kCmdCopyEnvCmd, u"CMD (set http_proxy=...)");
    env_menu->AddItem(kCmdCopyEnvBash, u"Bash / Zsh (export http_proxy=...)");
    menu->AddSubMenu(kCmdCopyEnvSubmenu,
                     u"\u590D\u5236\u7EC8\u7AEF\u4EE3\u7406\u547D\u4EE4",
                     env_menu.get());
    new_submenus.push_back(std::move(env_menu));
  }

  menu->AddItem(kCmdOpenProxyPanel,
                u"\u6253\u5F00\u4EE3\u7406\u9762\u677F (mdr://proxy)");
  menu->AddItem(kCmdNewWindow, u"\u65B0\u5EFA\u6D4F\u89C8\u5668\u7A97\u53E3");
  menu->AddSeparator(ui::NORMAL_SEPARATOR);

  // 6. Core lifecycle & clean browser exit
  if (is_builtin) {
    menu->AddItem(kCmdRestartCore, u"\u91CD\u542F\u5185\u7F6E Mihomo");
    menu->AddItem(kCmdStopCore, u"\u505C\u6B62\u5185\u7F6E Mihomo");
  }
  menu->AddItem(kCmdQuitBrowser,
                u"\u5B8C\u5168\u9000\u51FA MDR Browser (\u6E05\u7406\u4EE3\u7406)");

  // Attach new menu first, then swap submenu ownership so old submenu pointers
  // outlive the prior context menu destruction.
  status_icon_->SetContextMenu(std::move(menu));
  active_submenus_ = std::move(new_submenus);
}

void MdrTrayController::OnStatusIconClicked() {
  OpenOrFocusProxyPanel();
}

void MdrTrayController::ExecuteCommand(int command_id, int /*event_flags*/) {
  MdrMihomoService* mihomo = core_ ? core_->mihomo_service() : nullptr;

  if (command_id >= kCmdPickNodeBase &&
      command_id <
          kCmdPickNodeBase + static_cast<int>(quick_node_names_.size())) {
    if (mihomo && !active_group_for_menu_.empty()) {
      const size_t idx = static_cast<size_t>(command_id - kCmdPickNodeBase);
      mihomo->SelectNode(active_group_for_menu_, quick_node_names_[idx],
                         base::DoNothing());
    }
    return;
  }

  switch (command_id) {
    case kCmdModeRule:
      if (mihomo) {
        mihomo->SwitchMode("rule", base::DoNothing());
      }
      break;
    case kCmdModeGlobal:
      if (mihomo) {
        mihomo->SwitchMode("global", base::DoNothing());
      }
      break;
    case kCmdModeDirect:
      if (mihomo) {
        mihomo->SwitchMode("direct", base::DoNothing());
      }
      break;
    case kCmdToggleBrowserProxy:
      if (mihomo) {
        mihomo->SetBrowserProxyEnabled(!mihomo->snapshot().browser_proxy);
      }
      break;
    case kCmdToggleSystemProxy:
      if (mihomo) {
        mihomo->SetSystemProxyEnabled(!mihomo->snapshot().system_proxy);
      }
      break;
    case kCmdToggleTun:
      if (mihomo) {
        mihomo->SetTunEnabled(!mihomo->snapshot().tun_enabled,
                              base::DoNothing());
      }
      break;
    case kCmdToggleKeepAlive:
      if (mihomo) {
        base::DictValue patch;
        patch.Set("keepAlive", !mihomo->snapshot().keep_alive);
        mihomo->UpdateSettings(patch, base::DoNothing());
      }
      break;
    case kCmdCopyEnvPs:
      if (mihomo) {
        mihomo->CopyTerminalProxyCommand("powershell");
      }
      break;
    case kCmdCopyEnvCmd:
      if (mihomo) {
        mihomo->CopyTerminalProxyCommand("cmd");
      }
      break;
    case kCmdCopyEnvBash:
      if (mihomo) {
        mihomo->CopyTerminalProxyCommand("bash");
      }
      break;
    case kCmdOpenProxyPanel:
      OpenOrFocusProxyPanel();
      break;
    case kCmdNewWindow:
      OpenNewBrowserWindow();
      break;
    case kCmdRestartCore:
      if (mihomo) {
        mihomo->Restart(base::DoNothing());
      }
      break;
    case kCmdStopCore:
      if (mihomo) {
        mihomo->Stop(base::DoNothing());
      }
      break;
    case kCmdQuitBrowser:
      QuitBrowserCleanly();
      break;
    default:
      break;
  }
}

void MdrTrayController::OpenOrFocusProxyPanel() {
  if (!profile_) {
    return;
  }
  ProfileBrowserCollection* collection =
      ProfileBrowserCollection::GetForProfile(profile_);
  BrowserWindowInterface* browser =
      collection
          ? collection->FindTabbedBrowser(/*match_original_profiles=*/true)
          : nullptr;

  if (!browser) {
    browser = chrome::OpenEmptyWindow(profile_,
                                      /*should_trigger_session_restore=*/false);
    if (!browser) {
      return;
    }
  }

  TabStripModel* model = browser->GetTabStripModel();
  if (model) {
    for (int i = 0; i < model->count(); ++i) {
      content::WebContents* wc = model->GetWebContentsAt(i);
      if (wc && wc->GetVisibleURL().SchemeIs("mdr") &&
          wc->GetVisibleURL().host() == "proxy") {
        model->ActivateTabAt(i);
        if (browser->GetWindow()) {
          browser->GetWindow()->Show();
          browser->GetWindow()->Activate();
        }
        return;
      }
    }
  }

  chrome::AddTabAt(browser, GURL("mdr://proxy/"), /*index=*/-1,
                   /*foreground=*/true);
  if (browser->GetWindow()) {
    browser->GetWindow()->Show();
    browser->GetWindow()->Activate();
  }
}

void MdrTrayController::OpenNewBrowserWindow() {
  if (!profile_) {
    return;
  }
  chrome::NewEmptyWindow(profile_, /*should_trigger_session_restore=*/false);
}

void MdrTrayController::QuitBrowserCleanly() {
  exiting_ = true;
  RemoveTrayIcon();

  if (core_ && core_->mihomo_service()) {
    core_->mihomo_service()->Stop(base::BindOnce(
        [](base::WeakPtr<MdrTrayController> self, base::DictValue) {
          if (self) {
            self->UpdateKeepAlive(false);
          }
          chrome::AttemptUserExit();
        },
        weak_factory_.GetWeakPtr()));
    return;
  }

  UpdateKeepAlive(false);
  chrome::AttemptUserExit();
}

}  // namespace mdr
