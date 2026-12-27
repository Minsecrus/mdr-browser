// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_WEB_PANEL_MANAGER_H_
#define CHROME_BROWSER_MDR_UI_MDR_WEB_PANEL_MANAGER_H_

#include <map>
#include <memory>
#include <string>

#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "ui/base/unowned_user_data/scoped_unowned_user_data.h"
#include "url/gurl.h"

class BrowserWindowInterface;
class SidePanelEntryScope;
class SidePanelRegistry;

namespace content {
class WebContents;
}

namespace views {
class View;
class WebView;
}  // namespace views

namespace mdr {

// Keeps persistent narrow mobile-UA WebContents instances alive across Side
// Panel switches (Dictionary / AI / Notes / Music / custom sites) and swaps
// them cleanly inside SidePanelEntryId::kMdrWebPanel.
class MdrWebPanelManager {
 public:
  DECLARE_USER_DATA(MdrWebPanelManager);

  MdrWebPanelManager(BrowserWindowInterface* browser,
                     SidePanelRegistry* global_registry);
  MdrWebPanelManager(const MdrWebPanelManager&) = delete;
  MdrWebPanelManager& operator=(const MdrWebPanelManager&) = delete;
  ~MdrWebPanelManager();

  static MdrWebPanelManager* From(BrowserWindowInterface* browser);

  // Opens or focuses a persistent web panel identified by |panel_id| inside
  // SidePanelEntryId::kMdrWebPanel, optionally applying a mobile User-Agent.
  void OpenPanel(const std::string& panel_id, const GURL& url, bool mobile_ua);

  // Closes and discards a cached panel WebContents by ID.
  void RemovePanel(const std::string& panel_id);

  const std::string& active_panel_id() const { return active_panel_id_; }

 private:
  struct PanelEntry {
    GURL url;
    bool mobile_ua = true;
    std::unique_ptr<content::WebContents> web_contents;
  };

  std::unique_ptr<views::View> CreateWebPanelHostView(
      SidePanelEntryScope& scope);
  content::WebContents* GetOrCreatePanelContents(const std::string& panel_id,
                                                 const GURL& url,
                                                 bool mobile_ua);
  void AttachActiveContentsToHost();

  raw_ptr<BrowserWindowInterface> browser_;
  std::string active_panel_id_ = "dict";
  std::map<std::string, PanelEntry> panels_;
  raw_ptr<views::WebView, DanglingUntriaged> host_web_view_ = nullptr;
  ui::ScopedUnownedUserData<MdrWebPanelManager> scoped_unowned_user_data_;
  base::WeakPtrFactory<MdrWebPanelManager> weak_factory_{this};
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_WEB_PANEL_MANAGER_H_
