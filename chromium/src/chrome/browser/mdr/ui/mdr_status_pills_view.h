// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_STATUS_PILLS_VIEW_H_
#define CHROME_BROWSER_MDR_UI_MDR_STATUS_PILLS_VIEW_H_

#include <cstdint>
#include <string>

#include "base/callback_list.h"
#include "base/containers/flat_map.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "base/timer/timer.h"
#include "base/values.h"
#include "chrome/browser/ui/tabs/tab_strip_model_observer.h"
#include "components/prefs/pref_change_registrar.h"
#include "content/public/browser/web_contents_observer.h"
#include "ui/base/metadata/metadata_header_macros.h"
#include "ui/views/view.h"

class BrowserWindowInterface;

namespace views {
class LabelButton;
}

namespace mdr {

class MdrHubButton;
class MdrProxyCapsuleButton;
class MdrShieldsPillButton;
class MdrTonalPillButton;

// Compact Material 3 top-bar capsule group embedded inside ToolbarView:
//   1. Mihomo proxy node / live speed pill (click -> mdr://proxy)
//   2. Active Mode pill (hidden by default; visible only when Focus timer,
//      Time Dilation != 1.0x, Shader != None, or God Mode is active)
//   3. Compact Shields indicator pill (shield icon + blocked count badge when
//      > 0; hover tooltip includes live active-tab memory usage without
//      bloating toolbar width; click toggles per-site Shields)
//   4. Circular MDR icon button (click -> toggles anchored MdrHubBubble)
class MdrStatusPillsView : public views::View,
                           public TabStripModelObserver,
                           public content::WebContentsObserver {
  METADATA_HEADER(MdrStatusPillsView, views::View)

 public:
  explicit MdrStatusPillsView(BrowserWindowInterface* browser);
  MdrStatusPillsView(const MdrStatusPillsView&) = delete;
  MdrStatusPillsView& operator=(const MdrStatusPillsView&) = delete;
  ~MdrStatusPillsView() override;

  // views::View:
  void OnThemeChanged() override;

  // Allows ToolbarView customization to toggle individual pills cleanly.
  void SetProxyPillVisible(bool visible);
  void SetShieldsPillVisible(bool visible);

  // Updates the displayed Shields blocked count for the active site.
  void UpdateShieldsBlockedCount(int count);

  // TabStripModelObserver:
  void OnTabStripModelChanged(
      TabStripModel* tab_strip_model,
      const TabStripModelChange& change,
      const TabStripSelectionChange& selection) override;

  // content::WebContentsObserver:
  void PrimaryPageChanged(content::Page& page) override;

 private:
  void OnProxyClicked();
  void OnRecordClicked();
  void OnMatrixClicked();
  void UpdateMatrixPill(int count);
  void OnModeClicked();
  void OnShieldsClicked();
  void OnSideSheetClicked();
  void OnHubClicked();
  void OnCoreEvent(const std::string& channel, const base::Value& payload);
  void OnKernelPrefsChanged();
  void OnShieldsPrefsChanged();
  void OnFontsChanged();
  void PollProxyStatus();
  void UpdateProxyLabel();
  void UpdateRecordPill();
  void UpdateModePill();
  void UpdateShieldsPill();
  void RefreshHoverMemoryTooltip();
  bool IsHostPausedByShields(const std::string& host) const;
  std::string GetActiveHost() const;
  int GetActiveTabId() const;

  raw_ptr<BrowserWindowInterface> browser_;
  raw_ptr<MdrProxyCapsuleButton> proxy_pill_ = nullptr;
  raw_ptr<MdrTonalPillButton> record_pill_ = nullptr;
  raw_ptr<MdrTonalPillButton> matrix_pill_ = nullptr;
  raw_ptr<MdrTonalPillButton> mode_pill_ = nullptr;
  raw_ptr<MdrShieldsPillButton> shields_pill_ = nullptr;
  raw_ptr<MdrHubButton> mdr_hub_btn_ = nullptr;

  bool proxy_pill_allowed_ = true;
  bool shields_pill_allowed_ = true;
  bool shields_global_enabled_ = true;
  int sleeping_tabs_count_ = 0;
  base::flat_map<int, int> tab_blocked_counts_;
  base::flat_map<std::string, int> host_blocked_counts_;
  std::string proxy_node_ = "DIRECT";
  std::string proxy_mode_ = "rule";
  int64_t upload_bps_ = 0;
  int64_t download_bps_ = 0;
  int proxy_delay_ms_ = -1;
  bool proxy_running_ = false;
  bool proxy_starting_ = false;
  bool proxy_tun_ = false;

  std::string focus_label_;
  bool recording_active_ = false;
  bool recording_paused_ = false;
  std::string recording_label_;
  bool god_mode_active_ = false;
  int shader_preset_id_ = 0;
  double time_dilation_ = 1.0;

  PrefChangeRegistrar pref_registrar_;
  base::CallbackListSubscription core_event_sub_;
  base::CallbackListSubscription matrix_unread_sub_;
  base::CallbackListSubscription font_sub_;
  base::RepeatingTimer proxy_poll_timer_;

  base::WeakPtrFactory<MdrStatusPillsView> weak_factory_{this};
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_STATUS_PILLS_VIEW_H_
