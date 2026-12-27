// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_TRAY_CONTROLLER_H_
#define CHROME_BROWSER_MDR_UI_MDR_TRAY_CONTROLLER_H_

#include <memory>
#include <string>
#include <vector>

#include "base/callback_list.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "chrome/browser/mdr/services/mdr_mihomo_service.h"
#include "chrome/browser/status_icons/status_icon_menu_model.h"
#include "chrome/browser/status_icons/status_icon_observer.h"

class Profile;
class ScopedKeepAlive;
class ScopedProfileKeepAlive;
class StatusIcon;
class StatusTray;

namespace gfx {
class ImageSkia;
}

namespace mdr {

class MdrCoreService;

// Manages MDR Browser's Windows system tray icon when Mihomo is active:
// - Shows status-badged brand icon (color-coded by Rule/Global/Direct/TUN/SysProxy)
// - Rich multi-line hover tooltip (mode, active node + latency, live up/down speed, port)
// - Left-click focuses or opens a window directly to mdr://proxy/
// - Right-click menu offers zero-switch mode toggle, quick node selector submenu,
//   Browser/System/TUN proxy toggles, copy terminal proxy env commands, core restart/stop,
//   and clean browser exit with automatic proxy cleanup
// - Holds ScopedKeepAlive + ScopedProfileKeepAlive while Mihomo runs with keepAlive=true
//   so closing all browser windows minimizes cleanly to the tray without dropping traffic.
class MdrTrayController : public StatusIconObserver,
                          public StatusIconMenuModel::Delegate {
 public:
  MdrTrayController(Profile* profile, MdrCoreService* core);
  MdrTrayController(const MdrTrayController&) = delete;
  MdrTrayController& operator=(const MdrTrayController&) = delete;
  ~MdrTrayController() override;

  Profile* profile() const { return profile_; }

  // Synchronizes tray icon visibility, keep-alive state, badge, tooltip, and
  // context menu against the latest MdrMihomoService snapshot.
  void SyncNow();

  // Removes tray icon and releases keep-alive locks (called on profile shutdown).
  void Shutdown();

  // StatusIconObserver:
  void OnStatusIconClicked() override;

  // StatusIconMenuModel::Delegate:
  void ExecuteCommand(int command_id, int event_flags) override;

 private:
  void OnMihomoStateChanged(const MdrMihomoRuntimeSnapshot& snapshot);
  void EnsureTrayIconCreated(const MdrMihomoRuntimeSnapshot& snapshot);
  void RemoveTrayIcon();
  void UpdateKeepAlive(bool should_keep_alive);
  void UpdateTrayIconImageIfNeeded(const MdrMihomoRuntimeSnapshot& snapshot);
  void UpdateTooltip(const MdrMihomoRuntimeSnapshot& snapshot);
  void RebuildContextMenuIfNeeded(const MdrMihomoRuntimeSnapshot& snapshot);

  gfx::ImageSkia BuildBadgedTrayIcon(const MdrMihomoRuntimeSnapshot& snapshot);
  void OpenOrFocusProxyPanel();
  void OpenNewBrowserWindow();
  void QuitBrowserCleanly();

  raw_ptr<Profile> profile_;
  raw_ptr<MdrCoreService> core_;
  raw_ptr<StatusTray> status_tray_ = nullptr;
  raw_ptr<StatusIcon> status_icon_ = nullptr;

  std::unique_ptr<ScopedKeepAlive> keep_alive_;
  std::unique_ptr<ScopedProfileKeepAlive> profile_keep_alive_;
  std::vector<std::unique_ptr<StatusIconMenuModel>> active_submenus_;

  std::string active_group_for_menu_;
  std::vector<std::string> quick_node_names_;
  std::string last_icon_key_;
  std::string last_menu_signature_;
  std::u16string last_tooltip_;
  bool exiting_ = false;

  base::CallbackListSubscription mihomo_state_sub_;
  base::WeakPtrFactory<MdrTrayController> weak_factory_{this};
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_TRAY_CONTROLLER_H_
