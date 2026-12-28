// Copyright 2026 MDR Browser Authors
// SPDX-License-Identifier: MIT
// See the LICENSE file at the root of the MDR Browser repository.

#include "chrome/browser/mdr/ui/mdr_status_pills_view.h"

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <memory>
#include <optional>
#include <string_view>
#include <utility>

#include "base/byte_size.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"
#include "base/time/time.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/mdr_matrix_session.h"
#include "chrome/browser/mdr/mdr_prefs.h"
#include "chrome/browser/mdr/mdr_shell_delegate.h"
#include "chrome/browser/mdr/services/mdr_http_gateway.h"
#include "chrome/browser/mdr/services/mdr_mihomo_service.h"
#include "chrome/browser/mdr/ui/mdr_font_manager.h"
#include "chrome/browser/mdr/ui/mdr_hub_bubble.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_tabstrip.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/color/chrome_color_id.h"
#include "chrome/browser/ui/layout_constants.h"
#include "chrome/browser/ui/performance_controls/tab_resource_usage_tab_helper.h"
#include "chrome/browser/ui/side_panel/side_panel_entry_id.h"
#include "chrome/browser/ui/side_panel/side_panel_entry_key.h"
#include "chrome/browser/ui/side_panel/side_panel_enums.h"
#include "chrome/browser/ui/side_panel/side_panel_ui.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "components/prefs/pref_service.h"
#include "components/sessions/content/session_tab_helper.h"
#include "components/tabs/public/tab_interface.h"
#include "content/public/browser/web_contents.h"
#include "third_party/skia/include/core/SkPath.h"
#include "third_party/skia/include/core/SkPathBuilder.h"
#include "ui/base/metadata/metadata_impl_macros.h"
#include "ui/color/color_id.h"
#include "ui/color/color_provider.h"
#include "ui/gfx/canvas.h"
#include "ui/gfx/color_utils.h"
#include "ui/gfx/geometry/insets.h"
#include "ui/gfx/geometry/rect_f.h"
#include "ui/gfx/text_constants.h"
#include "ui/views/animation/ink_drop.h"
#include "ui/views/animation/ink_drop_host.h"
#include "ui/views/animation/ink_drop_state.h"
#include "ui/views/background.h"
#include "ui/views/border.h"
#include "ui/views/controls/button/button.h"
#include "ui/views/controls/button/label_button.h"
#include "ui/views/controls/highlight_path_generator.h"
#include "ui/views/controls/label.h"
#include "ui/views/layout/box_layout.h"
#include "url/gurl.h"

namespace mdr {

class MdrTonalPillButton : public views::LabelButton {
  METADATA_HEADER(MdrTonalPillButton, views::LabelButton)

 public:
  MdrTonalPillButton(views::Button::PressedCallback cb,
                     const std::u16string& text)
      : views::LabelButton(std::move(cb), text) {}
  ~MdrTonalPillButton() override = default;

  void SetPillFontList(const gfx::FontList& font_list) {
    label()->SetFontList(font_list);
  }
};

BEGIN_METADATA(MdrTonalPillButton)
END_METADATA

// Two-line stadium capsule button matching the exact height & curvature of the
// Omnibox (`kLocationBarHeight`, 34px desktop / 36px touch):
//   Left  : 6px live status dot (emerald proxy / violet TUN / sky direct / muted off)
//   Top   : Active Mihomo node name (Medium 11.5px, HarfBuzz grapheme-safe elision)
//   Bottom: Live upload & download speeds (Regular 9.5px numeric, tabular figures)
// Without a bottom line, the top one is centered.
class MdrProxyCapsuleButton : public views::Button {
  METADATA_HEADER(MdrProxyCapsuleButton, views::Button)

 public:
  enum class VisualState {
    kStopped,
    kStarting,
    kProxy,
    kDirect,
    kTun,
  };

  explicit MdrProxyCapsuleButton(views::Button::PressedCallback cb)
      : views::Button(std::move(cb)) {
    SetFocusBehavior(views::View::FocusBehavior::ACCESSIBLE_ONLY);
    views::InkDrop::Get(this)->SetMode(views::InkDropHost::InkDropMode::ON);
    views::InkDrop::Get(this)->SetBaseColor(ui::kColorSysOnSurface);
    SetHasInkDropActionOnClick(true);

    node_label_ = AddChildView(std::make_unique<views::Label>(u"DIRECT"));
    node_label_->SetHorizontalAlignment(gfx::ALIGN_LEFT);
    node_label_->SetElideBehavior(gfx::ELIDE_TAIL);
    node_label_->SetAutoColorReadabilityEnabled(false);
    node_label_->SetSubpixelRenderingEnabled(false);
    node_label_->SetCanProcessEventsWithinSubtree(false);

    speed_label_ = AddChildView(std::make_unique<views::Label>(u""));
    speed_label_->SetHorizontalAlignment(gfx::ALIGN_LEFT);
    speed_label_->SetElideBehavior(gfx::ELIDE_TAIL);
    speed_label_->SetAutoColorReadabilityEnabled(false);
    speed_label_->SetSubpixelRenderingEnabled(false);
    speed_label_->SetCanProcessEventsWithinSubtree(false);

    up_speed_label_ = AddChildView(std::make_unique<views::Label>(u"0B"));
    up_speed_label_->SetHorizontalAlignment(gfx::ALIGN_LEFT);
    up_speed_label_->SetElideBehavior(gfx::ELIDE_TAIL);
    up_speed_label_->SetAutoColorReadabilityEnabled(false);
    up_speed_label_->SetSubpixelRenderingEnabled(false);
    up_speed_label_->SetCanProcessEventsWithinSubtree(false);
    up_speed_label_->SetVisible(false);

    down_speed_label_ = AddChildView(std::make_unique<views::Label>(u"0B"));
    down_speed_label_->SetHorizontalAlignment(gfx::ALIGN_LEFT);
    down_speed_label_->SetElideBehavior(gfx::ELIDE_TAIL);
    down_speed_label_->SetAutoColorReadabilityEnabled(false);
    down_speed_label_->SetSubpixelRenderingEnabled(false);
    down_speed_label_->SetCanProcessEventsWithinSubtree(false);
    down_speed_label_->SetVisible(false);

    UpdateHighlightPath();
  }
  ~MdrProxyCapsuleButton() override = default;

  void SetFonts(const gfx::FontList& node_font,
                const gfx::FontList& speed_font) {
    node_label_->SetFontList(node_font);
    speed_label_->SetFontList(speed_font);
    up_speed_label_->SetFontList(speed_font);
    down_speed_label_->SetFontList(speed_font);
    UpdatePreferredWidth();
    InvalidateLayout();
  }

  void UpdateContent(VisualState state,
                     const std::u16string& node_text,
                     const std::u16string& status_text,
                     const std::u16string& up_text,
                     const std::u16string& down_text,
                     bool show_speed_icons,
                     const std::u16string& tooltip) {
    const bool state_changed = (visual_state_ != state);
    const bool node_changed = (node_label_->GetText() != node_text);
    const bool mode_changed = (show_speed_icons_ != show_speed_icons);
    const bool up_changed = (up_speed_label_->GetText() != up_text);
    const bool status_changed = (speed_label_->GetText() != status_text);
    visual_state_ = state;
    show_speed_icons_ = show_speed_icons;
    if (node_changed) {
      node_label_->SetText(node_text);
    }
    if (show_speed_icons_) {
      if (up_changed) {
        up_speed_label_->SetText(up_text);
      }
      if (down_speed_label_->GetText() != down_text) {
        down_speed_label_->SetText(down_text);
      }
    } else if (status_changed) {
      speed_label_->SetText(status_text);
    }
    speed_label_->SetVisible(!show_speed_icons_);
    up_speed_label_->SetVisible(show_speed_icons_);
    down_speed_label_->SetVisible(show_speed_icons_);
    SetTooltipText(tooltip);
    if (state_changed || mode_changed) {
      ApplyThemeColors();
      SchedulePaint();
    }
    if (node_changed) {
      UpdatePreferredWidth();
    }
    if (node_changed || mode_changed || status_changed ||
        (show_speed_icons_ && up_changed)) {
      InvalidateLayout();
      SchedulePaint();
    }
  }

  void RefreshTheme() {
    UpdateHighlightPath();
    ApplyThemeColors();
    SchedulePaint();
  }

  // views::View:
  void OnThemeChanged() override {
    views::Button::OnThemeChanged();
    RefreshTheme();
  }

  gfx::Size CalculatePreferredSize(
      const views::SizeBounds& /*available_size*/) const override {
    return gfx::Size(preferred_width_, GetCapsuleHeight());
  }

  void Layout(PassKey) override {
    LayoutSuperclass<views::Button>(this);
    constexpr int kLeftPad = 11;
    constexpr int kDotDiameter = 6;
    constexpr int kDotGap = 7;
    constexpr int kRightPad = 12;

    const int text_x = kLeftPad + kDotDiameter + kDotGap;
    const int text_w = std::max(0, width() - text_x - kRightPad);
    const int top_h =
        std::clamp(node_label_->GetLineHeight(), 13, 17);
    const int bot_h =
        std::clamp(speed_label_->GetLineHeight(), 11, 14);
    const bool two_lines = show_speed_icons_ || !speed_label_->GetText().empty();
    const int total_h = two_lines ? top_h + bot_h : top_h;
    const int start_y = std::max(2, (height() - total_h) / 2);

    const int bot_y = start_y + top_h;
    node_label_->SetBounds(text_x, start_y, text_w, top_h);
    speed_label_->SetBounds(text_x, bot_y, text_w, bot_h);

    if (show_speed_icons_) {
      constexpr int kArrowBoxW = 8;
      constexpr int kArrowGap = 2;
      constexpr int kGroupGap = 7;

      up_icon_rect_ = gfx::Rect(text_x, bot_y, kArrowBoxW, bot_h);
      const int up_text_x = text_x + kArrowBoxW + kArrowGap;
      const int max_up_w = std::max(0, text_w - kArrowBoxW - kArrowGap);
      const int up_w = std::min(up_speed_label_->GetPreferredSize({}).width(),
                                max_up_w);
      up_speed_label_->SetBounds(up_text_x, bot_y, up_w, bot_h);

      const int down_icon_x = up_text_x + up_w + kGroupGap;
      if (down_icon_x + kArrowBoxW <= text_x + text_w) {
        down_icon_rect_ = gfx::Rect(down_icon_x, bot_y, kArrowBoxW, bot_h);
        const int down_text_x = down_icon_x + kArrowBoxW + kArrowGap;
        const int down_w = std::max(0, text_x + text_w - down_text_x);
        down_speed_label_->SetBounds(down_text_x, bot_y, down_w, bot_h);
      } else {
        down_icon_rect_ = gfx::Rect();
        down_speed_label_->SetBounds(0, 0, 0, 0);
      }
    } else {
      up_icon_rect_ = gfx::Rect();
      down_icon_rect_ = gfx::Rect();
      up_speed_label_->SetBounds(0, 0, 0, 0);
      down_speed_label_->SetBounds(0, 0, 0, 0);
    }
  }

  void OnPaintBackground(gfx::Canvas* canvas) override {
    const ui::ColorProvider* cp = GetColorProvider();
    if (!cp) {
      return;
    }
    const gfx::RectF bounds(GetLocalBounds());
    const float radius = bounds.height() * 0.5f;

    const bool active = (visual_state_ != VisualState::kStopped);
    const SkColor bg_color =
        active ? cp->GetColor(ui::kColorSysTonalContainer)
               : cp->GetColor(kColorLocationBarBackground);

    cc::PaintFlags fill_flags;
    fill_flags.setAntiAlias(true);
    fill_flags.setStyle(cc::PaintFlags::kFill_Style);
    fill_flags.setColor(bg_color);
    canvas->DrawRoundRect(bounds, radius, fill_flags);
  }

  void PaintButtonContents(gfx::Canvas* canvas) override {
    const ui::ColorProvider* cp = GetColorProvider();
    if (!cp) {
      return;
    }
    const bool is_dark =
        color_utils::IsDark(cp->GetColor(ui::kColorSysSurface));
    const gfx::PointF dot_center(14.0f, static_cast<float>(height()) * 0.5f);

    SkColor dot_color = SkColorSetA(cp->GetColor(ui::kColorSysOutline), 150);
    bool draw_halo = false;
    switch (visual_state_) {
      case VisualState::kProxy:
        dot_color = is_dark ? SkColorSetRGB(0x81, 0xC9, 0x95)
                            : SkColorSetRGB(0x18, 0x80, 0x38);
        draw_halo = true;
        break;
      case VisualState::kTun:
        dot_color = is_dark ? SkColorSetRGB(0xB3, 0x88, 0xFF)
                            : SkColorSetRGB(0x7C, 0x4D, 0xFF);
        draw_halo = true;
        break;
      case VisualState::kDirect:
        dot_color = is_dark ? SkColorSetRGB(0x8A, 0xB4, 0xF8)
                            : SkColorSetRGB(0x1A, 0x73, 0xE8);
        draw_halo = true;
        break;
      case VisualState::kStarting:
        dot_color = is_dark ? SkColorSetRGB(0xFD, 0xD6, 0x63)
                            : SkColorSetRGB(0xE3, 0x74, 0x00);
        draw_halo = true;
        break;
      case VisualState::kStopped:
        break;
    }

    cc::PaintFlags dot_flags;
    dot_flags.setAntiAlias(true);
    dot_flags.setStyle(cc::PaintFlags::kFill_Style);
    if (draw_halo) {
      dot_flags.setColor(SkColorSetA(dot_color, is_dark ? 64 : 52));
      canvas->DrawCircle(dot_center, 5.2f, dot_flags);
    }
    dot_flags.setColor(dot_color);
    canvas->DrawCircle(dot_center, 3.0f, dot_flags);

    if (show_speed_icons_) {
      auto draw_arrow = [&](const gfx::Rect& box, bool up, SkColor color) {
        if (box.IsEmpty()) {
          return;
        }
        const float cx = static_cast<float>(box.x()) + box.width() * 0.5f;
        const float cy = static_cast<float>(box.y()) + box.height() * 0.5f;
        SkPathBuilder arrow;
        if (up) {
          arrow.moveTo(cx, cy + 3.2f);
          arrow.lineTo(cx, cy - 3.0f);
          arrow.moveTo(cx - 2.5f, cy - 0.6f);
          arrow.lineTo(cx, cy - 3.2f);
          arrow.lineTo(cx + 2.5f, cy - 0.6f);
        } else {
          arrow.moveTo(cx, cy - 3.2f);
          arrow.lineTo(cx, cy + 3.0f);
          arrow.moveTo(cx - 2.5f, cy + 0.6f);
          arrow.lineTo(cx, cy + 3.2f);
          arrow.lineTo(cx + 2.5f, cy + 0.6f);
        }
        cc::PaintFlags arrow_flags;
        arrow_flags.setAntiAlias(true);
        arrow_flags.setStyle(cc::PaintFlags::kStroke_Style);
        arrow_flags.setStrokeWidth(1.35f);
        arrow_flags.setStrokeCap(cc::PaintFlags::kRound_Cap);
        arrow_flags.setStrokeJoin(cc::PaintFlags::kRound_Join);
        arrow_flags.setColor(color);
        canvas->DrawPath(arrow.detach(), arrow_flags);
      };

      const SkColor up_blue = is_dark ? SkColorSetRGB(0x8A, 0xB4, 0xF8)
                                      : SkColorSetRGB(0x1A, 0x73, 0xE8);
      const SkColor down_green = is_dark ? SkColorSetRGB(0x81, 0xC9, 0x95)
                                         : SkColorSetRGB(0x18, 0x80, 0x38);
      draw_arrow(up_icon_rect_, /*up=*/true, up_blue);
      draw_arrow(down_icon_rect_, /*up=*/false, down_green);
    }
  }

 private:
  static int GetCapsuleHeight() {
    return GetLayoutConstant(LayoutConstant::kLocationBarHeight);
  }

  void UpdateHighlightPath() {
    views::InstallRoundRectHighlightPathGenerator(
        this, gfx::Insets(), static_cast<float>(GetCapsuleHeight()) * 0.5f);
  }

  void UpdatePreferredWidth() {
    // Derive width solely from the node name (with a steady floor roomy enough
    // for "↑ 999K  ↓ 99.9M") so live speed ticks never jitter toolbar width.
    constexpr int kChromePadding = 11 + 6 + 7 + 12;
    constexpr int kMinWidth = 142;
    constexpr int kMaxWidth = 196;
    const int node_w = node_label_->GetPreferredSize({}).width();
    const int next_w = std::clamp(node_w + kChromePadding, kMinWidth, kMaxWidth);
    if (preferred_width_ != next_w) {
      preferred_width_ = next_w;
      PreferredSizeChanged();
    }
  }

  void ApplyThemeColors() {
    const ui::ColorProvider* cp = GetColorProvider();
    if (!cp) {
      return;
    }
    const bool active = (visual_state_ != VisualState::kStopped);
    if (active) {
      const SkColor fg = cp->GetColor(ui::kColorSysOnTonalContainer);
      const SkColor speed_fg =
          SkColorSetA(fg, static_cast<U8CPU>(SkColorGetA(fg) * 0.78f));
      node_label_->SetEnabledColor(fg);
      speed_label_->SetEnabledColor(speed_fg);
      up_speed_label_->SetEnabledColor(speed_fg);
      down_speed_label_->SetEnabledColor(speed_fg);
    } else {
      const SkColor fg = cp->GetColor(kColorToolbarText);
      const SkColor sub = cp->GetColor(ui::kColorSysOnSurfaceVariant);
      const SkColor speed_fg =
          SkColorSetA(sub, static_cast<U8CPU>(SkColorGetA(sub) * 0.85f));
      node_label_->SetEnabledColor(fg);
      speed_label_->SetEnabledColor(speed_fg);
      up_speed_label_->SetEnabledColor(speed_fg);
      down_speed_label_->SetEnabledColor(speed_fg);
    }
  }

  VisualState visual_state_ = VisualState::kStopped;
  bool show_speed_icons_ = false;
  int preferred_width_ = 142;
  gfx::Rect up_icon_rect_;
  gfx::Rect down_icon_rect_;
  raw_ptr<views::Label> node_label_ = nullptr;
  raw_ptr<views::Label> speed_label_ = nullptr;
  raw_ptr<views::Label> up_speed_label_ = nullptr;
  raw_ptr<views::Label> down_speed_label_ = nullptr;
};

BEGIN_METADATA(MdrProxyCapsuleButton)
END_METADATA

// Ultra-compact Material 3 Shields indicator pill (28px icon-only when 0 items
// blocked, smoothly expanding to <= 54px pill with tabular count when > 0).
// Triggers an on-demand hover callback so active-tab memory usage appears in
// the hover tooltip without bloating toolbar width.
class MdrShieldsPillButton : public views::Button {
  METADATA_HEADER(MdrShieldsPillButton, views::Button)

 public:
  MdrShieldsPillButton(views::Button::PressedCallback cb,
                       base::RepeatingClosure on_hover_cb)
      : views::Button(std::move(cb)), on_hover_cb_(std::move(on_hover_cb)) {
    SetFocusBehavior(views::View::FocusBehavior::ACCESSIBLE_ONLY);
    views::InkDrop::Get(this)->SetMode(views::InkDropHost::InkDropMode::ON);
    views::InkDrop::Get(this)->SetBaseColor(ui::kColorSysOnSurface);
    SetHasInkDropActionOnClick(true);

    count_label_ = AddChildView(std::make_unique<views::Label>(u""));
    count_label_->SetHorizontalAlignment(gfx::ALIGN_LEFT);
    count_label_->SetAutoColorReadabilityEnabled(false);
    count_label_->SetSubpixelRenderingEnabled(false);
    count_label_->SetCanProcessEventsWithinSubtree(false);
    count_label_->SetVisible(false);

    UpdateHighlightPath();
  }
  ~MdrShieldsPillButton() override = default;

  void SetCountFont(const gfx::FontList& font) {
    count_label_->SetFontList(font);
    UpdatePreferredWidth();
    InvalidateLayout();
  }

  void UpdateState(bool active,
                   bool paused_for_site,
                   int blocked_count,
                   const std::u16string& tooltip) {
    active_ = active;
    paused_for_site_ = paused_for_site;
    blocked_count_ = std::max(0, blocked_count);

    const bool show_count = active_ && !paused_for_site_ && blocked_count_ > 0;
    if (show_count) {
      count_label_->SetText(blocked_count_ > 99
                                ? u"99+"
                                : base::NumberToString16(blocked_count_));
    } else {
      count_label_->SetText(u"");
    }
    count_label_->SetVisible(show_count);
    SetTooltipText(tooltip);

    ApplyThemeColors();
    UpdatePreferredWidth();
    InvalidateLayout();
    SchedulePaint();
  }

  void RefreshTheme() {
    UpdateHighlightPath();
    ApplyThemeColors();
    SchedulePaint();
  }

  // views::View:
  void OnThemeChanged() override {
    views::Button::OnThemeChanged();
    RefreshTheme();
  }

  void OnMouseEntered(const ui::MouseEvent& event) override {
    views::Button::OnMouseEntered(event);
    if (on_hover_cb_) {
      on_hover_cb_.Run();
    }
  }

  gfx::Size CalculatePreferredSize(
      const views::SizeBounds& /*available_size*/) const override {
    return gfx::Size(preferred_width_, kSize);
  }

  void Layout(PassKey) override {
    LayoutSuperclass<views::Button>(this);
    if (count_label_->GetVisible()) {
      constexpr int kTextX = 24;
      const int text_w = std::max(0, width() - kTextX - 7);
      count_label_->SetBounds(kTextX, 0, text_w, height());
    } else {
      count_label_->SetBounds(0, 0, 0, 0);
    }
  }

  void OnPaintBackground(gfx::Canvas* canvas) override {
    if (!count_label_->GetVisible()) {
      return;
    }
    const ui::ColorProvider* cp = GetColorProvider();
    if (!cp) {
      return;
    }
    const gfx::RectF bounds(GetLocalBounds());
    cc::PaintFlags bg;
    bg.setAntiAlias(true);
    bg.setStyle(cc::PaintFlags::kFill_Style);
    bg.setColor(cp->GetColor(ui::kColorSysTonalContainer));
    canvas->DrawRoundRect(bounds, bounds.height() * 0.5f, bg);
  }

  void PaintButtonContents(gfx::Canvas* canvas) override {
    const ui::ColorProvider* cp = GetColorProvider();
    if (!cp) {
      return;
    }
    const bool protecting = active_ && !paused_for_site_;
    const bool is_dark =
        color_utils::IsDark(cp->GetColor(ui::kColorSysSurface));
    const SkColor icon_color =
        protecting
            ? (count_label_->GetVisible()
                   ? cp->GetColor(ui::kColorSysOnTonalContainer)
                   : (is_dark ? SkColorSetRGB(0x81, 0xC9, 0x95)
                              : SkColorSetRGB(0x18, 0x80, 0x38)))
            : SkColorSetA(cp->GetColor(kColorToolbarButtonIcon), 140);

    const float cx = count_label_->GetVisible() ? 13.5f : width() * 0.5f;
    const float cy = height() * 0.5f;

    // Minimalist geometric M3 Shield path centered at (cx, cy).
    SkPathBuilder shield;
    shield.moveTo(cx, cy - 6.8f);
    shield.lineTo(cx + 5.6f, cy - 4.4f);
    shield.lineTo(cx + 5.6f, cy - 0.3f);
    shield.cubicTo(cx + 5.6f, cy + 3.4f, cx + 3.1f, cy + 5.9f, cx, cy + 7.1f);
    shield.cubicTo(cx - 3.1f, cy + 5.9f, cx - 5.6f, cy + 3.4f, cx - 5.6f,
                   cy - 0.3f);
    shield.lineTo(cx - 5.6f, cy - 4.4f);
    shield.close();

    cc::PaintFlags stroke;
    stroke.setAntiAlias(true);
    stroke.setStyle(cc::PaintFlags::kStroke_Style);
    stroke.setStrokeWidth(1.45f);
    stroke.setStrokeJoin(cc::PaintFlags::kRound_Join);
    stroke.setColor(icon_color);

    const SkPath shield_path = shield.detach();
    if (protecting) {
      cc::PaintFlags fill;
      fill.setAntiAlias(true);
      fill.setStyle(cc::PaintFlags::kFill_Style);
      fill.setColor(SkColorSetA(icon_color, 36));
      canvas->DrawPath(shield_path, fill);
    }
    canvas->DrawPath(shield_path, stroke);

    if (!protecting) {
      // Subtle diagonal slash indicating Shields paused/off on this host.
      cc::PaintFlags slash;
      slash.setAntiAlias(true);
      slash.setStyle(cc::PaintFlags::kStroke_Style);
      slash.setStrokeWidth(1.45f);
      slash.setStrokeCap(cc::PaintFlags::kRound_Cap);
      slash.setColor(icon_color);
      canvas->DrawLine(gfx::PointF(cx - 5.2f, cy - 5.2f),
                       gfx::PointF(cx + 5.2f, cy + 5.2f), slash);
    }
  }

 private:
  static constexpr int kSize = 28;

  void UpdateHighlightPath() {
    views::InstallRoundRectHighlightPathGenerator(
        this, gfx::Insets(), static_cast<float>(kSize) * 0.5f);
  }

  void UpdatePreferredWidth() {
    int next_w = kSize;
    if (count_label_->GetVisible()) {
      const int text_w = count_label_->GetPreferredSize({}).width();
      next_w = std::clamp(24 + text_w + 8, 40, 56);
    }
    if (preferred_width_ != next_w) {
      preferred_width_ = next_w;
      PreferredSizeChanged();
    }
  }

  void ApplyThemeColors() {
    const ui::ColorProvider* cp = GetColorProvider();
    if (!cp) {
      return;
    }
    count_label_->SetEnabledColor(cp->GetColor(ui::kColorSysOnTonalContainer));
  }

  base::RepeatingClosure on_hover_cb_;
  bool active_ = true;
  bool paused_for_site_ = false;
  int blocked_count_ = 0;
  int preferred_width_ = kSize;
  raw_ptr<views::Label> count_label_ = nullptr;
};

BEGIN_METADATA(MdrShieldsPillButton)
END_METADATA

// Sleek 28x28 circular topbar button painting a minimalist geometric 4-quadrant
// MDR emblem with circular InkDrop hover and active tonal fill while open.
class MdrHubButton : public views::Button {
  METADATA_HEADER(MdrHubButton, views::Button)

 public:
  explicit MdrHubButton(views::Button::PressedCallback cb)
      : views::Button(std::move(cb)) {
    SetPreferredSize(gfx::Size(28, 28));
    SetTooltipText(u"MDR \u529F\u80FD\u4E2D\u5FC3");
    SetFocusBehavior(views::View::FocusBehavior::ACCESSIBLE_ONLY);
    views::InkDrop::Get(this)->SetMode(views::InkDropHost::InkDropMode::ON);
    views::InkDrop::Get(this)->SetBaseColor(ui::kColorSysOnSurface);
    views::InstallCircleHighlightPathGenerator(this);
  }
  ~MdrHubButton() override = default;

  void PaintButtonContents(gfx::Canvas* canvas) override {
    const ui::ColorProvider* cp = GetColorProvider();
    if (!cp) {
      return;
    }

    const bool open = MdrHubBubble::IsOpen();
    const gfx::RectF bounds(GetLocalBounds());
    const gfx::PointF center = bounds.CenterPoint();

    if (open) {
      cc::PaintFlags bg;
      bg.setAntiAlias(true);
      bg.setStyle(cc::PaintFlags::kFill_Style);
      bg.setColor(cp->GetColor(ui::kColorSysTonalContainer));
      canvas->DrawCircle(center, 14.0f, bg);
    }

    const SkColor fg = open ? cp->GetColor(ui::kColorSysOnTonalContainer)
                            : cp->GetColor(kColorToolbarButtonIcon);
    const SkColor accent =
        cp->GetColor(open ? ui::kColorSysOnTonalContainer : ui::kColorSysPrimary);

    // Origami Prism "M" brand mark mapped onto an 18x18 optical box inside the
    // 28x28 circular toolbar button (exact match to MDR Windows & WebUI logo).
    const float scale = 18.0f / 24.0f;
    const float ox = center.x() - 9.0f;
    const float oy = center.y() - 9.0f;
    auto px = [&](float x) { return ox + x * scale; };
    auto py = [&](float y) { return oy + y * scale; };

    // Left pillar + descending prism facet (subtle secondary opacity for fold depth)
    SkPathBuilder left_wing;
    left_wing.moveTo(px(3.5f), py(18.2f));
    left_wing.lineTo(px(3.5f), py(6.6f));
    left_wing.cubicTo(px(3.5f), py(5.45f), px(4.88f), py(4.88f), px(5.68f),
                      py(5.72f));
    left_wing.lineTo(px(12.5f), py(12.84f));
    left_wing.lineTo(px(11.25f), py(14.92f));
    left_wing.lineTo(px(6.5f), py(9.96f));
    left_wing.lineTo(px(6.5f), py(18.2f));
    left_wing.cubicTo(px(6.5f), py(18.94f), px(5.9f), py(19.5f), px(5.0f),
                      py(19.5f));
    left_wing.cubicTo(px(4.1f), py(19.5f), px(3.5f), py(18.94f), px(3.5f),
                      py(18.2f));
    left_wing.close();

    cc::PaintFlags left_flags;
    left_flags.setAntiAlias(true);
    left_flags.setStyle(cc::PaintFlags::kFill_Style);
    left_flags.setColor(
        SkColorSetA(fg, static_cast<U8CPU>(SkColorGetA(fg) * 0.58f)));
    canvas->DrawPath(left_wing.detach(), left_flags);

    // Right pillar + overlapping ascending luminous facet
    SkPathBuilder right_wing;
    right_wing.moveTo(px(17.5f), py(18.2f));
    right_wing.lineTo(px(17.5f), py(9.96f));
    right_wing.lineTo(px(12.82f), py(14.84f));
    right_wing.cubicTo(px(12.36f), py(15.32f), px(11.64f), py(15.32f),
                       px(11.18f), py(14.84f));
    right_wing.lineTo(px(10.66f), py(14.3f));
    right_wing.lineTo(px(18.32f), py(5.72f));
    right_wing.cubicTo(px(19.12f), py(4.88f), px(20.5f), py(5.45f), px(20.5f),
                       py(6.6f));
    right_wing.lineTo(px(20.5f), py(18.2f));
    right_wing.cubicTo(px(20.5f), py(18.94f), px(19.9f), py(19.5f), px(19.0f),
                       py(19.5f));
    right_wing.cubicTo(px(18.1f), py(19.5f), px(17.5f), py(18.94f), px(17.5f),
                       py(18.2f));
    right_wing.close();

    cc::PaintFlags right_flags;
    right_flags.setAntiAlias(true);
    right_flags.setStyle(cc::PaintFlags::kFill_Style);
    right_flags.setColor(fg);
    canvas->DrawPath(right_wing.detach(), right_flags);

    // Optical prism diamond spark in upper V-notch
    SkPathBuilder spark;
    spark.moveTo(px(12.0f), py(3.2f));
    spark.lineTo(px(13.7f), py(5.3f));
    spark.lineTo(px(12.0f), py(7.4f));
    spark.lineTo(px(10.3f), py(5.3f));
    spark.close();

    cc::PaintFlags spark_flags;
    spark_flags.setAntiAlias(true);
    spark_flags.setStyle(cc::PaintFlags::kFill_Style);
    spark_flags.setColor(accent);
    canvas->DrawPath(spark.detach(), spark_flags);
  }
};

BEGIN_METADATA(MdrHubButton)
END_METADATA

namespace {

constexpr int kPillHeight = 26;
constexpr float kPillRadius = 13.0f;

std::string FormatSpeedShort(int64_t bps) {
  if (bps <= 0) {
    return "0B";
  }
  char buf[32];
  if (bps < 1024) {
    std::snprintf(buf, sizeof(buf), "%lldB", static_cast<long long>(bps));
    return buf;
  }
  if (bps < 1024 * 1024) {
    std::snprintf(buf, sizeof(buf), "%.0fK", static_cast<double>(bps) / 1024.0);
    return buf;
  }
  if (bps < 1024LL * 1024 * 1024) {
    std::snprintf(buf, sizeof(buf), "%.1fM",
                  static_cast<double>(bps) / (1024.0 * 1024.0));
    return buf;
  }
  std::snprintf(buf, sizeof(buf), "%.1fG",
                static_cast<double>(bps) / (1024.0 * 1024.0 * 1024.0));
  return buf;
}

std::string FormatSpeedFull(int64_t bps) {
  if (bps <= 0) {
    return "0 B/s";
  }
  char buf[32];
  if (bps < 1024) {
    std::snprintf(buf, sizeof(buf), "%lld B/s", static_cast<long long>(bps));
    return buf;
  }
  if (bps < 1024 * 1024) {
    std::snprintf(buf, sizeof(buf), "%.1f KB/s",
                  static_cast<double>(bps) / 1024.0);
    return buf;
  }
  std::snprintf(buf, sizeof(buf), "%.2f MB/s",
                static_cast<double>(bps) / (1024.0 * 1024.0));
  return buf;
}

std::u16string ModeDisplayName(const std::string& mode) {
  if (mode == "global") {
    return u"\u5168\u5C40\u4EE3\u7406";
  }
  if (mode == "direct") {
    return u"\u5168\u5C40\u76F4\u8FDE";
  }
  return u"\u89C4\u5219\u5206\u6D41";
}

const char* ShaderShortName(int preset_id) {
  switch (preset_id) {
    case 1:
      return "墨水屏";
    case 2:
      return "复古";
    case 3:
      return "毛玻璃";
    case 4:
    case 5:
    case 6:
      return "色觉";
    case 7:
    case 8:
    case 9:
      return "色盲辅助";
    case 10:
      return "暖纸";
    default:
      return "";
  }
}

bool IsHighSurrogate(char16_t ch) {
  return ch >= 0xD800 && ch <= 0xDBFF;
}

bool IsLowSurrogate(char16_t ch) {
  return ch >= 0xDC00 && ch <= 0xDFFF;
}

bool IsRegionalIndicator(const std::u16string& s, size_t i) {
  return i + 1 < s.size() && s[i] == 0xD83C && s[i + 1] >= 0xDDE6 &&
         s[i + 1] <= 0xDDFF;
}

// Advances one display cluster (surrogate pair, flag pair, or BMP char +
// optional variation selector) so truncation never splits UTF-8/UTF-16 glyphs.
size_t NextClusterEnd(const std::u16string& s, size_t i) {
  if (i >= s.size()) {
    return s.size();
  }
  size_t end = i + 1;
  if (IsRegionalIndicator(s, i)) {
    end = i + 2;
    if (IsRegionalIndicator(s, end)) {
      end += 2;
    }
    return end;
  }
  if (IsHighSurrogate(s[i]) && end < s.size() && IsLowSurrogate(s[end])) {
    ++end;
  }
  while (end < s.size() && (s[end] == 0xFE0F || s[end] == 0xFE0E)) {
    ++end;
  }
  return end;
}

std::u16string TruncateDisplayClusters(const std::u16string& s,
                                       size_t max_clusters) {
  size_t pos = 0;
  size_t count = 0;
  size_t last_fit_pos = 0;
  while (pos < s.size()) {
    const size_t next = NextClusterEnd(s, pos);
    ++count;
    if (count < max_clusters) {
      last_fit_pos = next;
    }
    pos = next;
    if (count > max_clusters) {
      return s.substr(0, last_fit_pos) + u"\u2026";
    }
  }
  return s;
}

std::unique_ptr<MdrTonalPillButton> MakeTonalPill(
    views::Button::PressedCallback cb,
    const std::u16string& text,
    const std::u16string& tooltip,
    ui::ColorId bg_color,
    ui::ColorId fg_color) {
  auto btn = std::make_unique<MdrTonalPillButton>(std::move(cb), text);
  btn->SetTooltipText(tooltip);
  btn->SetHorizontalAlignment(gfx::ALIGN_CENTER);
  btn->SetMinSize(gfx::Size(28, kPillHeight));
  btn->SetMaxSize(gfx::Size(172, kPillHeight));
  btn->SetBorder(views::CreateEmptyBorder(gfx::Insets::VH(0, 9)));
  btn->SetBackground(views::CreateRoundedRectBackground(bg_color, kPillRadius));
  btn->SetEnabledTextColors(fg_color);
  btn->SetFocusBehavior(views::View::FocusBehavior::ACCESSIBLE_ONLY);
  views::InstallRoundRectHighlightPathGenerator(btn.get(), gfx::Insets(),
                                                kPillRadius);
  return btn;
}

}  // namespace

MdrStatusPillsView::MdrStatusPillsView(BrowserWindowInterface* browser)
    : browser_(browser) {
  auto* layout = SetLayoutManager(std::make_unique<views::BoxLayout>(
      views::BoxLayout::Orientation::kHorizontal, gfx::Insets::VH(0, 2), 6));
  layout->set_cross_axis_alignment(
      views::BoxLayout::CrossAxisAlignment::kCenter);

  proxy_pill_ = AddChildView(std::make_unique<MdrProxyCapsuleButton>(
      base::BindRepeating(&MdrStatusPillsView::OnProxyClicked,
                          base::Unretained(this))));

  record_pill_ = AddChildView(MakeTonalPill(
      base::BindRepeating(&MdrStatusPillsView::OnRecordClicked,
                          base::Unretained(this)),
      u"", u"正在录屏",
      ui::kColorSysErrorContainer, ui::kColorSysOnErrorContainer));
  record_pill_->SetVisible(false);

  mode_pill_ = AddChildView(MakeTonalPill(
      base::BindRepeating(&MdrStatusPillsView::OnModeClicked,
                          base::Unretained(this)),
      u"", u"当前模式", ui::kColorSysTertiaryContainer,
      ui::kColorSysOnTertiaryContainer));
  mode_pill_->SetVisible(false);

  matrix_pill_ = AddChildView(MakeTonalPill(
      base::BindRepeating(&MdrStatusPillsView::OnMatrixClicked,
                          base::Unretained(this)),
      u"", u"Matrix", ui::kColorSysPrimary, ui::kColorSysOnPrimary));
  matrix_pill_->SetVisible(false);

  shields_pill_ = AddChildView(std::make_unique<MdrShieldsPillButton>(
      base::BindRepeating(&MdrStatusPillsView::OnShieldsClicked,
                          base::Unretained(this)),
      base::BindRepeating(&MdrStatusPillsView::RefreshHoverMemoryTooltip,
                          base::Unretained(this))));
  shields_pill_allowed_ = false;
  shields_pill_->SetVisible(false);

  mdr_hub_btn_ = AddChildView(std::make_unique<MdrHubButton>(
      base::BindRepeating(&MdrStatusPillsView::OnHubClicked,
                          base::Unretained(this))));

  OnFontsChanged();
  UpdateProxyLabel();
  font_sub_ = MdrFontManager::GetInstance()->AddFontsChangedCallback(
      base::BindRepeating(&MdrStatusPillsView::OnFontsChanged,
                          base::Unretained(this)));

  if (browser_ && browser_->GetTabStripModel()) {
    browser_->GetTabStripModel()->AddObserver(this);
    Observe(browser_->GetTabStripModel()->GetActiveWebContents());
  }

  Profile* profile = browser_ ? browser_->GetProfile() : nullptr;
  matrix_unread_sub_ = ObserveMatrixUnread(
      profile, base::BindRepeating(&MdrStatusPillsView::UpdateMatrixPill,
                                   base::Unretained(this)));
  if (profile && profile->GetPrefs()) {
    pref_registrar_.Init(profile->GetPrefs());
    auto on_pref = base::BindRepeating(
        &MdrStatusPillsView::OnKernelPrefsChanged, base::Unretained(this));
    pref_registrar_.Add(prefs::kMdrShaderPresetId, on_pref);
    pref_registrar_.Add(prefs::kMdrTimeDilation, on_pref);
    pref_registrar_.Add(prefs::kMdrHudEnabled, on_pref);
    OnKernelPrefsChanged();

    auto on_shields_pref = base::BindRepeating(
        &MdrStatusPillsView::OnShieldsPrefsChanged, base::Unretained(this));
    pref_registrar_.Add(prefs::kMdrShieldsEnabled, on_shields_pref);
    pref_registrar_.Add(prefs::kMdrShieldsPausedHosts, on_shields_pref);
    OnShieldsPrefsChanged();
  }

  if (MdrCoreService* core = MdrCoreServiceFactory::GetForProfile(profile)) {
    core_event_sub_ = core->AddEventListener(base::BindRepeating(
        &MdrStatusPillsView::OnCoreEvent, base::Unretained(this)));
    if (!core->recording_status().empty()) {
      OnCoreEvent("record:status",
                  base::Value(core->recording_status().Clone()));
    }
  }

  // Light asynchronous Mihomo node poll every 10s (non-blocking).
  proxy_poll_timer_.Start(FROM_HERE, base::Seconds(10), this,
                          &MdrStatusPillsView::PollProxyStatus);
  PollProxyStatus();
}

MdrStatusPillsView::~MdrStatusPillsView() {
  if (browser_ && browser_->GetTabStripModel()) {
    browser_->GetTabStripModel()->RemoveObserver(this);
  }
  Observe(nullptr);
}

void MdrStatusPillsView::OnThemeChanged() {
  views::View::OnThemeChanged();
  if (proxy_pill_) {
    proxy_pill_->RefreshTheme();
  }
  if (record_pill_) {
    record_pill_->SetBackground(views::CreateRoundedRectBackground(
        ui::kColorSysErrorContainer, kPillRadius));
    record_pill_->SetEnabledTextColors(ui::kColorSysOnErrorContainer);
  }
  if (mode_pill_) {
    mode_pill_->SetBackground(views::CreateRoundedRectBackground(
        ui::kColorSysTertiaryContainer, kPillRadius));
    mode_pill_->SetEnabledTextColors(ui::kColorSysOnTertiaryContainer);
  }
  if (shields_pill_) {
    shields_pill_->RefreshTheme();
  }
  if (mdr_hub_btn_) {
    mdr_hub_btn_->SchedulePaint();
  }
}

void MdrStatusPillsView::SetProxyPillVisible(bool visible) {
  proxy_pill_allowed_ = visible;
  if (proxy_pill_) {
    proxy_pill_->SetVisible(proxy_pill_allowed_);
  }
}

void MdrStatusPillsView::SetShieldsPillVisible(bool /*visible*/) {
  // Kept hidden in toolbar to avoid chrome clutter; Shields runs silently in
  // the background and remains configurable in Settings.
  shields_pill_allowed_ = false;
  if (shields_pill_) {
    shields_pill_->SetVisible(false);
  }
}

void MdrStatusPillsView::UpdateShieldsBlockedCount(int count) {
  const int clamped = std::max(0, count);
  if (const int tab_id = GetActiveTabId(); tab_id > 0) {
    tab_blocked_counts_[tab_id] = clamped;
  }
  if (const std::string host = GetActiveHost(); !host.empty()) {
    host_blocked_counts_[host] = clamped;
  }
  UpdateShieldsPill();
}

void MdrStatusPillsView::OnTabStripModelChanged(
    TabStripModel* /*tab_strip_model*/,
    const TabStripModelChange& change,
    const TabStripSelectionChange& selection) {
  if (change.type() == TabStripModelChange::kRemoved) {
    for (const auto& removed : change.GetRemove()->contents) {
      if (removed.contents) {
        const int removed_id =
            sessions::SessionTabHelper::IdForTab(removed.contents).id();
        if (removed_id > 0) {
          tab_blocked_counts_.erase(removed_id);
        }
      }
    }
  }
  if (selection.active_tab_changed()) {
    Observe(selection.new_contents);
    UpdateShieldsPill();
  }
}

void MdrStatusPillsView::PrimaryPageChanged(content::Page& /*page*/) {
  if (const int tab_id = GetActiveTabId(); tab_id > 0) {
    tab_blocked_counts_.erase(tab_id);
  }
  if (const std::string host = GetActiveHost(); !host.empty()) {
    host_blocked_counts_.erase(host);
  }
  UpdateShieldsPill();
}

void MdrStatusPillsView::OnProxyClicked() {
  if (!browser_) {
    return;
  }
  Profile* profile = browser_->GetProfile();
  if (MdrCoreService* core = MdrCoreServiceFactory::GetForProfile(profile);
      core && core->shell_delegate() &&
      core->shell_delegate()->OpenUrlSmart(profile, GURL("mdr://proxy/"),
                                           /*foreground=*/true)) {
    return;
  }
  chrome::AddTabAt(browser_, GURL("mdr://proxy/"), /*index=*/-1,
                   /*foreground=*/true);
}

void MdrStatusPillsView::OnRecordClicked() {
  Profile* profile = browser_ ? browser_->GetProfile() : nullptr;
  if (MdrCoreService* core = MdrCoreServiceFactory::GetForProfile(profile);
      core && core->shell_delegate()) {
    core->shell_delegate()->OpenSideSheet(profile, "record");
    return;
  }
  OnSideSheetClicked();
}

void MdrStatusPillsView::OnMatrixClicked() {
  Profile* profile = browser_ ? browser_->GetProfile() : nullptr;
  if (auto* core = MdrCoreServiceFactory::GetForProfile(profile);
      core && core->shell_delegate()) {
    core->shell_delegate()->ShowMatrix(profile, {});
  }
}

void MdrStatusPillsView::UpdateMatrixPill(int count) {
  if (count > 0) {
    const std::u16string number = base::NumberToString16(count);
    matrix_pill_->SetText(count > 99 ? u"Matrix 99+" : u"Matrix " + number);
    matrix_pill_->SetTooltipText(u"Matrix · " + number + u" 条未读消息");
  }
  matrix_pill_->SetVisible(count > 0);
}

void MdrStatusPillsView::OnModeClicked() {
  Profile* profile = browser_ ? browser_->GetProfile() : nullptr;
  if (MdrCoreService* core = MdrCoreServiceFactory::GetForProfile(profile);
      core && core->shell_delegate()) {
    core->shell_delegate()->OpenSideSheet(profile, "kernel");
    return;
  }
  OnSideSheetClicked();
}

void MdrStatusPillsView::OnShieldsClicked() {
  if (!browser_) {
    return;
  }
  Profile* profile = browser_->GetProfile();
  PrefService* prefs = profile ? profile->GetPrefs() : nullptr;
  const std::string host = GetActiveHost();

  // On internal pages (mdr://, chrome://) open Settings > Shields.
  if (!prefs || host.empty()) {
    chrome::AddTabAt(browser_, GURL("mdr://settings/"), /*index=*/-1,
                     /*foreground=*/true);
    return;
  }

  const base::ListValue& current_paused =
      prefs->GetList(prefs::kMdrShieldsPausedHosts);
  base::ListValue next_paused;
  bool was_paused = false;
  for (const base::Value& entry : current_paused) {
    if (entry.is_string() &&
        base::EqualsCaseInsensitiveASCII(entry.GetString(), host)) {
      was_paused = true;
      continue;
    }
    next_paused.Append(entry.Clone());
  }
  if (!was_paused) {
    next_paused.Append(host);
  }

  base::DictValue shields_patch;
  shields_patch.Set("pausedHosts", std::move(next_paused));
  base::DictValue patch;
  patch.Set("shields", std::move(shields_patch));
  base::DictValue updated = prefs::UpdateSettingsSnapshot(prefs, patch);

  if (MdrCoreService* core = MdrCoreServiceFactory::GetForProfile(profile)) {
    core->BroadcastEvent("settings:changed", base::Value(std::move(updated)));
    base::DictValue evt;
    evt.Set("host", host);
    evt.Set("paused", !was_paused);
    core->BroadcastEvent("shields:changed", base::Value(std::move(evt)));
  }
  UpdateShieldsPill();
}

void MdrStatusPillsView::OnSideSheetClicked() {
  if (!browser_) {
    return;
  }
  if (SidePanelUI* side_panel_ui = SidePanelUI::From(browser_)) {
    side_panel_ui->Toggle(SidePanelEntryKey(SidePanelEntryId::kMdrSideSheet),
                          SidePanelOpenTrigger::kPinnedEntryToolbarButton);
  }
}

void MdrStatusPillsView::OnHubClicked() {
  if (!browser_ || !mdr_hub_btn_) {
    return;
  }
  MdrHubBubble::Toggle(browser_, mdr_hub_btn_);
  if (!MdrHubBubble::IsOpen()) {
    if (views::InkDropHost* host = views::InkDrop::Get(mdr_hub_btn_)) {
      if (views::InkDrop* ink_drop = host->GetInkDrop()) {
        ink_drop->SetHovered(false);
        ink_drop->SetFocused(false);
        ink_drop->AnimateToState(views::InkDropState::HIDDEN);
      }
    }
    mdr_hub_btn_->SetState(views::Button::STATE_NORMAL);
    mdr_hub_btn_->SchedulePaint();
  }
}

void MdrStatusPillsView::OnCoreEvent(const std::string& channel,
                                     const base::Value& payload) {
  if (!payload.is_dict()) {
    return;
  }
  const base::DictValue& dict = payload.GetDict();
  if (channel == "proxy:traffic" || channel == "proxy:state") {
    const bool running = dict.FindBool("running").value_or(true);
    const bool connected = dict.FindBool("connected").value_or(running);
    proxy_starting_ = dict.FindBool("starting").value_or(false);
    proxy_running_ = running && connected;
    if (const std::string* mode = dict.FindString("mode");
        mode && !mode->empty()) {
      proxy_mode_ = *mode;
    }
    if (auto tun = dict.FindBool("tunEnabled")) {
      proxy_tun_ = *tun;
    }
    if (auto delay = dict.FindInt("activeNodeDelayMs")) {
      proxy_delay_ms_ = *delay;
    }
    if (!proxy_running_) {
      proxy_node_ = "DIRECT";
      upload_bps_ = 0;
      download_bps_ = 0;
      proxy_delay_ms_ = -1;
    } else {
      if (const std::string* node = dict.FindString("activeNode");
          node && !node->empty()) {
        proxy_node_ = *node;
      }
      if (auto up = dict.FindDouble("uploadBps")) {
        upload_bps_ = static_cast<int64_t>(*up);
      }
      if (auto down = dict.FindDouble("downloadBps")) {
        download_bps_ = static_cast<int64_t>(*down);
      }
    }
    UpdateProxyLabel();
  } else if (channel == "record:status") {
    recording_active_ = dict.FindBool("active").value_or(false);
    recording_paused_ = dict.FindBool("paused").value_or(false);
    if (recording_active_) {
      const int elapsed = std::max(0, dict.FindInt("elapsedSec").value_or(0));
      char buf[24];
      if (elapsed >= 3600) {
        std::snprintf(buf, sizeof(buf), "%d:%02d:%02d", elapsed / 3600,
                      (elapsed % 3600) / 60, elapsed % 60);
      } else {
        std::snprintf(buf, sizeof(buf), "%02d:%02d", elapsed / 60,
                      elapsed % 60);
      }
      const std::string prefix = recording_paused_ ? "❚❚ " : "● ";
      const std::string* badge = dict.FindString("badge");
      if (badge && !badge->empty()) {
        recording_label_ = prefix + std::string(buf) + " · " + *badge;
      } else {
        recording_label_ = prefix + std::string(buf);
      }
    } else {
      recording_label_.clear();
    }
    UpdateRecordPill();
  } else if (channel == "focus:timer") {
    const bool running = dict.FindBool("running").value_or(false);
    const int remaining_sec = dict.FindInt("remainingSec").value_or(0);
    if (running && remaining_sec > 0) {
      char buf[16];
      std::snprintf(buf, sizeof(buf), "%02d:%02d", remaining_sec / 60,
                    remaining_sec % 60);
      focus_label_ = buf;
    } else {
      focus_label_.clear();
    }
    UpdateModePill();
  } else if (channel == "shader:changed") {
    shader_preset_id_ = dict.FindInt("presetId").value_or(0);
    UpdateModePill();
  } else if (channel == "godmode:changed") {
    god_mode_active_ = dict.FindBool("enabled").value_or(false);
    UpdateModePill();
  } else if (channel == "shields:blocked" || channel == "shields:stats" ||
             channel == "shields:changed") {
    if (auto enabled = dict.FindBool("enabled")) {
      shields_global_enabled_ = *enabled;
    }

    auto read_non_neg_count = [&](const char* key) -> std::optional<int> {
      if (auto v = dict.FindInt(key)) {
        return std::max(0, *v);
      }
      if (auto vd = dict.FindDouble(key)) {
        return std::max(0, static_cast<int>(*vd));
      }
      return std::nullopt;
    };

    const std::optional<int> explicit_count =
        read_non_neg_count("tabBlocked")
            .or_else([&] { return read_non_neg_count("pageBlockedCount"); })
            .or_else([&] { return read_non_neg_count("blockedCount"); });

    int event_tab_id = 0;
    if (auto tid = dict.FindInt("tabId")) {
      event_tab_id = *tid;
    } else if (auto tid_d = dict.FindDouble("tabId")) {
      event_tab_id = static_cast<int>(*tid_d);
    }

    if (event_tab_id > 0) {
      if (explicit_count.has_value()) {
        tab_blocked_counts_[event_tab_id] = *explicit_count;
      } else if (channel == "shields:blocked") {
        tab_blocked_counts_[event_tab_id] += 1;
      }
    }

    // For `shields:blocked`, `host` is the blocked ad/tracker domain and
    // `pageHost` is the active site. Never credit blocked ad hosts to the
    // page host bucket; fall back to `host` only for `shields:stats`/
    // `shields:changed` payloads that omit `pageHost`.
    const std::string* page_host = dict.FindString("pageHost");
    if ((!page_host || page_host->empty()) && channel != "shields:blocked") {
      page_host = dict.FindString("host");
    }
    if (page_host && !page_host->empty()) {
      const std::string lower_page_host = base::ToLowerASCII(*page_host);
      if (explicit_count.has_value()) {
        host_blocked_counts_[lower_page_host] = *explicit_count;
      } else if (channel == "shields:blocked" && event_tab_id <= 0) {
        host_blocked_counts_[lower_page_host] += 1;
      }
    }
    UpdateShieldsPill();
  } else if (channel == "memory:stats") {
    if (const base::DictValue* summary = dict.FindDict("summary")) {
      if (auto sleeping = summary->FindInt("sleepingTabs")) {
        sleeping_tabs_count_ = std::max(0, *sleeping);
      }
    } else if (auto sleeping = dict.FindInt("sleepingTabs")) {
      sleeping_tabs_count_ = std::max(0, *sleeping);
    }
  }
}

void MdrStatusPillsView::OnKernelPrefsChanged() {
  Profile* profile = browser_ ? browser_->GetProfile() : nullptr;
  const PrefService* prefs = profile ? profile->GetPrefs() : nullptr;
  if (!prefs) {
    return;
  }
  shader_preset_id_ = prefs->GetInteger(prefs::kMdrShaderPresetId);
  time_dilation_ = prefs->GetDouble(prefs::kMdrTimeDilation);
  UpdateModePill();
}

void MdrStatusPillsView::OnShieldsPrefsChanged() {
  Profile* profile = browser_ ? browser_->GetProfile() : nullptr;
  const PrefService* prefs = profile ? profile->GetPrefs() : nullptr;
  if (!prefs) {
    return;
  }
  shields_global_enabled_ = prefs->GetBoolean(prefs::kMdrShieldsEnabled);
  UpdateShieldsPill();
}

void MdrStatusPillsView::OnFontsChanged() {
  const gfx::FontList base_ui = MdrFontManager::GetInstance()->GetUiFontList(0);
  const gfx::FontList node_font =
      base_ui.DeriveWithSizeDelta(12 - base_ui.GetFontSize())
          .DeriveWithWeight(gfx::Font::Weight::MEDIUM);
  const gfx::FontList speed_font =
      MdrFontManager::GetInstance()
          ->GetNumericFontList(10)
          .DeriveWithWeight(gfx::Font::Weight::NORMAL);
  const gfx::FontList mode_numeric =
      MdrFontManager::GetInstance()->GetNumericFontList(11);
  if (proxy_pill_) {
    proxy_pill_->SetFonts(node_font, speed_font);
  }
  if (mode_pill_) {
    mode_pill_->SetPillFontList(mode_numeric);
  }
  if (record_pill_) {
    record_pill_->SetPillFontList(mode_numeric);
  }
  if (matrix_pill_) {
    matrix_pill_->SetPillFontList(node_font);
  }
  if (shields_pill_) {
    shields_pill_->SetCountFont(mode_numeric);
  }
}

void MdrStatusPillsView::PollProxyStatus() {
  Profile* profile = browser_ ? browser_->GetProfile() : nullptr;
  MdrCoreService* core = MdrCoreServiceFactory::GetForProfile(profile);
  if (!core || !profile || !profile->GetPrefs()) {
    return;
  }

  // Sync directly from centralized MdrMihomoService when available (avoids
  // duplicate HTTP polling and stays accurate for built-in dynamic ports).
  if (MdrMihomoService* mihomo = core->mihomo_service()) {
    const MdrMihomoRuntimeSnapshot& snap = mihomo->snapshot();
    proxy_starting_ = snap.starting;
    proxy_running_ =
        snap.connected && (!mihomo->IsBuiltinMode() || snap.running);
    proxy_mode_ = snap.mode.empty() ? "rule" : snap.mode;
    proxy_tun_ = snap.tun_enabled;
    proxy_node_ = proxy_running_ && !snap.active_node.empty()
                      ? snap.active_node
                      : "DIRECT";
    proxy_delay_ms_ = proxy_running_ ? snap.active_node_delay_ms : -1;
    upload_bps_ = proxy_running_ ? snap.upload_bps : 0;
    download_bps_ = proxy_running_ ? snap.download_bps : 0;
    UpdateProxyLabel();
    return;
  }

  if (!core->http_gateway()) {
    return;
  }
  std::string endpoint =
      profile->GetPrefs()->GetString(prefs::kMdrProxyEndpoint);
  if (endpoint.empty()) {
    endpoint = "http://127.0.0.1:9090";
  }
  while (!endpoint.empty() && endpoint.back() == '/') {
    endpoint.pop_back();
  }
  const std::string secret =
      profile->GetPrefs()->GetString(prefs::kMdrProxySecret);

  MdrHttpRequest req;
  req.method = "GET";
  req.url = endpoint + "/proxies";
  req.timeout_ms = 1500;
  if (!secret.empty()) {
    req.headers.emplace_back("Authorization", "Bearer " + secret);
  }

  core->http_gateway()->SendRequest(
      std::move(req),
      base::BindOnce(
          [](base::WeakPtr<MdrStatusPillsView> self, MdrHttpResponse resp) {
            if (!self) {
              return;
            }
            if (resp.status < 200 || resp.status >= 300) {
              self->proxy_running_ = false;
              self->proxy_node_ = "DIRECT";
              self->download_bps_ = 0;
              self->UpdateProxyLabel();
              return;
            }
            self->proxy_running_ = true;
            if (auto parsed = base::JSONReader::ReadDict(
                    resp.body, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
              if (const base::DictValue* proxies = parsed->FindDict("proxies")) {
                const MdrMihomoPrimarySelection sel =
                    MdrMihomoService::ResolvePrimarySelection(
                        *proxies, self->proxy_mode_);
                if (!sel.resolved_node.empty()) {
                  self->proxy_node_ = sel.resolved_node;
                } else if (!sel.selected_node.empty()) {
                  self->proxy_node_ = sel.selected_node;
                }
              }
            }
            self->UpdateProxyLabel();
          },
          weak_factory_.GetWeakPtr()));
}

void MdrStatusPillsView::UpdateProxyLabel() {
  if (!proxy_pill_) {
    return;
  }

  MdrProxyCapsuleButton::VisualState visual_state =
      MdrProxyCapsuleButton::VisualState::kStopped;
  std::u16string top_text;
  std::u16string bottom_text;
  std::u16string up_text;
  std::u16string down_text;
  bool show_speed_icons = false;
  std::u16string tooltip;

  if (proxy_starting_) {
    visual_state = MdrProxyCapsuleButton::VisualState::kStarting;
    top_text = u"正在连接…";
    bottom_text = u"";
    tooltip = u"代理正在启动…";
  } else if (!proxy_running_) {
    visual_state = MdrProxyCapsuleButton::VisualState::kStopped;
    top_text = u"代理未开启";
    bottom_text = u"";
    tooltip = u"代理未开启";
  } else {
    if (proxy_tun_) {
      visual_state = MdrProxyCapsuleButton::VisualState::kTun;
    } else if (proxy_mode_ == "direct" || proxy_node_ == "DIRECT") {
      visual_state = MdrProxyCapsuleButton::VisualState::kDirect;
    } else {
      visual_state = MdrProxyCapsuleButton::VisualState::kProxy;
    }

    const std::u16string full_node =
        proxy_mode_ == "direct" ? u"直连模式"
                                : base::UTF8ToUTF16(proxy_node_);
    top_text = TruncateDisplayClusters(full_node, 14);
    up_text = base::UTF8ToUTF16(FormatSpeedShort(upload_bps_));
    down_text = base::UTF8ToUTF16(FormatSpeedShort(download_bps_));
    show_speed_icons = true;

    tooltip = full_node;
    if (proxy_mode_ != "direct" && proxy_delay_ms_ >= 0) {
      tooltip += u" (" + base::NumberToString16(proxy_delay_ms_) + u" ms)";
    }
    tooltip += u"\n" + ModeDisplayName(proxy_mode_);
    if (proxy_tun_) {
      tooltip += u" · 全局";
    }
    tooltip += u"\n↑ " + base::UTF8ToUTF16(FormatSpeedFull(upload_bps_)) +
               u"  ↓ " + base::UTF8ToUTF16(FormatSpeedFull(download_bps_));
  }

  proxy_pill_->UpdateContent(visual_state, top_text, bottom_text, up_text,
                             down_text, show_speed_icons, tooltip);
  proxy_pill_->SetVisible(proxy_pill_allowed_);
}

void MdrStatusPillsView::UpdateRecordPill() {
  if (!record_pill_) {
    return;
  }
  const bool show = recording_active_ && !recording_label_.empty();
  record_pill_->SetText(base::UTF8ToUTF16(recording_label_));
  record_pill_->SetTooltipText(recording_paused_ ? u"录屏已暂停" : u"正在录屏");
  record_pill_->SetVisible(show);
}

void MdrStatusPillsView::UpdateModePill() {
  if (!mode_pill_) {
    return;
  }
  std::string badge;
  if (!focus_label_.empty()) {
    badge = focus_label_;
  } else if (std::abs(time_dilation_ - 1.0) > 0.02) {
    char buf[16];
    std::snprintf(buf, sizeof(buf), "%.2gx", time_dilation_);
    badge = buf;
  } else if (shader_preset_id_ > 0) {
    badge = ShaderShortName(shader_preset_id_);
  } else if (god_mode_active_) {
    badge = "解除限制";
  }

  const bool show = !badge.empty();
  mode_pill_->SetText(base::UTF8ToUTF16(badge));
  mode_pill_->SetVisible(show);
}

std::string MdrStatusPillsView::GetActiveHost() const {
  if (!web_contents()) {
    return std::string();
  }
  const GURL& url = web_contents()->GetLastCommittedURL();
  if (!url.is_valid() || !url.SchemeIsHTTPOrHTTPS()) {
    return std::string();
  }
  return base::ToLowerASCII(url.host());
}

int MdrStatusPillsView::GetActiveTabId() const {
  if (!web_contents()) {
    return 0;
  }
  return sessions::SessionTabHelper::IdForTab(web_contents()).id();
}

bool MdrStatusPillsView::IsHostPausedByShields(const std::string& host) const {
  if (host.empty() || !browser_ || !browser_->GetProfile() ||
      !browser_->GetProfile()->GetPrefs()) {
    return false;
  }
  const base::ListValue& paused = browser_->GetProfile()->GetPrefs()->GetList(
      prefs::kMdrShieldsPausedHosts);
  for (const base::Value& entry : paused) {
    if (entry.is_string() &&
        base::EqualsCaseInsensitiveASCII(entry.GetString(), host)) {
      return true;
    }
  }
  return false;
}

void MdrStatusPillsView::RefreshHoverMemoryTooltip() {
  UpdateShieldsPill();
}

void MdrStatusPillsView::UpdateShieldsPill() {
  if (!shields_pill_) {
    return;
  }
  shields_pill_->SetVisible(false);
}

BEGIN_METADATA(MdrStatusPillsView)
END_METADATA

}  // namespace mdr
