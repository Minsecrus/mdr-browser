// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/ui/mdr_command_palette_overlay.h"

#include <utility>

#include "base/functional/bind.h"
#include "base/memory/ptr_util.h"
#include "base/no_destructor.h"
#include "base/task/sequenced_task_runner.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "components/input/native_web_keyboard_event.h"
#include "content/public/browser/render_widget_host_view.h"
#include "content/public/browser/web_contents.h"
#include "third_party/skia/include/core/SkColor.h"
#include "ui/events/keycodes/keyboard_codes.h"
#include "ui/gfx/geometry/rect.h"
#include "ui/gfx/geometry/rounded_corners_f.h"
#include "ui/views/controls/webview/webview.h"
#include "url/gurl.h"

namespace mdr {

namespace {

std::unique_ptr<MdrCommandPaletteOverlay>& ActivePaletteStorage() {
  static base::NoDestructor<std::unique_ptr<MdrCommandPaletteOverlay>> instance;
  return *instance;
}

}  // namespace

// static
bool MdrCommandPaletteOverlay::IsOpen() {
  return ActivePaletteStorage() != nullptr;
}

// static
void MdrCommandPaletteOverlay::Toggle(BrowserWindowInterface* browser,
                                      views::Widget* parent_widget) {
  if (IsOpen()) {
    CloseActive();
  } else {
    Show(browser, parent_widget);
  }
}

// static
void MdrCommandPaletteOverlay::Show(BrowserWindowInterface* browser,
                                    views::Widget* parent_widget) {
  if (!browser || !parent_widget) {
    return;
  }
  CloseActive();
  ActivePaletteStorage() =
      base::WrapUnique(new MdrCommandPaletteOverlay(browser, parent_widget));
}

// static
void MdrCommandPaletteOverlay::CloseActive() {
  ActivePaletteStorage().reset();
}

MdrCommandPaletteOverlay::MdrCommandPaletteOverlay(
    BrowserWindowInterface* browser,
    views::Widget* parent_widget)
    : browser_(browser) {
  SetCanResize(false);
  SetHasWindowSizeControls(false);

  auto web_view = std::make_unique<views::WebView>(browser_->GetProfile());
  web_view_ = web_view.get();
  content::WebContents* wc = web_view_->GetWebContents();
  wc->SetDelegate(this);
  wc->SetPageBaseBackgroundColor(SK_ColorTRANSPARENT);
  content::WebContentsObserver::Observe(wc);
  web_view_->LoadInitialURL(GURL(kMdrOverlayUrl));
  ApplyTransparentBackground();

  SetContentsView(std::move(web_view));

  widget_ = std::make_unique<views::Widget>();
  views::Widget::InitParams params(
      views::Widget::InitParams::CLIENT_OWNS_WIDGET,
      views::Widget::InitParams::TYPE_WINDOW_FRAMELESS);
  params.delegate = this;
  params.parent = parent_widget->GetNativeView();
  params.opacity = views::Widget::InitParams::WindowOpacity::kTranslucent;
  params.bounds = parent_widget->GetClientAreaBoundsInScreen();
  params.name = "MdrCommandPaletteOverlay";
  widget_->Init(std::move(params));
  widget_->AddObserver(this);
  widget_->Show();
  web_view_->RequestFocus();
}

MdrCommandPaletteOverlay::~MdrCommandPaletteOverlay() {
  content::WebContentsObserver::Observe(nullptr);
  if (widget_) {
    widget_->RemoveObserver(this);
  }
  if (web_view_ && web_view_->GetWebContents()) {
    web_view_->GetWebContents()->SetDelegate(nullptr);
  }
  web_view_ = nullptr;
  widget_.reset();
}

void MdrCommandPaletteOverlay::ApplyTransparentBackground() {
  if (!web_view_ || !web_view_->GetWebContents()) {
    return;
  }
  web_view_->GetWebContents()->SetPageBaseBackgroundColor(SK_ColorTRANSPARENT);
  if (content::RenderWidgetHostView* rwhv =
          web_view_->GetWebContents()->GetRenderWidgetHostView()) {
    rwhv->SetBackgroundColor(SK_ColorTRANSPARENT);
  }
}

void MdrCommandPaletteOverlay::RenderViewReady() {
  ApplyTransparentBackground();
}

void MdrCommandPaletteOverlay::OnWidgetActivationChanged(views::Widget* widget,
                                                         bool active) {
  if (widget == widget_.get() && !active) {
    // Defer closing to avoid destroying the Widget inside its own activation
    // callback stack.
    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
        FROM_HERE, base::BindOnce(&MdrCommandPaletteOverlay::CloseActive));
  }
}

bool MdrCommandPaletteOverlay::HandleKeyboardEvent(
    content::WebContents* /*source*/,
    const input::NativeWebKeyboardEvent& event) {
  if (event.GetType() == blink::WebInputEvent::Type::kRawKeyDown &&
      event.windows_key_code == ui::VKEY_ESCAPE) {
    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
        FROM_HERE, base::BindOnce(&MdrCommandPaletteOverlay::CloseActive));
    return true;
  }
  return false;
}

void MdrCommandPaletteOverlay::CloseContents(content::WebContents* /*source*/) {
  base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
      FROM_HERE, base::BindOnce(&MdrCommandPaletteOverlay::CloseActive));
}

}  // namespace mdr
