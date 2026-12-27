// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_SIDE_SHEET_H_
#define CHROME_BROWSER_MDR_UI_MDR_SIDE_SHEET_H_

#include <memory>
#include <string>
#include <string_view>

#include "base/memory/raw_ptr.h"
#include "ui/base/unowned_user_data/scoped_unowned_user_data.h"

class BrowserWindowInterface;
class SidePanelEntryScope;
class SidePanelRegistry;

namespace views {
class View;
class WebView;
}  // namespace views

namespace mdr {

// Window-scoped coordinator registering the unified MDR Side Sheet
// (SidePanelEntryId::kMdrSideSheet -> mdr://sidepanel/) into Chromium 160's
// native SidePanelRegistry.
class MdrSideSheet {
 public:
  DECLARE_USER_DATA(MdrSideSheet);

  MdrSideSheet(BrowserWindowInterface* browser,
               SidePanelRegistry* global_registry);
  MdrSideSheet(const MdrSideSheet&) = delete;
  MdrSideSheet& operator=(const MdrSideSheet&) = delete;
  ~MdrSideSheet();

  static MdrSideSheet* From(BrowserWindowInterface* browser);

  // Opens the MDR Side Sheet and activates |tab| (e.g. "annotations",
  // "translate", "inspector", "kernel", "lab", "proxy", "webpanels",
  // "history", "files").
  void ShowTab(std::string_view tab);

  // Toggles the MDR Side Sheet open/closed.
  void Toggle();

 private:
  std::unique_ptr<views::View> CreateSideSheetView(SidePanelEntryScope& scope);

  raw_ptr<BrowserWindowInterface> browser_;
  std::string pending_tab_ = "annotations";
  raw_ptr<views::WebView, DanglingUntriaged> active_web_view_ = nullptr;
  ui::ScopedUnownedUserData<MdrSideSheet> scoped_unowned_user_data_;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_SIDE_SHEET_H_
