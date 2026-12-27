// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_COMMAND_PALETTE_OVERLAY_H_
#define CHROME_BROWSER_MDR_UI_MDR_COMMAND_PALETTE_OVERLAY_H_

#include <memory>

#include "base/memory/raw_ptr.h"
#include "content/public/browser/web_contents_delegate.h"
#include "content/public/browser/web_contents_observer.h"
#include "ui/views/widget/widget.h"
#include "ui/views/widget/widget_delegate.h"
#include "ui/views/widget/widget_observer.h"

class BrowserWindowInterface;

namespace views {
class WebView;
}

namespace mdr {

// Global Material 3 Command Palette modal overlay (Ctrl+Shift+P) hosting
// mdr://overlay/ in a frameless translucent Widget centered over BrowserView.
class MdrCommandPaletteOverlay : public views::WidgetDelegate,
                                 public views::WidgetObserver,
                                 public content::WebContentsDelegate,
                                 public content::WebContentsObserver {
 public:
  static void Toggle(BrowserWindowInterface* browser,
                     views::Widget* parent_widget);
  static void Show(BrowserWindowInterface* browser,
                   views::Widget* parent_widget);
  static void CloseActive();
  static bool IsOpen();

  MdrCommandPaletteOverlay(const MdrCommandPaletteOverlay&) = delete;
  MdrCommandPaletteOverlay& operator=(const MdrCommandPaletteOverlay&) = delete;
  ~MdrCommandPaletteOverlay() override;

  // views::WidgetObserver:
  void OnWidgetActivationChanged(views::Widget* widget, bool active) override;

  // content::WebContentsDelegate:
  bool HandleKeyboardEvent(
      content::WebContents* source,
      const input::NativeWebKeyboardEvent& event) override;
  void CloseContents(content::WebContents* source) override;

  // content::WebContentsObserver:
  void RenderViewReady() override;

 private:
  MdrCommandPaletteOverlay(BrowserWindowInterface* browser,
                           views::Widget* parent_widget);

  void ApplyTransparentBackground();

  raw_ptr<BrowserWindowInterface> browser_;
  raw_ptr<views::WebView> web_view_ = nullptr;
  std::unique_ptr<views::Widget> widget_;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_COMMAND_PALETTE_OVERLAY_H_
