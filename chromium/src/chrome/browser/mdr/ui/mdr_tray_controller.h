// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_TRAY_CONTROLLER_H_
#define CHROME_BROWSER_MDR_UI_MDR_TRAY_CONTROLLER_H_

#include <map>
#include <memory>
#include <string>
#include <vector>

#include "base/callback_list.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "chrome/browser/status_icons/status_icon_menu_model.h"
#include "chrome/browser/status_icons/status_icon_observer.h"

class GURL;
class Profile;
class StatusIcon;
class StatusTray;

namespace base {
class Value;
}

namespace gfx {
class ImageSkia;
}

namespace mdr {

class MdrCoreService;

// The browser's only tray icon. It is shown while anything may outlive the
// windows, in any profile: Mihomo, Matrix, a running focus timer, a phone
// handoff, or an extension with the "background" permission.
// - The menu lists the state of all of them, with the Mihomo controls in a
//   submenu, the shared keep-in-tray switch, and a clean exit.
// - Badges show the Mihomo mode (bottom) and unread Matrix messages (top).
// - Holds the keep-alives, except for extensions, which bring their own.
class MdrTrayController : public StatusIconObserver,
                          public StatusIconMenuModel::Delegate {
 public:
  MdrTrayController();
  MdrTrayController(const MdrTrayController&) = delete;
  MdrTrayController& operator=(const MdrTrayController&) = delete;
  ~MdrTrayController() override;

  void AddProfile(Profile* profile, MdrCoreService* core);
  // Call before |profile| or its services go away.
  void RemoveProfile(Profile* profile);
  bool empty() const { return entries_.empty(); }

  // Brings icon, menu and keep-alives up to date. Runs from a clean stack.
  void ScheduleUpdate();

  // StatusIconObserver:
  void OnStatusIconClicked() override;

  // StatusIconMenuModel::Delegate:
  void ExecuteCommand(int command_id, int event_flags) override;

 private:
  class Menu;
  struct Entry;

  void Update();
  void OnCoreEvent(Profile* profile,
                   const std::string& channel,
                   const base::Value& payload);
  void OnMatrixUnread(Profile* profile, int count);

  void UpdateIcon();
  void UpdateTooltip();
  void UpdateMenu();
  void RemoveIcon();
  gfx::ImageSkia BuildIcon() const;

  void AddProfileItems(Menu& menu, const Entry& entry);
  void AddProxyItems(Menu& menu,
                     StatusIconMenuModel& model,
                     const Entry& entry);
  void AddExtensionItems(Menu& menu);

  // The first profile with an active proxy, or null.
  const Entry* FindProxy() const;

  void OpenPage(Profile* profile, const GURL& url);
  void QuitBrowserCleanly();

  std::map<Profile*, Entry> entries_;
  // Names of extensions that keep the browser running.
  std::vector<std::u16string> extensions_;

  raw_ptr<StatusTray> status_tray_ = nullptr;
  raw_ptr<StatusIcon> status_icon_ = nullptr;
  std::unique_ptr<Menu> menu_;
  std::string icon_key_;
  std::u16string tooltip_;
  bool update_pending_ = false;
  bool exiting_ = false;

  base::CallbackListSubscription extensions_sub_;
  base::WeakPtrFactory<MdrTrayController> weak_factory_{this};
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_TRAY_CONTROLLER_H_
