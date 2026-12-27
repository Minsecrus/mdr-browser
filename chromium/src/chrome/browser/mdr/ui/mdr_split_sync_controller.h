// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_SPLIT_SYNC_CONTROLLER_H_
#define CHROME_BROWSER_MDR_UI_MDR_SPLIT_SYNC_CONTROLLER_H_

#include <optional>
#include <string>

#include "base/memory/raw_ptr.h"
#include "base/memory/scoped_refptr.h"
#include "base/memory/weak_ptr.h"
#include "base/timer/timer.h"
#include "components/split_tabs/split_tab_id.h"
#include "content/public/browser/devtools_agent_host.h"
#include "content/public/browser/devtools_agent_host_client.h"
#include "ui/base/unowned_user_data/scoped_unowned_user_data.h"
#include "url/gurl.h"

class BrowserWindowInterface;

namespace content {
class WebContents;
}

namespace mdr {

// Controls Chromium 160's native Split View (TabStripModel::AddToNewSplit +
// MultiContentsView) for Dual-Pane Reader and Desktop + Mobile Multi-Viewport
// synced preview (mobile UA + device metrics emulation + scroll/navigation
// sync via MdrTabHelper / mdr_frame.mojom).
class MdrSplitSyncController : public content::DevToolsAgentHostClient {
 public:
  DECLARE_USER_DATA(MdrSplitSyncController);

  explicit MdrSplitSyncController(BrowserWindowInterface* browser);
  MdrSplitSyncController(const MdrSplitSyncController&) = delete;
  MdrSplitSyncController& operator=(const MdrSplitSyncController&) = delete;
  ~MdrSplitSyncController() override;

  static MdrSplitSyncController* From(BrowserWindowInterface* browser);

  // Opens |url| side-by-side in native Split View with the active tab.
  // When |mobile_sync| is true, applies mobile UA/viewport emulation to the
  // right pane and enables synchronized scrolling & navigation.
  void OpenInSplitView(const GURL& url, bool mobile_sync = false);

  // Toggles native Split View for the active tab (splits with adjacent/new tab
  // or unsplits if already split).
  void ToggleSplitView();

  // Toggles Desktop + Mobile Multi-Viewport synced preview for the active tab.
  void ToggleMultiViewportSync(std::optional<bool> force_enabled = std::nullopt);

  bool is_multi_viewport_active() const { return multi_viewport_active_; }

  // content::DevToolsAgentHostClient:
  void DispatchProtocolMessage(content::DevToolsAgentHost* agent_host,
                               base::span<const uint8_t> message) override;
  void AgentHostClosed(content::DevToolsAgentHost* agent_host) override;

 private:
  void ApplyMobileEmulation(content::WebContents* mobile_wc);
  void DetachMobileEmulation();
  void SyncScrollAndNavigation();

  raw_ptr<BrowserWindowInterface> browser_;
  bool multi_viewport_active_ = false;
  std::optional<split_tabs::SplitTabId> active_split_id_;
  raw_ptr<content::WebContents, DanglingUntriaged> desktop_wc_ = nullptr;
  raw_ptr<content::WebContents, DanglingUntriaged> mobile_wc_ = nullptr;
  scoped_refptr<content::DevToolsAgentHost> mobile_devtools_host_;
  GURL last_synced_url_;
  double last_scroll_ratio_ = -1.0;
  base::RepeatingTimer sync_timer_;
  ui::ScopedUnownedUserData<MdrSplitSyncController> scoped_unowned_user_data_;
  base::WeakPtrFactory<MdrSplitSyncController> weak_factory_{this};
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_SPLIT_SYNC_CONTROLLER_H_
