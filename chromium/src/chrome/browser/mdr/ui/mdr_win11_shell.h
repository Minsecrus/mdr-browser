// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_WIN11_SHELL_H_
#define CHROME_BROWSER_MDR_UI_MDR_WIN11_SHELL_H_

#include <memory>
#include <optional>
#include <string>

#include "base/callback_list.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "base/scoped_observation.h"
#include "base/timer/timer.h"
#include "base/values.h"
#include "chrome/browser/ui/tabs/tab_strip_model_observer.h"
#include "content/public/browser/web_contents_observer.h"
#include "ui/base/unowned_user_data/scoped_unowned_user_data.h"
#include "ui/events/event_observer.h"
#include "ui/views/focus/focus_manager.h"
#include "ui/views/view_observer.h"
#include "ui/views/widget/widget_observer.h"

class BrowserView;
class BrowserWindowInterface;
class Profile;

namespace ui {
class SimpleMenuModel;
}

namespace views {
class EventMonitor;
class View;
class Widget;
}  // namespace views

namespace mdr {

// Window-scoped controller for Compact Immersive Mode (ADR-0002 D5.3).
// When enabled, auto-collapses the top toolbar and vertical tab strip so web
// content fills the window, then smoothly reveals the toolbar on top-edge
// pointer hover or Omnibox focus using Material 3 Emphasized easing
// (respecting reducedMotion) and leverages Chromium 160's native vertical tab
// strip expand-on-hover on the leading edge.
class CompactModeController : public ui::EventObserver,
                              public views::FocusChangeListener,
                              public views::WidgetObserver {
 public:
  explicit CompactModeController(BrowserWindowInterface* browser);
  CompactModeController(const CompactModeController&) = delete;
  CompactModeController& operator=(const CompactModeController&) = delete;
  ~CompactModeController() override;

  void SetEnabled(bool enabled);
  bool IsEnabled() const { return enabled_; }
  void Toggle() { SetEnabled(!enabled_); }

  void SetReducedMotion(bool reduced_motion) {
    reduced_motion_ = reduced_motion;
  }

  // Returns true when BrowserView should hide the top toolbar to maximize
  // content viewport height.
  bool ShouldHideToolbar() const;

  // Immediately reveals the top toolbar (e.g., on Ctrl+L / FocusLocationBar).
  void RevealToolbarForOmniboxFocus();

  // Synchronizes reveal state when the browser enters or exits fullscreen.
  void OnFullscreenStateChanged();

  // ui::EventObserver:
  void OnEvent(const ui::Event& event) override;

  // views::FocusChangeListener:
  void OnWillChangeFocus(views::View* focused_before,
                         views::View* focused_now) override;
  void OnDidChangeFocus(views::View* focused_before,
                        views::View* focused_now) override;
  void OnFocusManagerDestroying(views::FocusManager* focus_manager) override;

  // views::WidgetObserver:
  void OnWidgetDestroying(views::Widget* widget) override;

 private:
  BrowserView* GetBrowserView() const;
  bool IsFullscreen() const;
  bool IsToolbarOrOmniboxFocused() const;
  void AttachObservers();
  void DetachObservers();
  void SetToolbarRevealed(bool revealed, bool animate);
  void ScheduleCollapseIfUnfocused();
  void OnCollapseTimerFired();
  void AnimateTopContainerEntrance();
  void ResetTopContainerLayer();

  raw_ptr<BrowserWindowInterface> browser_;
  bool enabled_ = false;
  bool top_revealed_ = true;
  bool reduced_motion_ = false;

  // Saved vertical tab strip state prior to entering compact mode so turning
  // compact mode off cleanly restores the user's previous sidebar layout.
  std::optional<bool> saved_vts_collapsed_;
  std::optional<bool> saved_vts_expand_on_hover_;

  raw_ptr<views::FocusManager> observed_focus_manager_ = nullptr;
  std::unique_ptr<views::EventMonitor> event_monitor_;
  base::OneShotTimer collapse_timer_;
  base::ScopedObservation<views::Widget, views::WidgetObserver>
      widget_observation_{this};
};

// Window-scoped coordinator for Windows 11 Modern Shell experience
// (ADR-0002 D5.1-D5.3 & D5.5):
//   - Win11 DWM Mica / Mica Alt backdrop + Immersive Dark Mode titlebar
//   - Material 3 rounded card framing around the active web viewport
//   - First-class bridge to Chromium 160 VerticalTabStripStateController
//   - Compact Immersive Mode (CompactModeController)
//   - Runtime Fluent Overlay Scrollbar toggle helper
//   - Context menu de-clutter static helper for RenderViewContextMenu
class MdrWin11Shell : public TabStripModelObserver,
                      public content::WebContentsObserver,
                      public views::ViewObserver,
                      public views::WidgetObserver {
 public:
  DECLARE_USER_DATA(MdrWin11Shell);

  struct ShellSettings {
    ShellSettings();
    ShellSettings(const ShellSettings&);
    ShellSettings& operator=(const ShellSettings&);
    ~ShellSettings();

    // "mica" | "mica_alt" | "off"
    std::string mica_mode = "mica";
    bool rounded_viewport = true;
    bool overlay_scrollbar = true;
    bool compact_mode = false;
    bool declutter_context_menu = true;
    bool reduced_motion = false;
    std::optional<bool> vertical_tabs;
    std::optional<bool> vertical_tabs_expand_on_hover;
  };

  explicit MdrWin11Shell(BrowserWindowInterface* browser);
  MdrWin11Shell(const MdrWin11Shell&) = delete;
  MdrWin11Shell& operator=(const MdrWin11Shell&) = delete;
  ~MdrWin11Shell() override;

  static MdrWin11Shell* From(BrowserWindowInterface* browser);

  // Parses shell preferences from a merged MDR settings snapshot and applies
  // them to this window (Mica, rounded viewport, vertical tabs, compact mode,
  // and overlay scrollbar).
  void ApplySettings(const base::DictValue& settings_snapshot);

  const ShellSettings& settings() const { return settings_; }

  // D5.1: Applies Windows 11 DWM Mica / Mica Alt + Immersive Dark Mode safely.
  void ApplyMicaBackdrop();

  // Static Win11 DWM helper (runtime OS-version & HRESULT safe; graceful no-op
  // on Win10 or non-Windows platforms).
  static bool ApplyWin11MicaToWidget(views::Widget* widget,
                                     const std::string& mica_mode,
                                     bool use_dark_mode,
                                     bool skip_backdrop_override = false);

  // D5.1: Applies or removes subtle Material 3 rounded card framing around
  // the active web viewport container (automatically yields in fullscreen and
  // split view).
  void ApplyViewportFraming();

  // D5.3: First-class Chromium 160 VerticalTabStripStateController bridge.
  bool IsVerticalTabsEnabled() const;
  void SetVerticalTabsEnabled(bool enabled);
  void ToggleVerticalTabs();
  bool IsVerticalTabsCollapsed() const;
  void SetVerticalTabsCollapsed(bool collapsed);
  void SetVerticalTabsExpandOnHover(bool enabled);

  // D5.3: Compact Immersive Mode controls.
  CompactModeController* compact_mode_controller() {
    return compact_mode_.get();
  }
  bool IsCompactModeEnabled() const;
  void SetCompactModeEnabled(bool enabled);
  void ToggleCompactMode();
  bool ShouldHideToolbarForCompactMode() const;
  void RevealToolbarForOmniboxFocus();

  // D5.2: Runtime Fluent Overlay Scrollbar helper.
  static void ApplyOverlayScrollbarPreference(bool enabled);
  static bool IsOverlayScrollbarEnabled();

  // D5.5: Context Menu De-clutter helpers for RenderViewContextMenu.
  // Returns true when |command_id| is a rarely-used stock Chromium clutter item
  // that should be hidden when |declutter_enabled| is true.
  static bool ShouldHideClutterContextMenuItem(int command_id,
                                               bool declutter_enabled);

  // Prunes clutter items from |model| and collapses redundant consecutive,
  // leading, or trailing separators in place.
  static void PruneClutterContextMenu(ui::SimpleMenuModel* model,
                                      bool declutter_enabled);

  // Reads the profile's declutterContextMenu setting (defaults to true).
  static bool IsContextMenuDeclutterEnabledForProfile(const Profile* profile);

  // TabStripModelObserver:
  void OnTabStripModelChanged(
      TabStripModel* tab_strip_model,
      const TabStripModelChange& change,
      const TabStripSelectionChange& selection) override;
  void OnSplitTabChanged(const SplitTabChange& change) override;

  // content::WebContentsObserver:
  void DidStartNavigation(
      content::NavigationHandle* navigation_handle) override;
  void PrimaryPageChanged(content::Page& page) override;

  // views::ViewObserver:
  void OnViewVisibilityChanged(views::View* observed_view,
                               views::View* starting_view,
                               bool visible) override;
  void OnViewIsDeleting(views::View* observed_view) override;

  // views::WidgetObserver:
  void OnWidgetThemeChanged(views::Widget* widget) override;
  void OnWidgetBoundsChanged(views::Widget* widget,
                             const gfx::Rect& new_bounds) override;
  void OnWidgetDestroying(views::Widget* widget) override;

 private:
  void OnCoreEvent(const std::string& channel, const base::Value& payload);
  void EnsureWidgetObserved();
  void ScheduleViewportFramingRefresh();
  bool IsActiveTabUnifiedHome() const;
  void BroadcastChromeColors();
  BrowserView* GetBrowserView() const;
  views::Widget* GetBrowserWidget() const;
  bool IsDarkModeActive() const;
  bool IsFrostedGlassShaderActive() const;
  void PersistShellBoolSetting(const char* key, bool value);

  raw_ptr<BrowserWindowInterface> browser_;
  ShellSettings settings_;
  bool last_fullscreen_ = false;
  bool mica_backdrop_applied_ = false;
  std::optional<bool> pending_home_navigation_;
  std::unique_ptr<CompactModeController> compact_mode_;

  base::ScopedObservation<views::View, views::ViewObserver>
      shadow_overlay_observation_{this};
  base::ScopedObservation<views::Widget, views::WidgetObserver>
      widget_observation_{this};
  base::CallbackListSubscription core_event_sub_;
  ui::ScopedUnownedUserData<MdrWin11Shell> scoped_unowned_user_data_;
  base::WeakPtrFactory<MdrWin11Shell> weak_factory_{this};
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_WIN11_SHELL_H_
