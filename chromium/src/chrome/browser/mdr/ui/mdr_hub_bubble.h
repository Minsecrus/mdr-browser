// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_HUB_BUBBLE_H_
#define CHROME_BROWSER_MDR_UI_MDR_HUB_BUBBLE_H_

#include <memory>

#include "base/memory/raw_ptr.h"
#include "content/public/browser/web_contents_delegate.h"
#include "ui/views/bubble/bubble_dialog_delegate_view.h"
#include "ui/views/view_tracker.h"
#include "ui/views/widget/widget.h"

class BrowserWindowInterface;

namespace views {
class View;
class WebView;
}  // namespace views

namespace mdr {

// Anchored Material 3 Floating Hub Bubble opened from the topbar MDR icon.
// Hosts `mdr://overlay/?mode=hub` in a rounded, auto-sizing Views bubble with
// dynamic height growth when variant drawers expand/collapse.
class MdrHubBubble : public views::BubbleDialogDelegate,
                     public content::WebContentsDelegate {
 public:
  static void Toggle(BrowserWindowInterface* browser,
                     views::View* anchor_view);
  static void CloseActive();
  static bool IsOpen();

  MdrHubBubble(const MdrHubBubble&) = delete;
  MdrHubBubble& operator=(const MdrHubBubble&) = delete;
  ~MdrHubBubble() override;

  // content::WebContentsDelegate:
  void ResizeDueToAutoResize(content::WebContents* source,
                             const gfx::Size& new_size) override;
  bool HandleKeyboardEvent(
      content::WebContents* source,
      const input::NativeWebKeyboardEvent& event) override;
  void CloseContents(content::WebContents* source) override;
  bool HandleContextMenu(content::RenderFrameHost& render_frame_host,
                         const content::ContextMenuParams& params) override;
  content::WebContents* OpenURLFromTab(
      content::WebContents* source,
      const content::OpenURLParams& params,
      base::OnceCallback<void(content::NavigationHandle&)>
          navigation_handle_callback) override;

 private:
  MdrHubBubble(BrowserWindowInterface* browser, views::View* anchor_view);

  // Down to the bottom of the screen.
  int GetMaxHeight();

  void NotifyAnchorRepaint();
  void ResetAnchorInkDrop();

  raw_ptr<BrowserWindowInterface> browser_;
  raw_ptr<views::WebView> web_view_ = nullptr;
  views::ViewTracker anchor_tracker_;
  std::unique_ptr<views::Widget> widget_;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_HUB_BUBBLE_H_
