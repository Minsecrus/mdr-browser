// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/ui/mdr_glance_overlay.h"

#include <algorithm>
#include <utility>

#include "base/functional/bind.h"
#include "base/memory/ptr_util.h"
#include "base/no_destructor.h"
#include "base/task/sequenced_task_runner.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "chrome/browser/ui/tabs/tab_enums.h"
#include "components/input/native_web_keyboard_event.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/web_contents.h"
#include "third_party/skia/include/core/SkColor.h"
#include "ui/base/accelerators/accelerator.h"
#include "ui/base/page_transition_types.h"
#include "ui/color/color_id.h"
#include "ui/compositor/layer.h"
#include "ui/events/event.h"
#include "ui/events/keycodes/keyboard_codes.h"
#include "ui/gfx/geometry/insets.h"
#include "ui/gfx/geometry/rect.h"
#include "ui/gfx/geometry/rounded_corners_f.h"
#include "ui/views/background.h"
#include "ui/views/border.h"
#include "ui/views/controls/button/label_button.h"
#include "ui/views/controls/highlight_path_generator.h"
#include "ui/views/controls/webview/webview.h"
#include "ui/views/layout/box_layout.h"
#include "ui/views/layout/fill_layout.h"
#include "ui/views/view.h"

namespace mdr {

namespace {

constexpr float kGlanceCornerRadius = 20.0f;

std::unique_ptr<MdrGlanceOverlay>& ActiveGlanceStorage() {
  static base::NoDestructor<std::unique_ptr<MdrGlanceOverlay>> instance;
  return *instance;
}

// Translucent dimmed backdrop scrim that closes Glance when clicked outside
// the floating preview card and handles Esc.
class GlanceScrimContainer : public views::View {
 public:
  GlanceScrimContainer(base::RepeatingClosure on_close,
                       std::unique_ptr<views::View> card)
      : on_close_(std::move(on_close)) {
    SetBackground(
        views::CreateSolidBackground(SkColorSetARGB(0x88, 0x0B, 0x0E, 0x14)));
    card_ = AddChildView(std::move(card));
    AddAccelerator(ui::Accelerator(ui::VKEY_ESCAPE, ui::EF_NONE));
  }

  void Layout(PassKey) override {
    const gfx::Rect bounds = GetLocalBounds();
    const int card_w = std::max(420, static_cast<int>(bounds.width() * 0.80));
    const int card_h = std::max(360, static_cast<int>(bounds.height() * 0.85));
    const int x = (bounds.width() - card_w) / 2;
    const int y = (bounds.height() - card_h) / 2;
    if (card_) {
      card_->SetBounds(x, y, card_w, card_h);
    }
  }

  bool OnMousePressed(const ui::MouseEvent& event) override {
    if (card_ && !card_->bounds().Contains(event.location())) {
      on_close_.Run();
      return true;
    }
    return views::View::OnMousePressed(event);
  }

  bool AcceleratorPressed(const ui::Accelerator& accelerator) override {
    if (accelerator.key_code() == ui::VKEY_ESCAPE) {
      on_close_.Run();
      return true;
    }
    return views::View::AcceleratorPressed(accelerator);
  }

 private:
  base::RepeatingClosure on_close_;
  raw_ptr<views::View> card_ = nullptr;
};

// Rounded floating card holding the WebView plus minimal top-right actions.
class GlanceCardView : public views::View {
 public:
  GlanceCardView(std::unique_ptr<views::WebView> web_view,
                 base::RepeatingClosure on_expand,
                 base::RepeatingClosure on_close) {
    SetPaintToLayer();
    layer()->SetFillsBoundsOpaquely(false);
    layer()->SetRoundedCornerRadius(gfx::RoundedCornersF(kGlanceCornerRadius));
    layer()->SetIsFastRoundedCorner(true);
    SetBackground(views::CreateRoundedRectBackground(ui::kColorSysSurface,
                                                     kGlanceCornerRadius));
    SetBorder(views::CreateRoundedRectBorder(
        1, kGlanceCornerRadius, ui::kColorSysDivider));

    web_view_ = AddChildView(std::move(web_view));

    auto controls = std::make_unique<views::View>();
    controls->SetPaintToLayer();
    controls->layer()->SetFillsBoundsOpaquely(false);
    auto* layout = controls->SetLayoutManager(std::make_unique<views::BoxLayout>(
        views::BoxLayout::Orientation::kHorizontal, gfx::Insets(4), 6));
    layout->set_cross_axis_alignment(
        views::BoxLayout::CrossAxisAlignment::kCenter);

    auto make_chip = [](base::RepeatingClosure cb, const std::u16string& label,
                        const std::u16string& tooltip) {
      auto btn = std::make_unique<views::LabelButton>(std::move(cb), label);
      btn->SetTooltipText(tooltip);
      btn->SetMinSize(gfx::Size(28, 28));
      btn->SetHorizontalAlignment(gfx::ALIGN_CENTER);
      btn->SetBorder(views::CreateEmptyBorder(gfx::Insets::VH(0, 8)));
      btn->SetBackground(views::CreateRoundedRectBackground(
          ui::kColorSysSurfaceContainerHigh, 14.0f));
      btn->SetEnabledTextColors(ui::kColorSysOnSurface);
      views::InstallRoundRectHighlightPathGenerator(btn.get(), gfx::Insets(),
                                                    14.0f);
      return btn;
    };

    controls->AddChildView(
        make_chip(std::move(on_expand), u"\x2197", u"在新标签页打开"));
    controls->AddChildView(
        make_chip(std::move(on_close), u"\x2715", u"关闭"));
    controls_ = AddChildView(std::move(controls));
  }

  void Layout(PassKey) override {
    const gfx::Rect contents = GetContentsBounds();
    if (web_view_) {
      web_view_->SetBoundsRect(contents);
    }
    if (controls_) {
      const gfx::Size pref = controls_->GetPreferredSize();
      controls_->SetBounds(contents.right() - pref.width() - 10,
                           contents.y() + 10, pref.width(), pref.height());
    }
  }

 private:
  raw_ptr<views::WebView> web_view_ = nullptr;
  raw_ptr<views::View> controls_ = nullptr;
};

}  // namespace

// static
void MdrGlanceOverlay::Show(BrowserWindowInterface* browser,
                            views::Widget* parent_widget,
                            const GURL& url) {
  if (!browser || !parent_widget || !url.is_valid()) {
    return;
  }
  CloseActive();
  ActiveGlanceStorage() = base::WrapUnique(
      new MdrGlanceOverlay(browser, parent_widget, url));
}

// static
void MdrGlanceOverlay::CloseActive() {
  ActiveGlanceStorage().reset();
}

MdrGlanceOverlay::MdrGlanceOverlay(BrowserWindowInterface* browser,
                                   views::Widget* parent_widget,
                                   const GURL& url)
    : browser_(browser) {
  SetCanResize(false);
  SetHasWindowSizeControls(false);
  BuildUi(parent_widget, url);
}

MdrGlanceOverlay::~MdrGlanceOverlay() {
  if (web_view_) {
    web_view_->SetWebContents(nullptr);
    web_view_ = nullptr;
  }
  if (web_contents_) {
    web_contents_->SetDelegate(nullptr);
    web_contents_.reset();
  }
  widget_.reset();
}

void MdrGlanceOverlay::BuildUi(views::Widget* parent_widget, const GURL& url) {
  Profile* profile = browser_->GetProfile();
  content::WebContents::CreateParams create_params(profile);
  web_contents_ = content::WebContents::Create(create_params);
  web_contents_->SetDelegate(this);

  content::NavigationController::LoadURLParams load_params(url);
  load_params.transition_type = ui::PAGE_TRANSITION_LINK;
  web_contents_->GetController().LoadURLWithParams(load_params);

  auto web_view = std::make_unique<views::WebView>(profile);
  web_view->SetWebContents(web_contents_.get());
  web_view_ = web_view.get();

  auto card = std::make_unique<GlanceCardView>(
      std::move(web_view),
      base::BindRepeating(&MdrGlanceOverlay::ExpandToTab,
                          base::Unretained(this)),
      base::BindRepeating(&MdrGlanceOverlay::CloseOverlay,
                          base::Unretained(this)));

  auto scrim = std::make_unique<GlanceScrimContainer>(
      base::BindRepeating(&MdrGlanceOverlay::CloseOverlay,
                          base::Unretained(this)),
      std::move(card));

  SetContentsView(std::move(scrim));

  widget_ = std::make_unique<views::Widget>();
  views::Widget::InitParams params(
      views::Widget::InitParams::CLIENT_OWNS_WIDGET,
      views::Widget::InitParams::TYPE_WINDOW_FRAMELESS);
  params.delegate = this;
  params.parent = parent_widget->GetNativeView();
  params.opacity = views::Widget::InitParams::WindowOpacity::kTranslucent;
  params.bounds = parent_widget->GetClientAreaBoundsInScreen();
  params.name = "MdrGlanceOverlay";
  widget_->Init(std::move(params));
  widget_->Show();
  if (web_view_) {
    web_view_->RequestFocus();
  }
}

void MdrGlanceOverlay::ExpandToTab() {
  if (!browser_ || !web_contents_) {
    CloseOverlay();
    return;
  }
  if (web_view_) {
    web_view_->SetWebContents(nullptr);
  }
  web_contents_->SetDelegate(nullptr);
  if (TabStripModel* model = browser_->GetTabStripModel()) {
    model->AddWebContents(std::move(web_contents_), /*index=*/-1,
                          ui::PAGE_TRANSITION_LINK, AddTabTypes::ADD_ACTIVE);
  }
  CloseOverlay();
}

void MdrGlanceOverlay::CloseOverlay() {
  base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
      FROM_HERE, base::BindOnce(&MdrGlanceOverlay::CloseActive));
}

bool MdrGlanceOverlay::HandleKeyboardEvent(
    content::WebContents* /*source*/,
    const input::NativeWebKeyboardEvent& event) {
  if (event.GetType() == blink::WebInputEvent::Type::kRawKeyDown &&
      event.windows_key_code == ui::VKEY_ESCAPE) {
    CloseOverlay();
    return true;
  }
  return false;
}

void MdrGlanceOverlay::CloseContents(content::WebContents* /*source*/) {
  CloseOverlay();
}

}  // namespace mdr
