// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/ui/mdr_hub_bubble.h"

#include <algorithm>
#include <memory>
#include <utility>

#include "base/functional/bind.h"
#include "base/memory/ptr_util.h"
#include "base/no_destructor.h"
#include "base/task/sequenced_task_runner.h"
#include "base/time/time.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/mdr_shell_delegate.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_tabstrip.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "components/input/native_web_keyboard_event.h"
#include "content/public/browser/page_navigator.h"
#include "content/public/browser/web_contents.h"
#include "ui/base/metadata/metadata_header_macros.h"
#include "ui/base/metadata/metadata_impl_macros.h"
#include "ui/base/mojom/dialog_button.mojom.h"
#include "ui/display/display.h"
#include "ui/display/screen.h"
#include "ui/events/keycodes/keyboard_codes.h"
#include "ui/gfx/geometry/insets.h"
#include "ui/gfx/geometry/rect.h"
#include "ui/gfx/geometry/rounded_corners_f.h"
#include "ui/gfx/geometry/size.h"
#include "ui/views/animation/ink_drop.h"
#include "ui/views/animation/ink_drop_host.h"
#include "ui/views/animation/ink_drop_state.h"
#include "ui/views/bubble/bubble_anchor.h"
#include "ui/views/bubble/bubble_border.h"
#include "ui/views/controls/button/button.h"
#include "ui/views/controls/webview/webview.h"
#include "ui/views/layout/fill_layout.h"
#include "ui/views/view.h"
#include "url/gurl.h"

namespace mdr {

namespace {

constexpr char kMdrHubUrl[] = "mdr://overlay/?mode=hub";
constexpr int kHubMinWidth = 356;
constexpr int kHubMaxWidth = 376;
constexpr int kHubMinHeight = 220;
// Kept free below the panel.
constexpr int kHubScreenMargin = 24;
constexpr int kHubInitialHeight = 400;
constexpr int kHubCornerRadius = 20;

std::unique_ptr<MdrHubBubble>& ActiveHubStorage() {
  static base::NoDestructor<std::unique_ptr<MdrHubBubble>> instance;
  return *instance;
}

// Tracks when the bubble closed due to focus loss (e.g. clicking the anchor
// toolbar button on mousedown) so the immediately following mouseup Toggle()
// closes the hub instead of bouncing it right back open.
base::TimeTicks& LastDeactivatedCloseTime() {
  static base::TimeTicks ts;
  return ts;
}

// Wrapper view forwarding WebView preferred size changes directly to
// BubbleDialogDelegate::SizeToContents() so variant drawers smoothly resize
// the bubble height.
class HubContentsContainerView : public views::View {
  METADATA_HEADER(HubContentsContainerView, views::View)

 public:
  explicit HubContentsContainerView(views::BubbleDialogDelegate* bubble)
      : bubble_(bubble) {
    SetLayoutManager(std::make_unique<views::FillLayout>());
  }
  ~HubContentsContainerView() override = default;

  void ChildPreferredSizeChanged(views::View* /*child*/) override {
    if (bubble_ && bubble_->GetWidget() && !bubble_->GetWidget()->IsClosed()) {
      bubble_->SizeToContents();
    }
  }

  void PreferredSizeChanged() override {
    views::View::PreferredSizeChanged();
    if (bubble_ && bubble_->GetWidget() && !bubble_->GetWidget()->IsClosed()) {
      bubble_->SizeToContents();
    }
  }

 private:
  raw_ptr<views::BubbleDialogDelegate> bubble_;
};

BEGIN_METADATA(HubContentsContainerView)
END_METADATA

}  // namespace

// static
bool MdrHubBubble::IsOpen() {
  auto& active = ActiveHubStorage();
  return active && active->widget_ && !active->widget_->IsClosed();
}

// static
void MdrHubBubble::CloseActive() {
  ActiveHubStorage().reset();
}

// static
void MdrHubBubble::Toggle(BrowserWindowInterface* browser,
                          views::View* anchor_view) {
  if (IsOpen()) {
    CloseActive();
    return;
  }
  if (!browser || !anchor_view || !anchor_view->GetWidget()) {
    return;
  }
  const base::TimeDelta since_deactivated =
      base::TimeTicks::Now() - LastDeactivatedCloseTime();
  if (since_deactivated >= base::TimeDelta() &&
      since_deactivated < base::Milliseconds(250)) {
    LastDeactivatedCloseTime() = base::TimeTicks();
    return;
  }

  CloseActive();
  auto bubble = base::WrapUnique(new MdrHubBubble(browser, anchor_view));
  MdrHubBubble* raw_bubble = bubble.get();
  ActiveHubStorage() = std::move(bubble);
  raw_bubble->widget_ = views::BubbleDialogDelegate::CreateBubble(
      raw_bubble, base::BindOnce([](views::Widget::ClosedReason reason) {
        if (reason == views::Widget::ClosedReason::kLostFocus ||
            reason == views::Widget::ClosedReason::kUnspecified) {
          LastDeactivatedCloseTime() = base::TimeTicks::Now();
        }
        if (auto& active = ActiveHubStorage()) {
          active->ResetAnchorInkDrop();
        }
        base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
            FROM_HERE, base::BindOnce(&MdrHubBubble::CloseActive));
      }));
  if (raw_bubble->widget_) {
    if (raw_bubble->web_view_ && raw_bubble->web_view_->holder()) {
      raw_bubble->web_view_->holder()->SetNativeViewCornerRadii(
          gfx::RoundedCornersF(raw_bubble->GetCornerRadius()));
    }
    raw_bubble->widget_->Show();
    if (raw_bubble->web_view_) {
      raw_bubble->web_view_->RequestFocus();
    }
    raw_bubble->NotifyAnchorRepaint();
  }
}

MdrHubBubble::MdrHubBubble(BrowserWindowInterface* browser,
                           views::View* anchor_view)
    : views::BubbleDialogDelegate(views::BubbleAnchor(anchor_view),
                                  views::BubbleBorder::TOP_RIGHT,
                                  views::BubbleBorder::DIALOG_SHADOW,
                                  /*autosize=*/true),
      browser_(browser) {
  anchor_tracker_.SetView(anchor_view);

  SetButtons(static_cast<int>(ui::mojom::DialogButton::kNone));
  SetShowTitle(false);
  SetShowCloseButton(false);
  set_margins(gfx::Insets());
  set_corner_radius(kHubCornerRadius);
  set_close_on_deactivate(true);
  set_highlight_button_when_shown(false);

  auto container = std::make_unique<HubContentsContainerView>(this);
  auto web_view = std::make_unique<views::WebView>(browser_->GetProfile());
  web_view->SetPreferredSize(gfx::Size(kHubMinWidth, kHubInitialHeight));
  web_view->EnableSizingFromWebContents(
      gfx::Size(kHubMinWidth, kHubMinHeight),
      gfx::Size(kHubMaxWidth, GetMaxHeight()));

  web_view_ = container->AddChildView(std::move(web_view));
  if (content::WebContents* wc = web_view_->GetWebContents()) {
    wc->SetDelegate(this);
  }
  web_view_->LoadInitialURL(GURL(kMdrHubUrl));

  SetContentsView(std::move(container));
}

MdrHubBubble::~MdrHubBubble() {
  if (web_view_ && web_view_->GetWebContents()) {
    web_view_->GetWebContents()->SetDelegate(nullptr);
  }
  web_view_ = nullptr;
  widget_.reset();
  ResetAnchorInkDrop();
}

int MdrHubBubble::GetMaxHeight() {
  // The user can add any number of tiles. Use the screen, then scroll.
  const views::View* anchor = anchor_tracker_.view();
  if (!anchor || !anchor->GetWidget()) {
    return kHubInitialHeight;
  }
  const gfx::Rect bounds = anchor->GetBoundsInScreen();
  const int available =
      display::Screen::Get()->GetDisplayMatching(bounds).work_area().bottom() -
      bounds.bottom() - kHubScreenMargin;
  return std::max(available, kHubInitialHeight);
}

void MdrHubBubble::NotifyAnchorRepaint() {
  if (views::View* anchor = anchor_tracker_.view()) {
    anchor->SchedulePaint();
  }
}

void MdrHubBubble::ResetAnchorInkDrop() {
  if (views::View* anchor = anchor_tracker_.view()) {
    if (views::InkDropHost* host = views::InkDrop::Get(anchor)) {
      if (views::InkDrop* ink_drop = host->GetInkDrop()) {
        ink_drop->SetHovered(false);
        ink_drop->SetFocused(false);
        ink_drop->AnimateToState(views::InkDropState::HIDDEN);
      }
    }
    if (views::Button* button = views::Button::AsButton(anchor)) {
      button->SetState(views::Button::STATE_NORMAL);
    }
    anchor->SchedulePaint();
  }
}

void MdrHubBubble::ResizeDueToAutoResize(content::WebContents* source,
                                         const gfx::Size& new_size) {
  if (!web_view_ || source != web_view_->GetWebContents()) {
    return;
  }
  const gfx::Size clamped(
      std::clamp(new_size.width(), kHubMinWidth, kHubMaxWidth),
      std::clamp(new_size.height(), kHubMinHeight, GetMaxHeight()));
  web_view_->SetPreferredSize(clamped);
  if (GetWidget() && !GetWidget()->IsClosed()) {
    SizeToContents();
  }
}

bool MdrHubBubble::HandleKeyboardEvent(
    content::WebContents* /*source*/,
    const input::NativeWebKeyboardEvent& event) {
  if (event.GetType() == blink::WebInputEvent::Type::kRawKeyDown &&
      event.windows_key_code == ui::VKEY_ESCAPE) {
    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
        FROM_HERE, base::BindOnce(&MdrHubBubble::CloseActive));
    return true;
  }
  return false;
}

void MdrHubBubble::CloseContents(content::WebContents* /*source*/) {
  base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
      FROM_HERE, base::BindOnce(&MdrHubBubble::CloseActive));
}

bool MdrHubBubble::HandleContextMenu(
    content::RenderFrameHost& /*render_frame_host*/,
    const content::ContextMenuParams& /*params*/) {
  return true;
}

content::WebContents* MdrHubBubble::OpenURLFromTab(
    content::WebContents* /*source*/,
    const content::OpenURLParams& params,
    base::OnceCallback<void(content::NavigationHandle&)>
        navigation_handle_callback) {
  if (browser_ && params.url.is_valid()) {
    bool handled = false;
    if (Profile* profile = browser_->GetProfile()) {
      if (MdrCoreService* core = MdrCoreServiceFactory::GetForProfile(profile);
          core && core->shell_delegate()) {
        handled = core->shell_delegate()->OpenUrlSmart(profile, params.url,
                                                       /*foreground=*/true);
      }
    }
    if (!handled) {
      chrome::AddTabAt(browser_, params.url, /*index=*/-1, /*foreground=*/true);
    }
    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
        FROM_HERE, base::BindOnce(&MdrHubBubble::CloseActive));
  }
  return nullptr;
}

}  // namespace mdr
