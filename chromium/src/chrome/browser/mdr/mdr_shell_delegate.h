// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_MDR_SHELL_DELEGATE_H_
#define CHROME_BROWSER_MDR_MDR_SHELL_DELEGATE_H_

#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "base/files/file_path.h"
#include "base/functional/callback.h"
#include "base/values.h"

class GURL;
class Profile;

namespace content {
class WebContents;
}

namespace mdr {

// Abstract delegate implemented by MdrKernelBridge (in chrome/browser/mdr/ui/)
// and registered on MdrCoreService so core backend/WebUI code can invoke live
// Chrome Views shell, Viz shader, HUD, Audio DSP, Side Sheet, Glance, Split
// View, Screenshot, Font, Theme, and Container actions without circular GN
// dependencies.
class MdrShellDelegate {
 public:
  using CaptureCallback = base::OnceCallback<void(base::DictValue result)>;

  virtual ~MdrShellDelegate() = default;

  // Live Viz SkSL shader + Windows 11 DWM Frosted Glass backdrop + transparent
  // WebContents background for presetId == 3 (Frosted White-Key).
  virtual void ApplyShader(Profile* profile,
                           int preset_id,
                           double intensity) = 0;

  // Live Gaming Performance HUD (cc::LayerTreeDebugState::show_mdr_perf_hud).
  virtual void ApplyHud(Profile* profile, bool enabled) = 0;

  // Pushes live renderer FPS / V8 heap / LongTask metrics into the HUD state.
  virtual void UpdateHudMetrics(content::WebContents* web_contents,
                                float heap_mb,
                                uint32_t long_tasks) = 0;

  // Live per-tab Audio DSP via AudioStreamFactory::SetGroupAudioDsp.
  virtual void ApplyTabAudioDsp(content::WebContents* web_contents,
                                float gain,
                                bool voice_boost,
                                bool denoise) = 0;

  // Live 4-slot font & theme & toolbar layout updates.
  virtual void OnSettingsChanged(Profile* profile,
                                 const base::DictValue& settings) = 0;
  virtual void OnToolbarLayoutChanged(Profile* profile,
                                      const base::ListValue& layout) = 0;
  virtual void OnCustomFontImported(Profile* profile,
                                    const std::string& font_path) = 0;

  // Glance floating preview (Shift+Click / browser.openUrl({glance: true})).
  virtual void OpenGlance(Profile* profile,
                          content::WebContents* opener,
                          const GURL& url) = 0;

  // Native Split View / Multi-Viewport Sync.
  virtual void OpenInSplitView(Profile* profile,
                               const GURL& url,
                               bool mobile_sync) = 0;
  virtual void ToggleSplitView(Profile* profile) = 0;
  virtual void ToggleMultiViewportSync(Profile* profile,
                                       std::optional<bool> force_enabled) = 0;

  // Unified Side Sheet & Persistent Web Panels.
  virtual void OpenSideSheet(Profile* profile, const std::string& tab_id) = 0;
  virtual bool ShowMatrix(Profile* profile, std::string draft) = 0;
  virtual void OpenWebPanel(Profile* profile,
                            const std::string& panel_id,
                            const GURL& url,
                            bool mobile_ua) = 0;

  // Global Command Palette modal overlay.
  virtual void ShowCommandPalette(Profile* profile) = 0;
  virtual void CloseCommandPalette(Profile* profile) = 0;

  // Full-Page / Visible / Region / Batch Screenshot engine.
  virtual void CaptureScreenshot(Profile* profile,
                                 content::WebContents* target,
                                 const std::string& mode,
                                 const std::string& format,
                                 const std::vector<std::string>& batch_urls,
                                 CaptureCallback callback) = 0;

  // Crops a rectangular or freehand closed-lasso region from |target|,
  // copying PNG to clipboard and saving to Downloads/MDR Screenshots/.
  virtual void CaptureRegionScreenshot(content::WebContents* target,
                                       const base::DictValue& region_data) = 0;

  // Opens or focuses the mdr://record Studio tab.
  virtual void OpenRecordStudio(Profile* profile, bool reuse_existing) = 0;

  // Records a newly saved media/recording file into MdrEasyFilesBubble.
  virtual void RecordRecentMediaFile(const base::FilePath& path) = 0;

  // Smart URL router unifying mdr:// tab deduplication with native Split View:
  //  - Deduplicates mdr:// & lab:// tabs: if already in the active Split View
  //    (either pane), moves focus straight to that pane; if open elsewhere in
  //    the same window while currently split, swaps it into the active split
  //    pane via kSwap; otherwise activates the existing tab.
  //  - When currently inside a Split View and opening a new foreground page,
  //    navigates an empty mdr://home pane in-place or swaps the new tab into
  //    the active split pane instead of kicking the user out of Split View.
  virtual bool OpenUrlSmart(Profile* profile,
                            const GURL& target,
                            bool foreground) = 0;

  // Branching Tree History DAG & Tab Trail / Archive commands.
  virtual base::ListValue GetBranchHistory(content::WebContents* target) = 0;
  virtual void FocusTab(Profile* profile, int tab_id) = 0;
  virtual void ArchiveTab(Profile* profile, int tab_id) = 0;
  virtual void EnrichTabInfo(content::WebContents* wc,
                             base::DictValue& tab_dict) = 0;

  // Background media tab remote control (/music next|prev|pause|play|toggle).
  virtual void ControlMediaSession(Profile* profile,
                                   const std::string& action) = 0;

  // Multi-Account Container tab creation & auto-routing.
  virtual bool OpenUrlInContainer(Profile* profile,
                                  const GURL& url,
                                  const std::string& container_id,
                                  content::WebContents* replace_contents) = 0;
  virtual std::optional<std::string> MatchContainerForHost(
      Profile* profile,
      std::string_view host) = 0;
  virtual void RefreshContainers(Profile* profile) = 0;

  // Bookmarks search for Command Palette (* query).
  virtual base::ListValue SearchBookmarks(Profile* profile,
                                          const std::string& query,
                                          int limit) = 0;

  // Built-in Mihomo system tray sync & core shutdown notification.
  virtual void SyncProxyTray(Profile* profile) = 0;
  virtual void OnCoreServiceShutdown(Profile* profile) = 0;

  // Launches Chromium's native screen-wide magnified EyeDropper loupe,
  // copying the picked #RRGGBB hex to clipboard and broadcasting agent:result.
  virtual void StartNativeEyeDropper(Profile* profile) = 0;

  // ADR-0002 D5: Win11 Modern Shell controls (Compact Mode, Vertical Tabs,
  // Overlay Scrollbar).
  virtual bool ToggleCompactMode(Profile* profile,
                                 std::optional<bool> force_enabled) = 0;
  virtual bool ToggleVerticalTabs(Profile* profile,
                                  std::optional<bool> force_enabled) = 0;
  virtual void ApplyOverlayScrollbar(bool enabled) = 0;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_MDR_SHELL_DELEGATE_H_
