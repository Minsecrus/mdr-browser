// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/ui/mdr_theme_tinter.h"

#include <algorithm>
#include <cstdint>

#include "base/functional/bind.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/mdr_prefs.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/themes/theme_service.h"
#include "chrome/browser/themes/theme_service_factory.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "chrome/browser/ui/views/frame/browser_view.h"
#include "chrome/browser/ui/views/frame/browser_widget.h"
#include "content/public/browser/web_contents.h"
#include "ui/base/mojom/themes.mojom.h"
#include "ui/color/color_id.h"
#include "ui/color/color_provider.h"
#include "ui/gfx/animation/animation.h"
#include "ui/gfx/animation/tween.h"
#include "ui/views/widget/widget.h"

namespace mdr {

namespace {

// Bright warm-ivory paper seed color matching mdr-ui/src/shared/hct-theme.ts.
constexpr SkColor kWarmPaperSeedColor = SkColorSetRGB(0xBA, 0xB0, 0x9E);
// Default Material Blue baseline fallback when no seed color is configured.
constexpr SkColor kDefaultSeedColor = SkColorSetRGB(0x1A, 0x73, 0xE8);

// Smooth local tint interpolation timing (ADR-0002 D5.4: 150-200ms).
// 22ms tick yields ~8 smooth steps over 180ms, keeping ColorProvider cache
// allocations minimal while feeling fluid on high-refresh displays.
constexpr base::TimeDelta kTintTransitionDuration = base::Milliseconds(180);
constexpr base::TimeDelta kTintTransitionTickInterval = base::Milliseconds(22);

}  // namespace

DEFINE_USER_DATA(MdrThemeTinter);

// static
MdrThemeTinter* MdrThemeTinter::From(BrowserWindowInterface* browser) {
  return browser ? Get(browser->GetUnownedUserDataHost()) : nullptr;
}

MdrThemeTinter::MdrThemeTinter(BrowserWindowInterface* browser)
    : browser_(browser),
      scoped_unowned_user_data_(browser->GetUnownedUserDataHost(), *this) {
  EnsureWidgetObserved();

  if (TabStripModel* model = browser_->GetTabStripModel()) {
    model->AddObserver(this);
    Observe(model->GetActiveWebContents());
  }

  Profile* profile = browser_->GetProfile();
  if (profile && profile->GetPrefs()) {
    ApplyThemeFromSettings(prefs::GetSettingsSnapshot(profile->GetPrefs()));
  }
  if (MdrCoreService* core = MdrCoreServiceFactory::GetForProfile(profile)) {
    core_event_sub_ = core->AddEventListener(base::BindRepeating(
        &MdrThemeTinter::OnCoreEvent, base::Unretained(this)));
  }
}

MdrThemeTinter::~MdrThemeTinter() {
  anim_timer_.Stop();
  widget_observation_.Reset();
  if (browser_ && browser_->GetTabStripModel()) {
    browser_->GetTabStripModel()->RemoveObserver(this);
  }
  Observe(nullptr);
}

// static
std::optional<SkColor> MdrThemeTinter::ParseHexColor(const std::string& hex) {
  std::string clean = hex;
  if (!clean.empty() && clean.front() == '#') {
    clean.erase(clean.begin());
  }
  if (clean.size() != 6) {
    return std::nullopt;
  }
  uint32_t rgb = 0;
  if (!base::HexStringToUInt(clean, &rgb)) {
    return std::nullopt;
  }
  return SkColorSetRGB((rgb >> 16) & 0xFF, (rgb >> 8) & 0xFF, rgb & 0xFF);
}

void MdrThemeTinter::OnCoreEvent(const std::string& channel,
                                 const base::Value& payload) {
  if (channel == "settings:changed" && payload.is_dict()) {
    ApplyThemeFromSettings(payload.GetDict());
  }
}

void MdrThemeTinter::ApplyThemeFromSettings(
    const base::DictValue& settings_snapshot) {
  adaptive_topbar_enabled_ =
      settings_snapshot.FindBool("adaptiveTopbar").value_or(true);

  if (const base::DictValue* theme = settings_snapshot.FindDict("theme")) {
    if (const std::string* mode = theme->FindString("mode")) {
      theme_mode_ = *mode;
    }
    if (const std::string* seed = theme->FindString("seedColor")) {
      base_seed_color_ = ParseHexColor(*seed);
    } else if (theme->contains("seedColor") &&
               theme->Find("seedColor")->is_none()) {
      base_seed_color_ = std::nullopt;
    }
    if (auto adaptive = theme->FindBool("adaptiveSiteColor")) {
      adaptive_topbar_enabled_ = adaptive_topbar_enabled_ && *adaptive;
    }
    if (auto reduced = theme->FindBool("reducedMotion")) {
      reduced_motion_ = *reduced;
    }
  }

  // Only mutate global ThemeService when the user's base theme mode or seed
  // color actually differs from current ThemeService prefs. Tab switches NEVER
  // call ThemeService setters.
  Profile* profile = browser_ ? browser_->GetProfile() : nullptr;
  ThemeService* theme_service =
      profile ? ThemeServiceFactory::GetForProfile(profile) : nullptr;
  if (theme_service) {
    ThemeService::BrowserColorScheme desired_scheme =
        ThemeService::BrowserColorScheme::kSystem;
    if (theme_mode_ == "dark") {
      desired_scheme = ThemeService::BrowserColorScheme::kDark;
    } else if (theme_mode_ == "light" || theme_mode_ == "paper") {
      desired_scheme = ThemeService::BrowserColorScheme::kLight;
    }
    if (theme_service->GetBrowserColorScheme() != desired_scheme) {
      theme_service->SetBrowserColorScheme(desired_scheme);
    }

    std::optional<SkColor> desired_base_color = base_seed_color_;
    ui::mojom::BrowserColorVariant desired_variant =
        ui::mojom::BrowserColorVariant::kTonalSpot;
    if (theme_mode_ == "paper") {
      desired_base_color = kWarmPaperSeedColor;
      desired_variant = ui::mojom::BrowserColorVariant::kNeutral;
    }

    if (desired_base_color.has_value()) {
      if (theme_service->GetUserColor() != desired_base_color ||
          theme_service->GetBrowserColorVariant() != desired_variant) {
        theme_service->SetUserColorAndBrowserColorVariant(*desired_base_color,
                                                          desired_variant);
      }
    } else if (theme_service->GetUserColor().has_value()) {
      theme_service->SetUserColor(std::nullopt);
    }
  }

  // Refresh local override immediately (no lag after explicit Settings edit).
  RefreshActiveTabTint(/*animate=*/false);
}

void MdrThemeTinter::OnTabStripModelChanged(
    TabStripModel* tab_strip_model,
    const TabStripModelChange& /*change*/,
    const TabStripSelectionChange& selection) {
  if (selection.active_tab_changed()) {
    ObserveActiveWebContents(selection.new_contents);
  }
}

void MdrThemeTinter::ObserveActiveWebContents(content::WebContents* contents) {
  Observe(contents);
  RefreshActiveTabTint(/*animate=*/true);
}

void MdrThemeTinter::DidChangeThemeColor() {
  RefreshActiveTabTint(/*animate=*/true);
}

void MdrThemeTinter::PrimaryPageChanged(content::Page& /*page*/) {
  RefreshActiveTabTint(/*animate=*/true);
}

void MdrThemeTinter::OnWidgetDestroying(views::Widget* widget) {
  anim_timer_.Stop();
  widget_observation_.Reset();
}

void MdrThemeTinter::EnsureWidgetObserved() {
  views::Widget* widget = GetBrowserWidget();
  if (widget && !widget_observation_.IsObservingSource(widget)) {
    widget_observation_.Reset();
    widget_observation_.Observe(widget);
  }
}

views::Widget* MdrThemeTinter::GetBrowserWidget() const {
  if (!browser_) {
    return nullptr;
  }
  BrowserView* browser_view = BrowserView::GetBrowserViewForBrowser(browser_);
  if (!browser_view) {
    return nullptr;
  }
  views::Widget* widget = browser_view->GetWidget();
  if (!widget || widget->IsClosed()) {
    return nullptr;
  }
  return widget;
}

SkColor MdrThemeTinter::ResolveBaselineTintColor() const {
  if (theme_mode_ == "paper") {
    return kWarmPaperSeedColor;
  }
  if (base_seed_color_.has_value()) {
    return *base_seed_color_;
  }
  if (views::Widget* widget = GetBrowserWidget()) {
    if (const ui::ColorProvider* cp = widget->GetColorProvider()) {
      return cp->GetColor(ui::kColorSysPrimary);
    }
  }
  return kDefaultSeedColor;
}

void MdrThemeTinter::RefreshActiveTabTint(bool animate) {
  std::optional<SkColor> site_color;
  if (adaptive_topbar_enabled_ && web_contents()) {
    const GURL& url = web_contents()->GetLastCommittedURL();
    if (url.SchemeIsHTTPOrHTTPS()) {
      std::optional<SkColor> raw = web_contents()->GetThemeColor();
      if (raw.has_value() && SkColorGetA(*raw) >= 128) {
        site_color = SkColorSetA(*raw, SK_AlphaOPAQUE);
      }
    }
  }
  TransitionLocalTintTo(site_color, animate);
}

void MdrThemeTinter::TransitionLocalTintTo(
    std::optional<SkColor> target_site_color,
    bool animate) {
  EnsureWidgetObserved();
  views::Widget* widget = GetBrowserWidget();
  if (!widget) {
    target_site_color_ = target_site_color;
    return;
  }

  // If target hasn't changed and we're not mid-animation, skip redundant work.
  if (target_site_color == target_site_color_ && !anim_timer_.IsRunning() &&
      widget->user_color_override() == target_site_color) {
    return;
  }

  const SkColor start_color = current_displayed_override_.value_or(
      ResolveBaselineTintColor());
  const SkColor end_color =
      target_site_color.value_or(ResolveBaselineTintColor());
  target_site_color_ = target_site_color;

  const bool should_animate = animate && !reduced_motion_ &&
                              gfx::Animation::ShouldRenderRichAnimation() &&
                              widget->IsVisible() && start_color != end_color;

  if (!should_animate) {
    anim_timer_.Stop();
    ApplyLocalWidgetOverride(target_site_color_);
    return;
  }

  anim_start_color_ = start_color;
  anim_end_color_ = end_color;
  anim_start_time_ = base::TimeTicks::Now();
  if (!anim_timer_.IsRunning()) {
    anim_timer_.Start(FROM_HERE, kTintTransitionTickInterval, this,
                      &MdrThemeTinter::OnTransitionTick);
  }
}

void MdrThemeTinter::OnTransitionTick() {
  views::Widget* widget = GetBrowserWidget();
  if (!widget) {
    anim_timer_.Stop();
    return;
  }

  const base::TimeDelta elapsed = base::TimeTicks::Now() - anim_start_time_;
  const double progress = std::clamp(
      elapsed.InMillisecondsF() / kTintTransitionDuration.InMillisecondsF(),
      0.0, 1.0);

  if (progress >= 1.0) {
    anim_timer_.Stop();
    // Snap cleanly to the exact target (std::nullopt restores the unmodified
    // profile baseline theme/variant without leaving a stale override).
    ApplyLocalWidgetOverride(target_site_color_);
    return;
  }

  const double eased = gfx::Tween::CalculateValue(gfx::Tween::EASE_OUT, progress);
  const SkColor blended =
      gfx::Tween::ColorValueBetween(eased, anim_start_color_, anim_end_color_);
  ApplyLocalWidgetOverride(blended);
}

void MdrThemeTinter::ApplyLocalWidgetOverride(std::optional<SkColor> color) {
  views::Widget* widget = GetBrowserWidget();
  if (!widget) {
    return;
  }
  current_displayed_override_ = color;
  if (widget->user_color_override() != color) {
    widget->SetUserColorOverride(color);
  }
}

}  // namespace mdr
