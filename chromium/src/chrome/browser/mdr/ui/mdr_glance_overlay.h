// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_GLANCE_OVERLAY_H_
#define CHROME_BROWSER_MDR_UI_MDR_GLANCE_OVERLAY_H_

#include <memory>

#include "base/memory/raw_ptr.h"
#include "content/public/browser/web_contents_delegate.h"
#include "ui/views/widget/widget.h"
#include "ui/views/widget/widget_delegate.h"
#include "url/gurl.h"

class BrowserWindowInterface;

namespace content {
class WebContents;
}

namespace views {
class WebView;
}

namespace mdr {

// Frameless Material 3 Glance floating preview overlay (Shift+Click /
// browser.openUrl({glance: true})):
//   - Dimmed backdrop scrim over the parent browser window (click outside closes)
//   - Centered 80% x 85% rounded (20px) card hosting a live views::WebView
//   - Tiny top-right Expand-to-Tab (moves live WebContents into TabStripModel
//     without reloading) and Close (Esc) controls
class MdrGlanceOverlay : public views::WidgetDelegate,
                         public content::WebContentsDelegate {
 public:
  // Opens (or replaces) the active Glance preview for |browser|.
  static void Show(BrowserWindowInterface* browser,
                   views::Widget* parent_widget,
                   const GURL& url);

  // Closes any open Glance preview.
  static void CloseActive();

  MdrGlanceOverlay(const MdrGlanceOverlay&) = delete;
  MdrGlanceOverlay& operator=(const MdrGlanceOverlay&) = delete;
  ~MdrGlanceOverlay() override;

  void ExpandToTab();
  void CloseOverlay();

  // content::WebContentsDelegate:
  bool HandleKeyboardEvent(
      content::WebContents* source,
      const input::NativeWebKeyboardEvent& event) override;
  void CloseContents(content::WebContents* source) override;

 private:
  MdrGlanceOverlay(BrowserWindowInterface* browser,
                   views::Widget* parent_widget,
                   const GURL& url);

  void BuildUi(views::Widget* parent_widget, const GURL& url);

  raw_ptr<BrowserWindowInterface> browser_;
  std::unique_ptr<content::WebContents> web_contents_;
  raw_ptr<views::WebView> web_view_ = nullptr;
  std::unique_ptr<views::Widget> widget_;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_GLANCE_OVERLAY_H_
