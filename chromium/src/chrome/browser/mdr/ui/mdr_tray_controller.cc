// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/ui/mdr_tray_controller.h"

#include <algorithm>
#include <cstdio>
#include <optional>
#include <string_view>
#include <utility>

#include "base/barrier_closure.h"
#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/i18n/time_formatting.h"
#include "base/strings/strcat.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/sequenced_task_runner.h"
#include "base/time/time.h"
#include "base/values.h"
#include "build/build_config.h"
#include "cc/paint/paint_flags.h"
#include "chrome/browser/background/extensions/background_mode_manager.h"
#include "chrome/browser/browser_process.h"
#include "chrome/browser/lifetime/application_lifetime.h"
#include "chrome/browser/lifetime/browser_shutdown.h"
#include "chrome/browser/mdr/mdr_background_pages.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_matrix_session.h"
#include "chrome/browser/mdr/mdr_prefs.h"
#include "chrome/browser/mdr/mdr_shell_delegate.h"
#include "chrome/browser/mdr/services/mdr_mihomo_service.h"
#include "chrome/browser/profiles/keep_alive/profile_keep_alive_types.h"
#include "chrome/browser/profiles/keep_alive/scoped_profile_keep_alive.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/profiles/profile_attributes_entry.h"
#include "chrome/browser/profiles/profile_attributes_storage.h"
#include "chrome/browser/profiles/profile_manager.h"
#include "chrome/browser/status_icons/status_icon.h"
#include "chrome/browser/status_icons/status_tray.h"
#include "chrome/browser/ui/browser_commands.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "chrome/common/pref_names.h"
#include "chrome/common/webui_url_constants.h"
#include "components/keep_alive_registry/keep_alive_types.h"
#include "components/keep_alive_registry/scoped_keep_alive.h"
#include "components/prefs/pref_service.h"
#include "third_party/skia/include/core/SkColor.h"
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

constexpr int kModeRadioGroup = 1;
constexpr int kNodeRadioGroup = 2;
// NOTIFYICONDATAW.szTip holds 127 characters.
constexpr size_t kMaxTooltip = 125;

std::u16string FormatSpeed(int64_t bytes) {
  char buf[32];
  if (bytes < 1024) {
    std::snprintf(buf, sizeof(buf), "%lld B/s",
                  static_cast<long long>(std::max<int64_t>(0, bytes)));
  } else if (bytes < 1024 * 1024) {
    std::snprintf(buf, sizeof(buf), "%.1f KB/s", bytes / 1024.0);
  } else {
    std::snprintf(buf, sizeof(buf), "%.2f MB/s", bytes / (1024.0 * 1024.0));
  }
  return base::ASCIIToUTF16(buf);
}

std::u16string ModeName(const std::string& mode) {
  return mode == "global" ? u"全局" : mode == "direct" ? u"直连" : u"规则";
}

std::u16string FormatTime(base::Time time) {
  return base::TimeFormatTimeOfDayWithHourClockType(time, base::k24HourClock,
                                                    base::kDropAmPm);
}

std::u16string Truncate(const std::u16string& s, size_t max_len) {
  if (s.size() <= max_len) {
    return s;
  }
  size_t cut = max_len - 1;
  // Never split a UTF-16 surrogate pair (e.g. emoji/flag in Mihomo node names).
  if (cut > 0 && s[cut - 1] >= 0xD800 && s[cut - 1] <= 0xDBFF) {
    --cut;
  }
  // Avoid leaving a dangling single regional indicator (half a flag).
  if (cut >= 2 && s[cut - 2] == 0xD83C && s[cut - 1] >= 0xDDE6 &&
      s[cut - 1] <= 0xDDFF && cut + 1 < s.size() && s[cut] == 0xD83C &&
      s[cut + 1] >= 0xDDE6 && s[cut + 1] <= 0xDDFF) {
    cut -= 2;
  }
  return s.substr(0, cut) + u"…";
}

GURL PageUrl(std::string_view host) {
  return GURL(base::StrCat({kMdrScheme, "://", host, "/"}));
}

bool IsExternal(const MdrMihomoRuntimeSnapshot& proxy) {
  return proxy.core_mode == "external";
}

base::RepeatingClosure OnMihomo(MdrCoreService* core,
                                void (*run)(MdrMihomoService&)) {
  return base::BindRepeating(
      [](void (*run)(MdrMihomoService&), base::WeakPtr<MdrCoreService> core) {
        if (core && core->mihomo_service()) {
          run(*core->mihomo_service());
        }
      },
      run, core->GetWeakPtr());
}

}  // namespace

struct MdrTrayController::Entry {
  Entry(Profile* profile, MdrCoreService* core)
      : profile(profile), core(core) {}

  const MdrMihomoRuntimeSnapshot& proxy() const {
    return core->mihomo_service()->snapshot();
  }

  // One line per feature. The menu shows all of them, running or not.
  std::u16string MatrixState() const;
  std::u16string ProxyState() const;
  std::u16string FocusState() const;
  std::u16string HandoffState() const;

  void SetKeepAlive(bool keep) {
    if (!keep) {
      profile_keep_alive.reset();
      keep_alive.reset();
      return;
    }
    if (!keep_alive) {
      keep_alive = std::make_unique<ScopedKeepAlive>(
          KeepAliveOrigin::BACKGROUND_MODE_MANAGER,
          KeepAliveRestartOption::ENABLED);
    }
    if (!profile_keep_alive && g_browser_process->profile_manager() &&
        g_browser_process->profile_manager()->IsValidProfile(profile)) {
      profile_keep_alive = std::make_unique<ScopedProfileKeepAlive>(
          profile, ProfileKeepAliveOrigin::kBackgroundMode);
    }
  }

  const raw_ptr<Profile> profile;
  const raw_ptr<MdrCoreService> core;
  std::unique_ptr<ScopedKeepAlive> keep_alive;
  std::unique_ptr<ScopedProfileKeepAlive> profile_keep_alive;

  bool proxy_active = false;
  // Features besides Mihomo that will outlive the windows, as mdr:// hosts.
  std::vector<std::string> kept;

  int unread = 0;
  bool focus_break = false;
  base::Time focus_ends;
  base::Time handoff_ends;

  std::vector<base::CallbackListSubscription> subscriptions;
};

std::u16string MdrTrayController::Entry::MatrixState() const {
  if (std::ranges::contains(core->background_pages()->GetRunningHosts(),
                            kMdrMatrixHost)) {
    return unread ? u"Matrix：" + base::NumberToString16(unread) + u" 条未读"
                  : u"Matrix：没有新消息";
  }
  return profile->GetPrefs()->GetString(prefs::kMatrixSession).empty()
             ? u"Matrix：未登录"
             : u"Matrix：打开后开始接收消息";
}

std::u16string MdrTrayController::Entry::ProxyState() const {
  if (!proxy_active) {
    return u"代理：未运行";
  }
  const auto& state = proxy();
  if (state.starting && !state.connected) {
    return u"代理：正在启动";
  }
  std::u16string label = u"代理：" + ModeName(state.mode) + u" · " +
                         Truncate(base::UTF8ToUTF16(state.active_node), 26);
  if (state.active_node_delay_ms > 0) {
    label += u" · " + base::NumberToString16(state.active_node_delay_ms) +
             u" ms";
  }
  return label;
}

std::u16string MdrTrayController::Entry::FocusState() const {
  if (focus_ends.is_null()) {
    return u"专注计时：未开始";
  }
  return (focus_break ? u"专注计时：休息到 " : u"专注计时：专注到 ") +
         FormatTime(focus_ends);
}

std::u16string MdrTrayController::Entry::HandoffState() const {
  return handoff_ends.is_null()
             ? u"扫码接力：未开启"
             : u"扫码接力：" + FormatTime(handoff_ends) + u" 前可扫码";
}

// A menu model together with what its items do. Items are compared by a
// signature, because replacing the model closes a menu the user has open.
class MdrTrayController::Menu {
 public:
  explicit Menu(StatusIconMenuModel::Delegate* delegate)
      : delegate_(delegate),
        root_(std::make_unique<StatusIconMenuModel>(delegate)) {}

  StatusIconMenuModel& root() { return *root_; }
  std::unique_ptr<StatusIconMenuModel> TakeRoot() { return std::move(root_); }
  const std::u16string& signature() const { return signature_; }

  void Run(int command_id) const {
    const size_t index = static_cast<size_t>(command_id - 1);
    if (command_id > 0 && index < commands_.size()) {
      // The command may replace this menu.
      base::RepeatingClosure command = commands_[index];
      command.Run();
    }
  }

  void AddTitle(StatusIconMenuModel& model, const std::u16string& label) {
    model.AddTitle(Label(label));
  }

  void AddSeparator(StatusIconMenuModel& model) {
    model.AddSeparator(ui::NORMAL_SEPARATOR);
  }

  void AddNote(StatusIconMenuModel& model, const std::u16string& label) {
    const int id = Add(base::DoNothing());
    model.AddItem(id, Label(label));
    model.SetCommandIdEnabled(id, false);
  }

  void AddItem(StatusIconMenuModel& model,
               const std::u16string& label,
               base::RepeatingClosure command,
               bool enabled = true) {
    const int id = Add(std::move(command));
    model.AddItem(id, Label(label, false, enabled));
    model.SetCommandIdEnabled(id, enabled);
  }

  void AddCheck(StatusIconMenuModel& model,
                const std::u16string& label,
                bool checked,
                base::RepeatingClosure command,
                bool enabled = true) {
    const int id = Add(std::move(command));
    model.AddCheckItem(id, Label(label, checked, enabled));
    model.SetCommandIdChecked(id, checked);
    model.SetCommandIdEnabled(id, enabled);
  }

  void AddRadio(StatusIconMenuModel& model,
                const std::u16string& label,
                int group,
                bool checked,
                base::RepeatingClosure command,
                bool enabled = true) {
    const int id = Add(std::move(command));
    model.AddRadioItem(id, Label(label, checked, enabled), group);
    model.SetCommandIdChecked(id, checked);
    model.SetCommandIdEnabled(id, enabled);
  }

  StatusIconMenuModel& AddSubMenu(StatusIconMenuModel& model,
                                  const std::u16string& label) {
    submenus_.push_back(std::make_unique<StatusIconMenuModel>(delegate_));
    model.AddSubMenu(Add(base::DoNothing()), Label(label),
                     submenus_.back().get());
    return *submenus_.back();
  }

 private:
  int Add(base::RepeatingClosure command) {
    commands_.push_back(std::move(command));
    return static_cast<int>(commands_.size());
  }

  std::u16string Label(const std::u16string& label,
                       bool checked = false,
                       bool enabled = true) {
    signature_ += (checked ? u"\n+" : u"\n-");
    signature_ += (enabled ? u"+" : u"-") + label;
    // "&" would mark a shortcut key.
    std::u16string escaped;
    base::ReplaceChars(label, u"&", u"&&", &escaped);
    return escaped;
  }

  const raw_ptr<StatusIconMenuModel::Delegate> delegate_;
  std::vector<base::RepeatingClosure> commands_;
  std::u16string signature_;
  std::vector<std::unique_ptr<StatusIconMenuModel>> submenus_;
  std::unique_ptr<StatusIconMenuModel> root_;
};

MdrTrayController::MdrTrayController() {
  if (auto* background = g_browser_process->background_mode_manager()) {
    extensions_sub_ = background->AddClientsListener(base::BindRepeating(
        &MdrTrayController::ScheduleUpdate, weak_factory_.GetWeakPtr()));
  }
}

MdrTrayController::~MdrTrayController() {
  RemoveIcon();
}

void MdrTrayController::AddProfile(Profile* profile, MdrCoreService* core) {
  auto [it, added] = entries_.try_emplace(profile, profile, core);
  if (added) {
    const auto self = weak_factory_.GetWeakPtr();
    auto& subscriptions = it->second.subscriptions;
    subscriptions.push_back(
        core->background_pages()->AddListener(base::BindRepeating(
            &MdrTrayController::ScheduleUpdate, self)));
    subscriptions.push_back(core->AddEventListener(base::BindRepeating(
        &MdrTrayController::OnCoreEvent, self, base::Unretained(profile))));
    subscriptions.push_back(ObserveMatrixUnread(
        profile,
        base::BindRepeating(&MdrTrayController::OnMatrixUnread, self,
                            base::Unretained(profile))));
  }
  // Mihomo reports its changes through the shell delegate, which lands here.
  ScheduleUpdate();
}

void MdrTrayController::RemoveProfile(Profile* profile) {
  if (entries_.erase(profile)) {
    ScheduleUpdate();
  }
}

void MdrTrayController::ScheduleUpdate() {
  if (std::exchange(update_pending_, true)) {
    return;
  }
  base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
      FROM_HERE, base::BindOnce(&MdrTrayController::Update,
                                weak_factory_.GetWeakPtr()));
}

void MdrTrayController::OnCoreEvent(Profile* profile,
                                    const std::string& channel,
                                    const base::Value& payload) {
  auto it = entries_.find(profile);
  if (it == entries_.end() || !payload.is_dict() ||
      (channel != "focus:timer" && channel != "sync:handoff")) {
    return;
  }
  Entry& entry = it->second;
  const base::DictValue& state = payload.GetDict();
  if (channel == "sync:handoff") {
    entry.handoff_ends =
        state.FindBool("active").value_or(false)
            ? base::Time::FromMillisecondsSinceUnixEpoch(
                  state.FindDouble("expiresAt").value_or(0))
            : base::Time();
  } else if (!state.FindBool("running").value_or(false)) {
    entry.focus_ends = base::Time();
  } else {
    const std::string* phase = state.FindString("phase");
    entry.focus_break = phase && *phase == "break";
    const base::Time ends =
        base::Time::Now() +
        base::Seconds(state.FindDouble("remainingSec").value_or(0));
    // The timer counts whole seconds. Ignore the jitter.
    if ((ends - entry.focus_ends).magnitude() > base::Seconds(2)) {
      entry.focus_ends = ends;
    }
  }
  ScheduleUpdate();
}

void MdrTrayController::OnMatrixUnread(Profile* profile, int count) {
  if (auto it = entries_.find(profile); it != entries_.end()) {
    it->second.unread = count;
    ScheduleUpdate();
  }
}

void MdrTrayController::Update() {
  update_pending_ = false;
  extensions_.clear();
  if (!browser_shutdown::HasShutdownStarted()) {
    if (auto* background = g_browser_process->background_mode_manager()) {
      extensions_ = background->GetRunningClientNames();
    }
  }

  bool visible = !extensions_.empty();
  for (auto& [profile, entry] : entries_) {
    const auto& proxy = entry.proxy();
    entry.proxy_active =
        IsExternal(proxy) ? proxy.connected : proxy.running || proxy.starting;
    entry.kept.clear();
    if (entry.core->background_pages()->IsEnabled()) {
      entry.kept = entry.core->background_pages()->GetRunningHosts();
      if (!entry.handoff_ends.is_null()) {
        entry.kept.emplace_back(kMdrSyncHost);
      }
    }
    visible |= entry.proxy_active || !entry.kept.empty();
  }

  if (visible && !exiting_) {
    UpdateIcon();
    if (status_icon_) {
      UpdateTooltip();
      UpdateMenu();
    }
  } else {
    RemoveIcon();
  }

  // Last, because the browser may exit without them.
  for (auto& [profile, entry] : entries_) {
    const auto& proxy = entry.proxy();
    entry.SetKeepAlive(!exiting_ &&
                       (!entry.kept.empty() ||
                        (!IsExternal(proxy) && proxy.running &&
                         proxy.keep_alive)));
  }
}

const MdrTrayController::Entry* MdrTrayController::FindProxy() const {
  for (const auto& [profile, entry] : entries_) {
    if (entry.proxy_active) {
      return &entry;
    }
  }
  return nullptr;
}

void MdrTrayController::UpdateIcon() {
  std::string key;
  if (const Entry* entry = FindProxy()) {
    const auto& proxy = entry->proxy();
    key = base::StrCat({proxy.mode, proxy.starting ? "1" : "0",
                        proxy.connected ? "1" : "0",
                        proxy.system_proxy ? "1" : "0",
                        proxy.tun_enabled ? "1" : "0"});
  }
  for (const auto& [profile, entry] : entries_) {
    if (entry.unread) {
      key += "|unread";
      break;
    }
  }
  if (status_icon_) {
    if (key != icon_key_) {
      icon_key_ = key;
      status_icon_->SetImage(BuildIcon());
    }
    return;
  }
  icon_key_ = key;
  status_tray_ = g_browser_process->status_tray();
  status_icon_ = status_tray_ ? status_tray_->CreateStatusIcon(
                                    StatusTray::OTHER_ICON, BuildIcon(),
                                    u"MDR Browser")
                              : nullptr;
  if (status_icon_) {
    status_icon_->AddObserver(this);
  }
}

void MdrTrayController::RemoveIcon() {
  if (status_icon_) {
    status_icon_->RemoveObserver(this);
    // Destroys the menu model, which refers to the submenus in |menu_|.
    status_tray_->RemoveStatusIcon(status_icon_.ExtractAsDangling());
  }
  menu_.reset();
  tooltip_.clear();
}

gfx::ImageSkia MdrTrayController::BuildIcon() const {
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

  // A white halo keeps the badges legible on dark and light taskbars.
  const float radius = std::max(3.6f, w * 0.23f);
  auto draw_badge = [&](const gfx::PointF& center, SkColor color,
                        std::optional<SkColor> ring) {
    cc::PaintFlags flags;
    flags.setAntiAlias(true);
    flags.setStyle(cc::PaintFlags::kFill_Style);
    flags.setColor(SkColorSetARGB(0xEE, 0xFF, 0xFF, 0xFF));
    canvas.DrawCircle(center, radius + 1.4f, flags);
    flags.setColor(color);
    canvas.DrawCircle(center, radius, flags);
    if (ring) {
      flags.setStyle(cc::PaintFlags::kStroke_Style);
      flags.setStrokeWidth(std::max(1.2f, w * 0.06f));
      flags.setColor(*ring);
      canvas.DrawCircle(center, radius + 1.1f, flags);
    }
  };

  // Bottom: Mihomo. The ring means that it handles the traffic of Windows.
  //   TUN active      -> Vivid Teal (#00BFA5)
  //   Starting        -> Sky Blue (#0EA5E9)
  //   Global mode     -> Amber (#F59E0B)
  //   Direct mode     -> Cool Slate (#64748B)
  //   Rule connected  -> Emerald (#16A34A)
  if (const Entry* entry = FindProxy()) {
    const auto& proxy = entry->proxy();
    SkColor color = SkColorSetRGB(0x16, 0xA3, 0x4A);
    if (proxy.starting && !proxy.connected) {
      color = SkColorSetRGB(0x0E, 0xA5, 0xE9);
    } else if (proxy.tun_enabled) {
      color = SkColorSetRGB(0x00, 0xBF, 0xA5);
    } else if (proxy.mode == "global") {
      color = SkColorSetRGB(0xF5, 0x9E, 0x0B);
    } else if (proxy.mode == "direct") {
      color = SkColorSetRGB(0x64, 0x74, 0x8B);
    }
    std::optional<SkColor> ring;
    if (proxy.tun_enabled) {
      ring = SkColorSetRGB(0x0D, 0x94, 0x88);
    } else if (proxy.system_proxy) {
      ring = SkColorSetRGB(0x25, 0x63, 0xEB);
    }
    draw_badge(gfx::PointF(w - radius - 1.2f, h - radius - 1.2f), color, ring);
  }

  // Top: unread Matrix messages.
  if (icon_key_.ends_with("|unread")) {
    draw_badge(gfx::PointF(w - radius - 1.2f, radius + 1.2f),
               SkColorSetRGB(0xDC, 0x26, 0x26), std::nullopt);
  }

  return gfx::ImageSkia::CreateFrom1xBitmap(canvas.GetBitmap());
}

void MdrTrayController::UpdateTooltip() {
  std::u16string tip = u"MDR Browser";
  for (const auto& [profile, entry] : entries_) {
    if (entry.proxy_active) {
      const auto& proxy = entry.proxy();
      tip += u"\n" + entry.ProxyState() + u"\n↓ " +
             FormatSpeed(proxy.download_bps) + u"  ↑ " +
             FormatSpeed(proxy.upload_bps);
    }
    for (const auto& host : entry.kept) {
      tip += u"\n";
      tip += host == kMdrMatrixHost  ? entry.MatrixState()
             : host == kMdrFocusHost ? entry.FocusState()
                                     : entry.HandoffState();
    }
  }
  if (!extensions_.empty()) {
    tip += u"\n后台扩展：" + base::NumberToString16(extensions_.size()) + u" 个";
  }
  tip = Truncate(tip, kMaxTooltip);
  if (tip != tooltip_) {
    tooltip_ = tip;
    status_icon_->SetToolTip(tip);
  }
}

void MdrTrayController::UpdateMenu() {
  auto menu = std::make_unique<Menu>(this);
  StatusIconMenuModel& root = menu->root();
  for (const auto& [profile, entry] : entries_) {
    AddProfileItems(*menu, entry);
  }
  if (!extensions_.empty()) {
    AddExtensionItems(*menu);
  }
  menu->AddItem(root, u"完全退出 MDR Browser",
                base::BindRepeating(&MdrTrayController::QuitBrowserCleanly,
                                    weak_factory_.GetWeakPtr()));

  if (menu_ && menu_->signature() == menu->signature()) {
    return;
  }
  // Destroys the old model, which still refers to the submenus in |menu_|.
  status_icon_->SetContextMenu(menu->TakeRoot());
  menu_ = std::move(menu);
}

void MdrTrayController::AddProfileItems(Menu& menu, const Entry& entry) {
  StatusIconMenuModel& root = menu.root();
  Profile* profile = entry.profile;
  std::u16string title = u"后台功能";
  if (entries_.size() > 1) {
    if (auto* attributes =
            g_browser_process->profile_manager()
                ->GetProfileAttributesStorage()
                .GetProfileAttributesWithPath(profile->GetPath())) {
      title += u" · " + Truncate(attributes->GetName(), 30);
    }
  }
  menu.AddTitle(root, title);

  auto open = [&](const GURL& url) {
    return base::BindRepeating(&MdrTrayController::OpenPage,
                               weak_factory_.GetWeakPtr(),
                               base::Unretained(profile), url);
  };
  menu.AddItem(root, entry.MatrixState(), open(PageUrl(kMdrMatrixHost)));
  AddProxyItems(menu, menu.AddSubMenu(root, entry.ProxyState()), entry);
  menu.AddItem(root, entry.FocusState(), open(PageUrl(kMdrFocusHost)));
  menu.AddItem(root, entry.HandoffState(),
               open(PageUrl(kMdrSyncHost).Resolve("#mobile")));
  menu.AddSeparator(root);

  menu.AddCheck(root, u"关闭窗口后在托盘继续运行", entry.proxy().keep_alive,
                OnMihomo(entry.core, [](MdrMihomoService& mihomo) {
                  base::DictValue patch;
                  patch.Set("keepAlive", !mihomo.snapshot().keep_alive);
                  mihomo.UpdateSettings(patch, base::DoNothing());
                }));
  menu.AddItem(root, u"新建浏览器窗口",
               base::BindRepeating(
                   [](base::WeakPtr<MdrCoreService> core) {
                     if (core) {
                       chrome::NewEmptyWindow(
                           core->profile(),
                           /*should_trigger_session_restore=*/false);
                     }
                   },
                   entry.core->GetWeakPtr()));
  menu.AddSeparator(root);
}

void MdrTrayController::AddProxyItems(Menu& menu,
                                      StatusIconMenuModel& model,
                                      const Entry& entry) {
  const auto& proxy = entry.proxy();
  MdrCoreService* core = entry.core;
  const auto open_panel = base::BindRepeating(
      &MdrTrayController::OpenPage, weak_factory_.GetWeakPtr(),
      base::Unretained(entry.profile.get()), PageUrl(kMdrProxyHost));

  if (!entry.proxy_active) {
    if (!IsExternal(proxy)) {
      menu.AddItem(model, u"启动内置 Mihomo",
                   OnMihomo(core,
                            [](MdrMihomoService& mihomo) {
                              mihomo.Start(std::nullopt, std::nullopt,
                                           base::DoNothing());
                            }),
                   proxy.binary_found);
    }
    menu.AddItem(model, u"打开代理面板", open_panel);
    return;
  }

  std::u16string version = u"Mihomo";
  if (!proxy.version.empty()) {
    version += u" " + base::UTF8ToUTF16(proxy.version);
  }
  menu.AddNote(model, version + u" · 端口 " +
                          base::NumberToString16(proxy.mixed_port));
  menu.AddSeparator(model);

  auto add_mode = [&](const std::u16string& label, const std::string& mode) {
    menu.AddRadio(model, label, kModeRadioGroup, proxy.mode == mode,
                  base::BindRepeating(
                      [](base::WeakPtr<MdrCoreService> core,
                         const std::string& mode) {
                        if (core) {
                          core->mihomo_service()->SwitchMode(
                              mode, base::DoNothing());
                        }
                      },
                      core->GetWeakPtr(), mode),
                  proxy.connected);
  };
  add_mode(u"规则模式 (Rule)", "rule");
  add_mode(u"全局模式 (Global)", "global");
  add_mode(u"直连模式 (Direct)", "direct");

  if (proxy.connected && !proxy.quick_nodes.empty()) {
    StatusIconMenuModel& nodes = menu.AddSubMenu(
        model, u"切换节点（" +
                   Truncate(base::UTF8ToUTF16(proxy.active_group), 18) + u"）");
    const std::string& current = proxy.active_group_now.empty()
                                     ? proxy.active_node
                                     : proxy.active_group_now;
    for (const auto& node : proxy.quick_nodes) {
      std::u16string label = Truncate(base::UTF8ToUTF16(node.name), 36);
      if (node.delay_ms > 0) {
        label += u" · " + base::NumberToString16(node.delay_ms) + u" ms";
      }
      menu.AddRadio(nodes, label, kNodeRadioGroup, node.name == current,
                    base::BindRepeating(
                        [](base::WeakPtr<MdrCoreService> core,
                           const std::string& group, const std::string& node) {
                          if (core && !group.empty()) {
                            core->mihomo_service()->SelectNode(
                                group, node, base::DoNothing());
                          }
                        },
                        core->GetWeakPtr(), proxy.active_group, node.name));
    }
  }
  menu.AddSeparator(model);

  if (!IsExternal(proxy)) {
    menu.AddCheck(model, u"浏览器代理 (MDR Browser)", proxy.browser_proxy,
                  OnMihomo(core, [](MdrMihomoService& mihomo) {
                    mihomo.SetBrowserProxyEnabled(
                        !mihomo.snapshot().browser_proxy);
                  }));
    menu.AddCheck(model, u"系统代理 (Windows)", proxy.system_proxy,
                  OnMihomo(core, [](MdrMihomoService& mihomo) {
                    mihomo.SetSystemProxyEnabled(
                        !mihomo.snapshot().system_proxy);
                  }));
    menu.AddCheck(model,
                  proxy.tun_enabled ? u"TUN 全局模式" : u"TUN 全局模式（需管理员）",
                  proxy.tun_enabled,
                  OnMihomo(core,
                           [](MdrMihomoService& mihomo) {
                             mihomo.SetTunEnabled(
                                 !mihomo.snapshot().tun_enabled,
                                 base::DoNothing());
                           }),
                  proxy.wintun_found);
    menu.AddSeparator(model);
  }

  StatusIconMenuModel& env = menu.AddSubMenu(model, u"复制终端代理命令");
  menu.AddItem(env, u"PowerShell ($env:HTTP_PROXY=...)",
               OnMihomo(core, [](MdrMihomoService& mihomo) {
                 mihomo.CopyTerminalProxyCommand("powershell");
               }));
  menu.AddItem(env, u"CMD (set http_proxy=...)",
               OnMihomo(core, [](MdrMihomoService& mihomo) {
                 mihomo.CopyTerminalProxyCommand("cmd");
               }));
  menu.AddItem(env, u"Bash / Zsh (export http_proxy=...)",
               OnMihomo(core, [](MdrMihomoService& mihomo) {
                 mihomo.CopyTerminalProxyCommand("bash");
               }));
  menu.AddItem(model, u"打开代理面板", open_panel);

  if (!IsExternal(proxy)) {
    menu.AddSeparator(model);
    menu.AddItem(model, u"重启内置 Mihomo",
                 OnMihomo(core, [](MdrMihomoService& mihomo) {
                   mihomo.Restart(base::DoNothing());
                 }));
    menu.AddItem(model, u"停止内置 Mihomo",
                 OnMihomo(core, [](MdrMihomoService& mihomo) {
                   mihomo.Stop(base::DoNothing());
                 }));
  }
}

void MdrTrayController::AddExtensionItems(Menu& menu) {
  StatusIconMenuModel& model = menu.AddSubMenu(
      menu.root(), u"后台扩展：" +
                       base::NumberToString16(extensions_.size()) + u" 个");
  for (const auto& name : extensions_) {
    menu.AddNote(model, Truncate(name, 40));
  }
  menu.AddSeparator(model);
  if (!entries_.empty()) {
    menu.AddItem(model, u"管理扩展",
                 base::BindRepeating(
                     &MdrTrayController::OpenPage, weak_factory_.GetWeakPtr(),
                     base::Unretained(entries_.begin()->first),
                     GURL(chrome::kChromeUIExtensionsURL)));
  }
  PrefService* state = g_browser_process->local_state();
  menu.AddCheck(
      model, u"允许扩展在后台运行", true, base::BindRepeating([] {
        g_browser_process->local_state()->SetBoolean(
            ::prefs::kBackgroundModeEnabled, false);
      }),
      state->IsUserModifiablePreference(::prefs::kBackgroundModeEnabled));
  menu.AddSeparator(menu.root());
}

void MdrTrayController::OnStatusIconClicked() {
  for (const auto& [profile, entry] : entries_) {
    if (entry.unread) {
      OpenPage(profile, PageUrl(kMdrMatrixHost));
      return;
    }
  }
  if (const Entry* entry = FindProxy()) {
    OpenPage(entry->profile, PageUrl(kMdrProxyHost));
    return;
  }
  for (const auto& [profile, entry] : entries_) {
    if (!entry.kept.empty()) {
      OpenPage(profile, PageUrl(entry.kept.front()));
      return;
    }
  }
  if (!entries_.empty()) {
    OpenPage(entries_.begin()->first, GURL(chrome::kChromeUIExtensionsURL));
  }
}

void MdrTrayController::ExecuteCommand(int command_id, int /*event_flags*/) {
  if (menu_) {
    menu_->Run(command_id);
  }
}

void MdrTrayController::OpenPage(Profile* profile, const GURL& url) {
  auto it = entries_.find(profile);
  if (it == entries_.end()) {
    return;
  }
  MdrShellDelegate* shell = it->second.core->shell_delegate();
  if (shell && !shell->OpenUrlSmart(profile, url, /*foreground=*/true) &&
      chrome::OpenEmptyWindow(profile,
                              /*should_trigger_session_restore=*/false)) {
    shell->OpenUrlSmart(profile, url, /*foreground=*/true);
  }
}

void MdrTrayController::QuitBrowserCleanly() {
  exiting_ = true;
  // Mihomo restores the system proxy before it stops.
  auto exit = base::BarrierClosure(
      entries_.size(), base::BindOnce(
                           [](base::WeakPtr<MdrTrayController> self) {
                             if (self) {
                               self->ScheduleUpdate();
                             }
                             chrome::AttemptUserExit();
                           },
                           weak_factory_.GetWeakPtr()));
  for (const auto& [profile, entry] : entries_) {
    entry.core->mihomo_service()->Stop(
        base::IgnoreArgs<base::DictValue>(base::OnceClosure(exit)));
  }
}

}  // namespace mdr
