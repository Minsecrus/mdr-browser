// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/ui/mdr_win11_shell.h"

#include <algorithm>
#include <utility>

#include "base/functional/bind.h"
#include "base/strings/stringprintf.h"
#include "base/task/sequenced_task_runner.h"
#include "base/time/time.h"
#include "build/build_config.h"
#include "cc/paint/paint_flags.h"
#include "chrome/app/chrome_command_ids.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/mdr_prefs.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/color/chrome_color_id.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "chrome/browser/ui/tabs/vertical_tab_strip_state_controller.h"
#include "chrome/browser/ui/views/frame/browser_view.h"
#include "chrome/browser/ui/views/frame/contents_container_view.h"
#include "chrome/browser/ui/views/frame/multi_contents_view.h"
#include "chrome/browser/ui/views/frame/top_container_view.h"
#include "chrome/browser/ui/views/toolbar/toolbar_view.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "components/prefs/pref_service.h"
#include "content/public/browser/navigation_handle.h"
#include "content/public/browser/web_contents.h"
#include "third_party/skia/include/core/SkPathBuilder.h"
#include "third_party/skia/include/core/SkRRect.h"
#include "ui/base/metadata/metadata_header_macros.h"
#include "ui/base/metadata/metadata_impl_macros.h"
#include "ui/color/color_id.h"
#include "ui/color/color_provider.h"
#include "ui/compositor/layer.h"
#include "ui/compositor/layer_animator.h"
#include "ui/compositor/scoped_layer_animation_settings.h"
#include "ui/events/event.h"
#include "ui/events/types/event_type.h"
#include "ui/gfx/animation/animation.h"
#include "ui/gfx/animation/tween.h"
#include "ui/gfx/canvas.h"
#include "ui/gfx/color_utils.h"
#include "ui/gfx/geometry/insets.h"
#include "ui/gfx/geometry/point.h"
#include "ui/gfx/geometry/rounded_corners_f.h"
#include "ui/gfx/geometry/skia_conversions.h"
#include "ui/gfx/geometry/transform.h"
#include "ui/menus/simple_menu_model.h"
#include "ui/native_theme/native_theme.h"
#include "ui/views/background.h"
#include "ui/views/border.h"
#include "ui/views/event_monitor.h"
#include "ui/views/view.h"
#include "ui/views/widget/widget.h"

#if BUILDFLAG(IS_WIN)
#include <dwmapi.h>
#include <windows.h>

#include "base/win/windows_version.h"
#include "ui/views/win/hwnd_util.h"
#endif

namespace mdr {

namespace {

// Compact mode interaction thresholds (DIPs & timings aligned to ui-style.md).
constexpr int kCompactTopEdgeHotzoneDip = 10;
constexpr int kCompactRevealKeepMarginDip = 14;
constexpr base::TimeDelta kCompactCollapseGraceDelay = base::Milliseconds(360);
constexpr base::TimeDelta kCompactEnterDuration = base::Milliseconds(200);
constexpr float kCompactToolbarSlideOffsetPx = 16.0f;

// Rounded card viewport styling (Material 3 subtle framing with Skia AA).
constexpr float kRoundedViewportRadiusDip = 10.0f;
constexpr gfx::Insets kRoundedViewportInsets = gfx::Insets::TLBR(2, 6, 6, 6);

// Frosted glass Viz shader preset ID (matches mdr_kernel_bridge.cc).
constexpr int kFrostedGlassShaderPresetId = 3;

bool IsUnifiedHomeUrl(const GURL& url) {
  if (!url.is_valid()) {
    return false;
  }
  // Fuse all built-in mdr:// and lab:// surfaces (Home, Reader/PDF, Sync,
  // Settings, etc.) edge-to-edge with the top chrome without inner card gaps.
  if (url.SchemeIs(kMdrScheme) || url.SchemeIs(kLabScheme)) {
    return true;
  }
  if (url.SchemeIs("chrome") && url.host() == "newtab") {
    return true;
  }
  return false;
}

// Layer-backed transparent overlay composited above WebContents inside
// MultiContentsView. Paints smooth Skia analytic anti-aliased rounded corners
// in kColorToolbar + a subtle 1px AA hairline border, replacing Chromium's
// fast non-anti-aliased DirectComposition native corner clip.
class MdrViewportCornerOverlay : public views::View {
  METADATA_HEADER(MdrViewportCornerOverlay, views::View)

 public:
  MdrViewportCornerOverlay() {
    SetPaintToLayer();
    layer()->SetFillsBoundsOpaquely(false);
    SetCanProcessEventsWithinSubtree(false);
    SetVisible(false);
  }
  MdrViewportCornerOverlay(const MdrViewportCornerOverlay&) = delete;
  MdrViewportCornerOverlay& operator=(const MdrViewportCornerOverlay&) = delete;
  ~MdrViewportCornerOverlay() override = default;

  void Configure(bool visible, float radius, const gfx::Insets& insets) {
    const bool changed =
        (GetVisible() != visible) || (radius_ != radius) || (insets_ != insets);
    radius_ = radius;
    insets_ = insets;
    SetVisible(visible);
    if (changed && visible) {
      SchedulePaint();
    }
  }

  void OnThemeChanged() override {
    views::View::OnThemeChanged();
    if (GetVisible()) {
      SchedulePaint();
    }
  }

  void OnPaint(gfx::Canvas* canvas) override {
    const ui::ColorProvider* cp = GetColorProvider();
    if (!cp || radius_ <= 0.0f) {
      return;
    }
    const gfx::Rect local = GetLocalBounds();
    if (local.IsEmpty()) {
      return;
    }

    gfx::RectF inner_rect(local);
    inner_rect.Inset(gfx::InsetsF(insets_));
    if (inner_rect.IsEmpty()) {
      return;
    }

    // Outset outer mask by 1 DIP so fractional scale factors (125% / 150%)
    // never leave a sub-pixel seam along container edges.
    gfx::RectF outer_rect(local);
    outer_rect.Outset(1.0f);

    const SkRRect inner_rrect =
        SkRRect::MakeRectXY(gfx::RectFToSkRect(inner_rect), radius_, radius_);

    // 1. Paint smooth Skia analytic anti-aliased outer gutter + corner spandrels
    //    directly over live WebContents corners.
    SkPathBuilder mask_path;
    mask_path.setFillType(SkPathFillType::kEvenOdd);
    mask_path.addRect(gfx::RectFToSkRect(outer_rect));
    mask_path.addRRect(inner_rrect);

    cc::PaintFlags fill_flags;
    fill_flags.setStyle(cc::PaintFlags::kFill_Style);
    fill_flags.setAntiAlias(true);
    fill_flags.setColor(cp->GetColor(kColorToolbar));
    canvas->DrawPath(mask_path.detach(), fill_flags);

    // 2. Refined 1px anti-aliased inner hairline stroke so light web pages on a
    //    light toolbar maintain a soft, crisp card boundary.
    gfx::RectF stroke_rect = inner_rect;
    stroke_rect.Inset(0.5f);
    const float stroke_radius = std::max(0.0f, radius_ - 0.5f);
    cc::PaintFlags stroke_flags;
    stroke_flags.setStyle(cc::PaintFlags::kStroke_Style);
    stroke_flags.setStrokeWidth(1.0f);
    stroke_flags.setAntiAlias(true);
    const SkColor sep = cp->GetColor(kColorToolbarContentAreaSeparator);
    stroke_flags.setColor(
        SkColorSetA(sep, static_cast<U8CPU>(SkColorGetA(sep) * 0.16f)));
    canvas->DrawRoundRect(stroke_rect, stroke_radius, stroke_flags);
  }

 private:
  float radius_ = kRoundedViewportRadiusDip;
  gfx::Insets insets_ = kRoundedViewportInsets;
};

BEGIN_METADATA(MdrViewportCornerOverlay)
END_METADATA

std::optional<bool> FindShellOrTopBool(const base::DictValue& root,
                                       const base::DictValue* shell,
                                       const char* key) {
  if (shell) {
    if (auto v = shell->FindBool(key)) {
      return v;
    }
  }
  return root.FindBool(key);
}

const std::string* FindShellOrTopString(const base::DictValue& root,
                                        const base::DictValue* shell,
                                        const char* key) {
  if (shell) {
    if (const std::string* v = shell->FindString(key)) {
      return v;
    }
  }
  return root.FindString(key);
}

}  // namespace

// ============================================================================
// CompactModeController
// ============================================================================

CompactModeController::CompactModeController(BrowserWindowInterface* browser)
    : browser_(browser) {}

CompactModeController::~CompactModeController() {
  DetachObservers();
  ResetTopContainerLayer();
}

BrowserView* CompactModeController::GetBrowserView() const {
  return browser_ ? BrowserView::GetBrowserViewForBrowser(browser_) : nullptr;
}

bool CompactModeController::IsFullscreen() const {
  BrowserView* bv = GetBrowserView();
  return bv && bv->IsFullscreen();
}

bool CompactModeController::IsToolbarOrOmniboxFocused() const {
  BrowserView* bv = GetBrowserView();
  if (!bv || !bv->GetFocusManager()) {
    return false;
  }
  views::View* focused = bv->GetFocusManager()->GetFocusedView();
  if (!focused) {
    return false;
  }
  if (bv->top_container() && bv->top_container()->Contains(focused)) {
    return true;
  }
  return false;
}

void CompactModeController::SetEnabled(bool enabled) {
  if (enabled_ == enabled) {
    return;
  }
  enabled_ = enabled;
  collapse_timer_.Stop();

  auto* vts =
      browser_ ? tabs::VerticalTabStripStateController::From(browser_)
               : nullptr;

  if (enabled_) {
    AttachObservers();
    // Auto-collapse vertical tab strip with native expand-on-hover so hovering
    // the leading edge smoothly reveals tabs without manual toggle clicks.
    if (vts && vts->ShouldDisplayVerticalTabs()) {
      saved_vts_collapsed_ = vts->IsCollapsed();
      saved_vts_expand_on_hover_ = vts->IsExpandOnHoverEnabled();
      vts->SetExpandOnHoverEnabled(true);
      if (!vts->IsCollapsed()) {
        vts->RequestCollapse(true);
      }
    }
    const bool keep_open = IsToolbarOrOmniboxFocused();
    SetToolbarRevealed(keep_open, /*animate=*/false);
  } else {
    DetachObservers();
    ResetTopContainerLayer();
    top_revealed_ = true;

    if (vts && vts->ShouldDisplayVerticalTabs()) {
      if (saved_vts_expand_on_hover_.has_value()) {
        vts->SetExpandOnHoverEnabled(*saved_vts_expand_on_hover_);
      }
      if (saved_vts_collapsed_.has_value() &&
          vts->IsCollapsed() != *saved_vts_collapsed_) {
        vts->RequestCollapse(*saved_vts_collapsed_);
      }
    }
    saved_vts_collapsed_.reset();
    saved_vts_expand_on_hover_.reset();

    if (BrowserView* bv = GetBrowserView()) {
      bv->InvalidateLayout();
    }
  }
}

bool CompactModeController::ShouldHideToolbar() const {
  return enabled_ && !top_revealed_ && !IsFullscreen();
}

void CompactModeController::RevealToolbarForOmniboxFocus() {
  if (!enabled_) {
    return;
  }
  collapse_timer_.Stop();
  SetToolbarRevealed(true, /*animate=*/true);
}

void CompactModeController::OnFullscreenStateChanged() {
  if (!enabled_) {
    return;
  }
  collapse_timer_.Stop();
  if (IsFullscreen()) {
    ResetTopContainerLayer();
    top_revealed_ = false;
  } else {
    SetToolbarRevealed(IsToolbarOrOmniboxFocused(), /*animate=*/false);
  }
}

void CompactModeController::AttachObservers() {
  BrowserView* bv = GetBrowserView();
  if (!bv) {
    return;
  }
  views::Widget* widget = bv->GetWidget();
  if (!widget || widget->IsClosed()) {
    return;
  }

  if (!widget_observation_.IsObservingSource(widget)) {
    widget_observation_.Reset();
    widget_observation_.Observe(widget);
  }

  if (views::FocusManager* fm = bv->GetFocusManager();
      fm && observed_focus_manager_ != fm) {
    if (observed_focus_manager_) {
      observed_focus_manager_->RemoveFocusChangeListener(this);
    }
    observed_focus_manager_ = fm;
    observed_focus_manager_->AddFocusChangeListener(this);
  }

  if (!event_monitor_ && widget->GetNativeWindow()) {
    event_monitor_ = views::EventMonitor::CreateWindowMonitor(
        this, widget->GetNativeWindow(),
        {ui::EventType::kMouseMoved, ui::EventType::kMouseExited});
  }
}

void CompactModeController::DetachObservers() {
  collapse_timer_.Stop();
  event_monitor_.reset();
  if (observed_focus_manager_) {
    observed_focus_manager_->RemoveFocusChangeListener(this);
    observed_focus_manager_ = nullptr;
  }
  widget_observation_.Reset();
}

void CompactModeController::OnEvent(const ui::Event& event) {
  if (!enabled_ || IsFullscreen()) {
    return;
  }
  BrowserView* bv = GetBrowserView();
  if (!bv || !bv->GetWidget() || bv->GetWidget()->IsClosed()) {
    return;
  }

  if (event.type() == ui::EventType::kMouseExited) {
    ScheduleCollapseIfUnfocused();
    return;
  }

  if (event.type() != ui::EventType::kMouseMoved || !event.IsLocatedEvent()) {
    return;
  }

  // EventObserver delivers located event root_location in screen coordinates.
  gfx::Point pt = event.AsLocatedEvent()->root_location();
  views::View::ConvertPointFromScreen(bv, &pt);

  // Ignore events outside horizontal window bounds.
  if (pt.x() < 0 || pt.x() > bv->width()) {
    return;
  }

  if (!top_revealed_) {
    if (pt.y() >= 0 && pt.y() <= kCompactTopEdgeHotzoneDip) {
      collapse_timer_.Stop();
      SetToolbarRevealed(true, /*animate=*/true);
    }
    return;
  }

  // Toolbar is currently revealed: keep it open while pointer hovers over top
  // container (with a forgiving margin) or while omnibox/toolbar has focus.
  int reveal_bottom = 44;
  if (TopContainerView* top = bv->top_container()) {
    reveal_bottom = std::max(reveal_bottom, top->bounds().bottom());
  }
  if (pt.y() <= reveal_bottom + kCompactRevealKeepMarginDip) {
    collapse_timer_.Stop();
  } else {
    ScheduleCollapseIfUnfocused();
  }
}

void CompactModeController::OnWillChangeFocus(views::View* /*focused_before*/,
                                              views::View* /*focused_now*/) {}

void CompactModeController::OnDidChangeFocus(views::View* /*focused_before*/,
                                             views::View* focused_now) {
  if (!enabled_ || IsFullscreen()) {
    return;
  }
  BrowserView* bv = GetBrowserView();
  if (!bv) {
    return;
  }
  const bool in_top = focused_now && bv->top_container() &&
                      bv->top_container()->Contains(focused_now);
  if (in_top) {
    collapse_timer_.Stop();
    SetToolbarRevealed(true, /*animate=*/true);
  } else if (top_revealed_) {
    ScheduleCollapseIfUnfocused();
  }
}

void CompactModeController::OnFocusManagerDestroying(
    views::FocusManager* focus_manager) {
  if (observed_focus_manager_ == focus_manager) {
    observed_focus_manager_->RemoveFocusChangeListener(this);
    observed_focus_manager_ = nullptr;
  }
}

void CompactModeController::OnWidgetDestroying(views::Widget* /*widget*/) {
  DetachObservers();
}

void CompactModeController::SetToolbarRevealed(bool revealed, bool animate) {
  if (top_revealed_ == revealed) {
    return;
  }
  top_revealed_ = revealed;

  BrowserView* bv = GetBrowserView();
  if (!bv) {
    return;
  }

  if (top_revealed_) {
    if (ToolbarView* toolbar = bv->toolbar()) {
      toolbar->SetVisible(true);
    }
  }
  bv->InvalidateLayout();
  if (top_revealed_) {
    if (animate && !reduced_motion_ &&
        gfx::Animation::ShouldRenderRichAnimation()) {
      AnimateTopContainerEntrance();
    } else {
      ResetTopContainerLayer();
    }
  } else {
    ResetTopContainerLayer();
  }
}

void CompactModeController::ScheduleCollapseIfUnfocused() {
  if (!enabled_ || !top_revealed_ || IsToolbarOrOmniboxFocused()) {
    return;
  }
  if (!collapse_timer_.IsRunning()) {
    collapse_timer_.Start(FROM_HERE, kCompactCollapseGraceDelay, this,
                          &CompactModeController::OnCollapseTimerFired);
  }
}

void CompactModeController::OnCollapseTimerFired() {
  if (!enabled_ || !top_revealed_ || IsToolbarOrOmniboxFocused()) {
    return;
  }
  SetToolbarRevealed(false, /*animate=*/true);
}

void CompactModeController::AnimateTopContainerEntrance() {
  BrowserView* bv = GetBrowserView();
  TopContainerView* top = bv ? bv->top_container() : nullptr;
  if (!top) {
    return;
  }
  if (!top->layer()) {
    top->SetPaintToLayer();
    top->layer()->SetFillsBoundsOpaquely(false);
  }
  ui::Layer* layer = top->layer();
  if (!layer) {
    return;
  }

  layer->GetAnimator()->StopAnimating();
  layer->SetOpacity(0.0f);
  layer->SetTransform(
      gfx::Transform::MakeTranslation(0.0f, -kCompactToolbarSlideOffsetPx));

  // Material 3 Emphasized Decelerate: cubic-bezier(0.05, 0.7, 0.1, 1.0)
  ui::ScopedLayerAnimationSettings settings(layer->GetAnimator());
  settings.SetTransitionDuration(kCompactEnterDuration);
  settings.SetTweenType(gfx::Tween::ACCEL_5_70_DECEL_90);
  settings.SetPreemptionStrategy(
      ui::LayerAnimator::IMMEDIATELY_ANIMATE_TO_NEW_TARGET);
  layer->SetOpacity(1.0f);
  layer->SetTransform(gfx::Transform());
}

void CompactModeController::ResetTopContainerLayer() {
  BrowserView* bv = GetBrowserView();
  TopContainerView* top = bv ? bv->top_container() : nullptr;
  if (!top || !top->layer()) {
    return;
  }
  top->layer()->GetAnimator()->StopAnimating();
  top->layer()->SetOpacity(1.0f);
  top->layer()->SetTransform(gfx::Transform());
}

// ============================================================================
// MdrWin11Shell
// ============================================================================

DEFINE_USER_DATA(MdrWin11Shell);

MdrWin11Shell::ShellSettings::ShellSettings() = default;
MdrWin11Shell::ShellSettings::ShellSettings(const ShellSettings&) = default;
MdrWin11Shell::ShellSettings& MdrWin11Shell::ShellSettings::operator=(
    const ShellSettings&) = default;
MdrWin11Shell::ShellSettings::~ShellSettings() = default;

// static
MdrWin11Shell* MdrWin11Shell::From(BrowserWindowInterface* browser) {
  return browser ? Get(browser->GetUnownedUserDataHost()) : nullptr;
}

MdrWin11Shell::MdrWin11Shell(BrowserWindowInterface* browser)
    : browser_(browser),
      compact_mode_(std::make_unique<CompactModeController>(browser)),
      scoped_unowned_user_data_(browser->GetUnownedUserDataHost(), *this) {
  EnsureWidgetObserved();

  if (TabStripModel* model = browser_->GetTabStripModel()) {
    model->AddObserver(this);
    Observe(model->GetActiveWebContents());
  }

  Profile* profile = browser_->GetProfile();
  if (profile && profile->GetPrefs()) {
    ApplySettings(prefs::GetSettingsSnapshot(profile->GetPrefs()));
  }
  if (MdrCoreService* core = MdrCoreServiceFactory::GetForProfile(profile)) {
    core_event_sub_ = core->AddEventListener(base::BindRepeating(
        &MdrWin11Shell::OnCoreEvent, base::Unretained(this)));
  }
}

MdrWin11Shell::~MdrWin11Shell() {
  compact_mode_.reset();
  Observe(nullptr);
  shadow_overlay_observation_.Reset();
  widget_observation_.Reset();
  if (browser_ && browser_->GetTabStripModel()) {
    browser_->GetTabStripModel()->RemoveObserver(this);
  }
}

void MdrWin11Shell::OnCoreEvent(const std::string& channel,
                                const base::Value& payload) {
  if (channel == "settings:changed" && payload.is_dict()) {
    ApplySettings(payload.GetDict());
  } else if (channel == "shader:changed") {
    // Re-sync DWM Mica whenever Viz Frosted Glass shader turns on or off.
    ApplyMicaBackdrop();
  }
}

void MdrWin11Shell::EnsureWidgetObserved() {
  if (views::Widget* widget = GetBrowserWidget();
      widget && !widget_observation_.IsObservingSource(widget)) {
    widget_observation_.Reset();
    widget_observation_.Observe(widget);
  }
  if (BrowserView* bv = GetBrowserView()) {
    if (views::View* overlay = bv->main_shadow_overlay();
        overlay && !shadow_overlay_observation_.IsObservingSource(overlay)) {
      shadow_overlay_observation_.Reset();
      shadow_overlay_observation_.Observe(overlay);
    }
  }
}

bool MdrWin11Shell::IsActiveTabUnifiedHome() const {
  if (pending_home_navigation_.has_value()) {
    return *pending_home_navigation_;
  }
  content::WebContents* wc = web_contents();
  if (!wc && browser_ && browser_->GetTabStripModel()) {
    wc = browser_->GetTabStripModel()->GetActiveWebContents();
  }
  if (!wc) {
    return false;
  }
  const GURL& visible = wc->GetVisibleURL();
  if (visible.is_valid() && !visible.is_empty()) {
    return IsUnifiedHomeUrl(visible);
  }
  return IsUnifiedHomeUrl(wc->GetLastCommittedURL());
}

void MdrWin11Shell::BroadcastChromeColors() {
  Profile* profile = browser_ ? browser_->GetProfile() : nullptr;
  MdrCoreService* core =
      profile ? MdrCoreServiceFactory::GetForProfile(profile) : nullptr;
  views::Widget* widget = GetBrowserWidget();
  const ui::ColorProvider* cp = widget ? widget->GetColorProvider() : nullptr;
  if (!core || !cp) {
    return;
  }
  const SkColor toolbar = cp->GetColor(kColorToolbar);
  base::DictValue payload;
  payload.Set("toolbar",
              base::StringPrintf("#%02x%02x%02x", SkColorGetR(toolbar),
                                 SkColorGetG(toolbar), SkColorGetB(toolbar)));
  core->BroadcastEvent("theme:chromeColors", base::Value(std::move(payload)));
}

BrowserView* MdrWin11Shell::GetBrowserView() const {
  return browser_ ? BrowserView::GetBrowserViewForBrowser(browser_) : nullptr;
}

views::Widget* MdrWin11Shell::GetBrowserWidget() const {
  BrowserView* bv = GetBrowserView();
  if (!bv) {
    return nullptr;
  }
  views::Widget* widget = bv->GetWidget();
  return (widget && !widget->IsClosed()) ? widget : nullptr;
}

bool MdrWin11Shell::IsDarkModeActive() const {
  if (views::Widget* widget = GetBrowserWidget()) {
    if (const ui::ColorProvider* cp = widget->GetColorProvider()) {
      return color_utils::IsDark(cp->GetColor(ui::kColorSysSurface));
    }
    if (const ui::NativeTheme* nt = widget->GetNativeTheme()) {
      return nt->preferred_color_scheme() ==
             ui::NativeTheme::PreferredColorScheme::kDark;
    }
  }
  return ui::NativeTheme::GetInstanceForNativeUi()->preferred_color_scheme() ==
         ui::NativeTheme::PreferredColorScheme::kDark;
}

bool MdrWin11Shell::IsFrostedGlassShaderActive() const {
  Profile* profile = browser_ ? browser_->GetProfile() : nullptr;
  const PrefService* prefs = profile ? profile->GetPrefs() : nullptr;
  return prefs &&
         prefs->GetInteger(prefs::kMdrShaderPresetId) ==
             kFrostedGlassShaderPresetId;
}

void MdrWin11Shell::ApplySettings(const base::DictValue& settings_snapshot) {
  EnsureWidgetObserved();

  const base::DictValue* shell = settings_snapshot.FindDict("shell");
  if (const std::string* mica =
          FindShellOrTopString(settings_snapshot, shell, "micaMode")) {
    if (*mica == "mica" || *mica == "mica_alt" || *mica == "off") {
      settings_.mica_mode = *mica;
    }
  }
  if (auto rounded =
          FindShellOrTopBool(settings_snapshot, shell, "roundedViewport")) {
    settings_.rounded_viewport = *rounded;
  }
  if (auto overlay =
          FindShellOrTopBool(settings_snapshot, shell, "overlayScrollbar")) {
    settings_.overlay_scrollbar = *overlay;
  }
  if (auto compact =
          FindShellOrTopBool(settings_snapshot, shell, "compactMode")) {
    settings_.compact_mode = *compact;
  }
  if (auto declutter = FindShellOrTopBool(settings_snapshot, shell,
                                          "declutterContextMenu")) {
    settings_.declutter_context_menu = *declutter;
  }
  if (auto vtabs =
          FindShellOrTopBool(settings_snapshot, shell, "verticalTabs")) {
    settings_.vertical_tabs = *vtabs;
  }
  if (auto vtabs_hover = FindShellOrTopBool(settings_snapshot, shell,
                                            "verticalTabsExpandOnHover")) {
    settings_.vertical_tabs_expand_on_hover = *vtabs_hover;
  }
  if (const base::DictValue* theme = settings_snapshot.FindDict("theme")) {
    if (auto reduced = theme->FindBool("reducedMotion")) {
      settings_.reduced_motion = *reduced;
    }
  }

  ApplyMicaBackdrop();
  ApplyViewportFraming();
  ApplyOverlayScrollbarPreference(settings_.overlay_scrollbar);

  if (settings_.vertical_tabs.has_value()) {
    SetVerticalTabsEnabled(*settings_.vertical_tabs);
  }
  if (settings_.vertical_tabs_expand_on_hover.has_value()) {
    SetVerticalTabsExpandOnHover(*settings_.vertical_tabs_expand_on_hover);
  }

  if (compact_mode_) {
    compact_mode_->SetReducedMotion(settings_.reduced_motion);
    compact_mode_->SetEnabled(settings_.compact_mode);
  }
}

void MdrWin11Shell::ApplyMicaBackdrop() {
  views::Widget* widget = GetBrowserWidget();
  if (!widget) {
    return;
  }
  const bool skip_backdrop = IsFrostedGlassShaderActive();
  const bool want_mica = !skip_backdrop && settings_.mica_mode != "off";
  const bool was_applied = mica_backdrop_applied_;
  const bool applied = ApplyWin11MicaToWidget(
      widget, settings_.mica_mode, IsDarkModeActive(), skip_backdrop);
  mica_backdrop_applied_ = want_mica && applied;

  // When transitioning from Mica-on -> Mica-off, do NOT zero DWM margins to
  // {0,0,0,0} (which strips Chromium's native Win11 drop shadow & frame).
  // Instead ask the widget to regenerate/re-sync its native DWM frame margins.
  if (was_applied && !mica_backdrop_applied_ && !skip_backdrop &&
      !widget->IsFullscreen()) {
    widget->FrameTypeChanged();
  }
}

// static
bool MdrWin11Shell::ApplyWin11MicaToWidget(views::Widget* widget,
                                           const std::string& mica_mode,
                                           bool use_dark_mode,
                                           bool skip_backdrop_override) {
#if BUILDFLAG(IS_WIN)
  if (!widget || widget->IsClosed()) {
    return false;
  }
  HWND hwnd = views::HWNDForWidget(widget);
  if (!hwnd || !::IsWindow(hwnd)) {
    return false;
  }

  // Always sync native Win10/11 dark titlebar & caption border chrome.
  constexpr DWORD kDwmwaUseImmersiveDarkMode = 20;
  constexpr DWORD kDwmwaUseImmersiveDarkModeLegacy = 19;
  const BOOL dark_flag = use_dark_mode ? TRUE : FALSE;
  if (FAILED(::DwmSetWindowAttribute(hwnd, kDwmwaUseImmersiveDarkMode,
                                     &dark_flag, sizeof(dark_flag)))) {
    ::DwmSetWindowAttribute(hwnd, kDwmwaUseImmersiveDarkModeLegacy, &dark_flag,
                            sizeof(dark_flag));
  }

  const base::win::Version win_ver = base::win::GetVersion();
  if (win_ver < base::win::Version::WIN11) {
    // Graceful no-op for Mica backdrop on Windows 10 and older.
    return false;
  }

  // Ensure crisp Win11 rounded outer window corners.
  constexpr DWORD kDwmwaWindowCornerPreference = 33;
  constexpr DWORD kDwmwcpRound = 2;
  ::DwmSetWindowAttribute(hwnd, kDwmwaWindowCornerPreference, &kDwmwcpRound,
                          sizeof(kDwmwcpRound));

  if (skip_backdrop_override) {
    // Preserve explicit Frosted White-Key (Acrylic) Viz shader backdrop.
    return true;
  }

  // DWMWA_SYSTEMBACKDROP_TYPE (attribute 38, Windows 11 22H2+):
  //   1 = DWMSBT_NONE
  //   2 = DWMSBT_MAINWINDOW    (Mica)
  //   4 = DWMSBT_TABBEDWINDOW  (Mica Alt)
  constexpr DWORD kDwmwaSystemBackdropType = 38;
  constexpr int kDwmsbtNone = 1;
  constexpr int kDwmsbtMainWindow = 2;
  constexpr int kDwmsbtTabbedWindow = 4;

  int backdrop_type = kDwmsbtNone;
  if (mica_mode == "mica") {
    backdrop_type = kDwmsbtMainWindow;
  } else if (mica_mode == "mica_alt") {
    backdrop_type = kDwmsbtTabbedWindow;
  }

  bool applied = false;
  if (win_ver >= base::win::Version::WIN11_22H2) {
    const HRESULT hr = ::DwmSetWindowAttribute(
        hwnd, kDwmwaSystemBackdropType, &backdrop_type, sizeof(backdrop_type));
    applied = SUCCEEDED(hr);
  } else {
    // Fallback for Windows 11 21H2 (Build 22000) undocumented Mica attribute.
    constexpr DWORD kDwmwaMicaEffect = 1029;
    const BOOL enable_mica = (backdrop_type != kDwmsbtNone) ? TRUE : FALSE;
    applied = SUCCEEDED(::DwmSetWindowAttribute(
        hwnd, kDwmwaMicaEffect, &enable_mica, sizeof(enable_mica)));
  }

  if (applied && backdrop_type != kDwmsbtNone) {
    MARGINS margins = {-1, -1, -1, -1};
    ::DwmExtendFrameIntoClientArea(hwnd, &margins);
  }
  return applied;
#else
  return false;
#endif
}

void MdrWin11Shell::ApplyViewportFraming() {
  EnsureWidgetObserved();
  BrowserView* bv = GetBrowserView();
  if (!bv) {
    return;
  }
  MultiContentsView* multi = bv->multi_contents_view();
  if (!multi) {
    return;
  }

  auto get_or_create_overlay = [&]() -> MdrViewportCornerOverlay* {
    if (!multi->mdr_corner_overlay()) {
      multi->SetMdrCornerOverlay(std::make_unique<MdrViewportCornerOverlay>());
    }
    return static_cast<MdrViewportCornerOverlay*>(multi->mdr_corner_overlay());
  };

  // Split View manages its own rounded cards, outlines, and insets natively.
  if (multi->IsInSplitView()) {
    multi->SetSuppressTopSeparator(false);
    if (auto* overlay = static_cast<MdrViewportCornerOverlay*>(
            multi->mdr_corner_overlay())) {
      overlay->Configure(false, kRoundedViewportRadiusDip,
                         kRoundedViewportInsets);
    }
    if (ContentsContainerView* active =
            multi->GetActiveContentsContainerView()) {
      if (active->GetBackground()) {
        active->SetBackground(nullptr);
      }
    }
    if (ContentsContainerView* inactive =
            multi->GetInactiveContentsContainerView()) {
      if (inactive->GetBackground()) {
        inactive->SetBackground(nullptr);
      }
    }
    return;
  }

  ContentsContainerView* active = multi->GetActiveContentsContainerView();
  if (!active) {
    return;
  }
  if (ContentsContainerView* inactive =
          multi->GetInactiveContentsContainerView()) {
    inactive->SetBorder(nullptr);
    inactive->SetBackground(nullptr);
    inactive->SetRoundedCorners(gfx::RoundedCornersF());
  }

  // Always keep native DComp corners square so Chromium never draws aliased
  // 1-bit pixel stairs on WebContents corners; smooth AA corners are drawn by
  // either Chromium's ShadowOverlayView (Side Panel open) or our Skia overlay.
  const gfx::RoundedCornersF none;
  multi->SetBackgroundRadii(none);
  active->SetRoundedCorners(none);

  const views::View* shadow_overlay = bv->main_shadow_overlay();
  const bool has_native_shadow_box =
      shadow_overlay && shadow_overlay->GetVisible();
  const bool is_fullscreen = bv->IsFullscreen();
  const bool is_home = IsActiveTabUnifiedHome();

  // Case 1: Side Panel open (native ShadowOverlayView) or Fullscreen.
  // Yield completely so we never stack rounded corners inside rounded corners.
  if (is_fullscreen || has_native_shadow_box) {
    multi->SetSuppressTopSeparator(false);
    active->SetBorder(nullptr);
    active->SetBackground(nullptr);
    if (auto* overlay = static_cast<MdrViewportCornerOverlay*>(
            multi->mdr_corner_overlay())) {
      overlay->Configure(false, kRoundedViewportRadiusDip,
                         kRoundedViewportInsets);
    }
    active->InvalidateLayout();
    multi->InvalidateLayout();
    return;
  }

  // Case 2: mdr://home (New Tab Page).
  // Fuse Toolbar + Bookmarks Bar + Home Page into a single borderless canvas:
  // hide the horizontal divider line and skip inner card gutters/borders.
  if (is_home) {
    multi->SetSuppressTopSeparator(true);
    active->SetBorder(nullptr);
    active->SetBackground(nullptr);
    if (auto* overlay = static_cast<MdrViewportCornerOverlay*>(
            multi->mdr_corner_overlay())) {
      overlay->Configure(false, kRoundedViewportRadiusDip,
                         kRoundedViewportInsets);
    }
    active->InvalidateLayout();
    multi->InvalidateLayout();
    return;
  }

  // Case 3: Regular websites & pages.
  // Hide the redundant 1px horizontal divider line and frame the viewport with
  // smooth Skia anti-aliased 10px rounded corners when enabled.
  const bool enable_card = settings_.rounded_viewport;
  multi->SetSuppressTopSeparator(enable_card);
  if (enable_card) {
    active->SetBorder(views::CreateEmptyBorder(kRoundedViewportInsets));
    active->SetBackground(views::CreateSolidBackground(kColorToolbar));
    get_or_create_overlay()->Configure(true, kRoundedViewportRadiusDip,
                                       kRoundedViewportInsets);
  } else {
    active->SetBorder(nullptr);
    active->SetBackground(nullptr);
    if (auto* overlay = static_cast<MdrViewportCornerOverlay*>(
            multi->mdr_corner_overlay())) {
      overlay->Configure(false, kRoundedViewportRadiusDip,
                         kRoundedViewportInsets);
    }
  }
  active->InvalidateLayout();
  multi->InvalidateLayout();
}

bool MdrWin11Shell::IsVerticalTabsEnabled() const {
  auto* vts =
      browser_ ? tabs::VerticalTabStripStateController::From(browser_)
               : nullptr;
  return vts && vts->ShouldDisplayVerticalTabs();
}

void MdrWin11Shell::SetVerticalTabsEnabled(bool enabled) {
  auto* vts =
      browser_ ? tabs::VerticalTabStripStateController::From(browser_)
               : nullptr;
  if (vts && vts->ShouldDisplayVerticalTabs() != enabled) {
    vts->SetVerticalTabsEnabled(enabled);
  }
}

void MdrWin11Shell::ToggleVerticalTabs() {
  const bool next = !IsVerticalTabsEnabled();
  SetVerticalTabsEnabled(next);
  PersistShellBoolSetting("verticalTabs", next);
}

bool MdrWin11Shell::IsVerticalTabsCollapsed() const {
  auto* vts =
      browser_ ? tabs::VerticalTabStripStateController::From(browser_)
               : nullptr;
  return vts && vts->IsCollapsed();
}

void MdrWin11Shell::SetVerticalTabsCollapsed(bool collapsed) {
  auto* vts =
      browser_ ? tabs::VerticalTabStripStateController::From(browser_)
               : nullptr;
  if (vts && vts->ShouldDisplayVerticalTabs() && vts->IsCollapsed() != collapsed) {
    vts->RequestCollapse(collapsed);
  }
}

void MdrWin11Shell::SetVerticalTabsExpandOnHover(bool enabled) {
  auto* vts =
      browser_ ? tabs::VerticalTabStripStateController::From(browser_)
               : nullptr;
  if (vts && vts->IsExpandOnHoverEnabled() != enabled) {
    vts->SetExpandOnHoverEnabled(enabled);
  }
}

bool MdrWin11Shell::IsCompactModeEnabled() const {
  return compact_mode_ && compact_mode_->IsEnabled();
}

void MdrWin11Shell::SetCompactModeEnabled(bool enabled) {
  settings_.compact_mode = enabled;
  if (compact_mode_) {
    compact_mode_->SetEnabled(enabled);
  }
}

void MdrWin11Shell::ToggleCompactMode() {
  const bool next = !IsCompactModeEnabled();
  SetCompactModeEnabled(next);
  PersistShellBoolSetting("compactMode", next);
}

bool MdrWin11Shell::ShouldHideToolbarForCompactMode() const {
  return compact_mode_ && compact_mode_->ShouldHideToolbar();
}

void MdrWin11Shell::RevealToolbarForOmniboxFocus() {
  if (compact_mode_) {
    compact_mode_->RevealToolbarForOmniboxFocus();
  }
}

// static
void MdrWin11Shell::ApplyOverlayScrollbarPreference(bool enabled) {
  ui::NativeTheme* native_ui = ui::NativeTheme::GetInstanceForNativeUi();
  ui::NativeTheme* web_theme = ui::NativeTheme::GetInstanceForWeb();

  bool changed_ui = false;
  bool changed_web = false;
  if (native_ui && native_ui->use_overlay_scrollbar() != enabled) {
    native_ui->set_use_overlay_scrollbar(enabled);
    changed_ui = true;
  }
  if (web_theme && web_theme->use_overlay_scrollbar() != enabled) {
    web_theme->set_use_overlay_scrollbar(enabled);
    changed_web = true;
  }
  if (changed_ui && native_ui) {
    native_ui->NotifyOnNativeThemeUpdated();
  }
  if (changed_web && web_theme) {
    web_theme->NotifyOnNativeThemeUpdated();
  }
}

// static
bool MdrWin11Shell::IsOverlayScrollbarEnabled() {
  if (const ui::NativeTheme* web_theme = ui::NativeTheme::GetInstanceForWeb()) {
    return web_theme->use_overlay_scrollbar();
  }
  return false;
}

// static
bool MdrWin11Shell::ShouldHideClutterContextMenuItem(int command_id,
                                                     bool declutter_enabled) {
  if (!declutter_enabled) {
    return false;
  }
  switch (command_id) {
    case IDC_ROUTE_MEDIA:
    case IDC_SEND_TAB_TO_SELF:
    case IDC_CREATE_SHORTCUT:
    case IDC_CONTENT_CONTEXT_SEARCHWEBFORIMAGE:
    case IDC_CONTENT_CONTEXT_SEARCHLENSFORIMAGE:
    case IDC_CONTENT_CONTEXT_SEARCHLENSFORVIDEOFRAME:
    case IDC_CONTENT_CONTEXT_LENS_REGION_SEARCH:
    case IDC_CONTENT_CONTEXT_LENS_OVERLAY:
    case IDC_CONTENT_CONTEXT_GLIC:
    case IDC_CONTENT_CONTEXT_GLIC_SMART_SUGGESTION:
    case IDC_CONTENT_CONTEXT_GLICSHAREIMAGE:
    case IDC_CONTENT_CONTEXT_SHARING_SUBMENU:
    case IDC_CONTENT_CONTEXT_SHARING_CLICK_TO_CALL_MULTIPLE_DEVICES:
    case IDC_CONTENT_CONTEXT_EMOJI:
    case IDC_CONTENT_CONTEXT_TRANSLATE:
    case IDC_CONTENT_CONTEXT_PARTIAL_TRANSLATE:
    case IDC_CONTENT_CONTEXT_ACCESSIBILITY_LABELS:
    case IDC_CONTENT_CONTEXT_ACCESSIBILITY_LABELS_TOGGLE:
    case IDC_CONTENT_CONTEXT_ACCESSIBILITY_LABELS_TOGGLE_ONCE:
      return true;
    default:
      return false;
  }
}

// static
void MdrWin11Shell::PruneClutterContextMenu(ui::SimpleMenuModel* model,
                                            bool declutter_enabled) {
  if (!model || !declutter_enabled) {
    return;
  }

  // Pass 1: Remove matching clutter command items (iterate in reverse so
  // removal does not shift remaining indices).
  for (size_t i = model->GetItemCount(); i > 0; --i) {
    const size_t idx = i - 1;
    if (model->GetTypeAt(idx) == ui::MenuModel::TYPE_SEPARATOR) {
      continue;
    }
    if (ShouldHideClutterContextMenuItem(model->GetCommandIdAt(idx), true)) {
      model->RemoveItemAt(idx);
    }
  }

  // Pass 2: Collapse leading, trailing, and consecutive duplicate separators.
  bool prev_was_separator = true;
  size_t idx = 0;
  while (idx < model->GetItemCount()) {
    const bool is_sep =
        model->GetTypeAt(idx) == ui::MenuModel::TYPE_SEPARATOR;
    if (is_sep && prev_was_separator) {
      model->RemoveItemAt(idx);
      continue;
    }
    prev_was_separator = is_sep;
    ++idx;
  }
  while (model->GetItemCount() > 0 &&
         model->GetTypeAt(model->GetItemCount() - 1) ==
             ui::MenuModel::TYPE_SEPARATOR) {
    model->RemoveItemAt(model->GetItemCount() - 1);
  }
}

// static
bool MdrWin11Shell::IsContextMenuDeclutterEnabledForProfile(
    const Profile* profile) {
  if (!profile || !profile->GetPrefs()) {
    return true;
  }
  return profile->GetPrefs()->GetBoolean(prefs::kMdrShellDeclutterContextMenu);
}

void MdrWin11Shell::ScheduleViewportFramingRefresh() {
  if (base::SequencedTaskRunner::HasCurrentDefault()) {
    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
        FROM_HERE, base::BindOnce(&MdrWin11Shell::ApplyViewportFraming,
                                  weak_factory_.GetWeakPtr()));
  } else {
    ApplyViewportFraming();
  }
}

void MdrWin11Shell::OnTabStripModelChanged(
    TabStripModel* /*tab_strip_model*/,
    const TabStripModelChange& change,
    const TabStripSelectionChange& selection) {
  if (selection.active_tab_changed()) {
    pending_home_navigation_.reset();
    Observe(selection.new_contents);
    ScheduleViewportFramingRefresh();
  } else if (change.type() == TabStripModelChange::kRemoved) {
    ScheduleViewportFramingRefresh();
  }
}

void MdrWin11Shell::OnSplitTabChanged(const SplitTabChange& /*change*/) {
  // Post so BrowserView/MultiContentsView::CloseSplitView finishes updating
  // ContentsContainerView borders first, then we cleanly restore rounded card
  // framing in single-pane mode.
  ScheduleViewportFramingRefresh();
}

void MdrWin11Shell::DidStartNavigation(
    content::NavigationHandle* navigation_handle) {
  if (!navigation_handle || !navigation_handle->IsInPrimaryMainFrame() ||
      navigation_handle->IsSameDocument()) {
    return;
  }
  pending_home_navigation_ = IsUnifiedHomeUrl(navigation_handle->GetURL());
  ScheduleViewportFramingRefresh();
}

void MdrWin11Shell::PrimaryPageChanged(content::Page& /*page*/) {
  pending_home_navigation_.reset();
  ScheduleViewportFramingRefresh();
}

void MdrWin11Shell::OnViewVisibilityChanged(views::View* observed_view,
                                            views::View* starting_view,
                                            bool /*visible*/) {
  if (observed_view == shadow_overlay_observation_.GetSource() &&
      starting_view == observed_view) {
    ScheduleViewportFramingRefresh();
  }
}

void MdrWin11Shell::OnViewIsDeleting(views::View* observed_view) {
  if (observed_view == shadow_overlay_observation_.GetSource()) {
    shadow_overlay_observation_.Reset();
  }
}

void MdrWin11Shell::OnWidgetThemeChanged(views::Widget* /*widget*/) {
  ApplyMicaBackdrop();
  ApplyViewportFraming();
  BroadcastChromeColors();
  if (BrowserView* bv = GetBrowserView()) {
    if (MultiContentsView* multi = bv->multi_contents_view()) {
      if (views::View* overlay = multi->mdr_corner_overlay()) {
        overlay->SchedulePaint();
      }
    }
  }
}

void MdrWin11Shell::OnWidgetBoundsChanged(views::Widget* /*widget*/,
                                          const gfx::Rect& /*new_bounds*/) {
  BrowserView* bv = GetBrowserView();
  if (!bv) {
    return;
  }
  const bool now_fullscreen = bv->IsFullscreen();
  if (now_fullscreen != last_fullscreen_) {
    last_fullscreen_ = now_fullscreen;
    ApplyViewportFraming();
    if (compact_mode_) {
      compact_mode_->OnFullscreenStateChanged();
    }
  }
}

void MdrWin11Shell::OnWidgetDestroying(views::Widget* /*widget*/) {
  widget_observation_.Reset();
}

void MdrWin11Shell::PersistShellBoolSetting(const char* key, bool value) {
  Profile* profile = browser_ ? browser_->GetProfile() : nullptr;
  if (!profile || !profile->GetPrefs()) {
    return;
  }
  base::DictValue shell_patch;
  shell_patch.Set(key, value);
  base::DictValue patch;
  patch.Set("shell", std::move(shell_patch));
  base::DictValue next =
      prefs::UpdateSettingsSnapshot(profile->GetPrefs(), patch);
  if (MdrCoreService* core = MdrCoreServiceFactory::GetForProfile(profile)) {
    core->BroadcastEvent("settings:changed", base::Value(std::move(next)));
  }
}

}  // namespace mdr
