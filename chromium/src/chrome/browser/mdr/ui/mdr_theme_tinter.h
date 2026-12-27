// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_THEME_TINTER_H_
#define CHROME_BROWSER_MDR_UI_MDR_THEME_TINTER_H_

#include <optional>
#include <string>

#include "base/callback_list.h"
#include "base/memory/raw_ptr.h"
#include "base/scoped_observation.h"
#include "base/time/time.h"
#include "base/timer/timer.h"
#include "base/values.h"
#include "chrome/browser/ui/tabs/tab_strip_model_observer.h"
#include "content/public/browser/web_contents_observer.h"
#include "third_party/skia/include/core/SkColor.h"
#include "ui/base/mojom/themes.mojom-shared.h"
#include "ui/base/unowned_user_data/scoped_unowned_user_data.h"
#include "ui/views/widget/widget_observer.h"

class BrowserWindowInterface;

namespace views {
class Widget;
}

namespace mdr {

// Applies MDR Browser's Material 3 HCT theme presets (Auto / Light / Dark /
// Warm Paper) and localized per-window Adaptive Site Dominant Theme Color
// Topbar by observing the active tab's <meta name="theme-color"> via
// WebContentsObserver::DidChangeThemeColor().
//
// ADR-0002 D5.4:
// - Global ThemeService prefs are ONLY updated when the user explicitly
//   changes base theme mode or seed color in Settings.
// - Per-tab adaptive site tinting is applied strictly locally to this window's
//   BrowserWidget via Widget::SetUserColorOverride() with a smooth 180ms
//   gfx::Tween::EASE_OUT interpolation (respecting reducedMotion), preventing
//   multi-window color bleed and full-frame repaint flicker.
class MdrThemeTinter : public TabStripModelObserver,
                       public content::WebContentsObserver,
                       public views::WidgetObserver {
 public:
  DECLARE_USER_DATA(MdrThemeTinter);

  explicit MdrThemeTinter(BrowserWindowInterface* browser);
  MdrThemeTinter(const MdrThemeTinter&) = delete;
  MdrThemeTinter& operator=(const MdrThemeTinter&) = delete;
  ~MdrThemeTinter() override;

  static MdrThemeTinter* From(BrowserWindowInterface* browser);

  // Applies global Material 3 theme mode & base seed color from a settings
  // snapshot (only mutates ThemeService when base settings actually change)
  // and refreshes this window's local adaptive site tint.
  void ApplyThemeFromSettings(const base::DictValue& settings_snapshot);

  // Re-evaluates the active tab's theme-color against adaptiveTopbar pref and
  // updates ONLY this window's local widget color override.
  void RefreshActiveTabTint(bool animate = true);

  // Returns the currently applied local per-window site color override, if any.
  std::optional<SkColor> current_local_override() const {
    return current_displayed_override_;
  }

  // TabStripModelObserver:
  void OnTabStripModelChanged(
      TabStripModel* tab_strip_model,
      const TabStripModelChange& change,
      const TabStripSelectionChange& selection) override;

  // content::WebContentsObserver:
  void DidChangeThemeColor() override;
  void PrimaryPageChanged(content::Page& page) override;

  // views::WidgetObserver:
  void OnWidgetDestroying(views::Widget* widget) override;

 private:
  void OnCoreEvent(const std::string& channel, const base::Value& payload);
  void ObserveActiveWebContents(content::WebContents* contents);
  void EnsureWidgetObserved();
  views::Widget* GetBrowserWidget() const;
  SkColor ResolveBaselineTintColor() const;
  void TransitionLocalTintTo(std::optional<SkColor> target_site_color,
                             bool animate);
  void OnTransitionTick();
  void ApplyLocalWidgetOverride(std::optional<SkColor> color);
  static std::optional<SkColor> ParseHexColor(const std::string& hex);

  raw_ptr<BrowserWindowInterface> browser_;
  bool adaptive_topbar_enabled_ = true;
  bool reduced_motion_ = false;
  std::optional<SkColor> base_seed_color_;
  std::string theme_mode_ = "system";

  // Local per-window adaptive tint animation state (never written to prefs).
  std::optional<SkColor> target_site_color_;
  std::optional<SkColor> current_displayed_override_;
  SkColor anim_start_color_ = SK_ColorTRANSPARENT;
  SkColor anim_end_color_ = SK_ColorTRANSPARENT;
  base::TimeTicks anim_start_time_;
  base::RepeatingTimer anim_timer_;

  base::ScopedObservation<views::Widget, views::WidgetObserver>
      widget_observation_{this};
  base::CallbackListSubscription core_event_sub_;
  ui::ScopedUnownedUserData<MdrThemeTinter> scoped_unowned_user_data_;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_THEME_TINTER_H_
