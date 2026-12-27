// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_KERNEL_BRIDGE_H_
#define CHROME_BROWSER_MDR_UI_MDR_KERNEL_BRIDGE_H_

#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "base/callback_list.h"
#include "base/memory/weak_ptr.h"
#include "base/no_destructor.h"
#include "chrome/browser/mdr/mdr_shell_delegate.h"
#include "media/mojo/mojom/audio_stream_factory.mojom.h"
#include "mojo/public/cpp/bindings/remote.h"
#include "services/media_session/public/mojom/media_controller.mojom.h"

class BrowserWindowInterface;

namespace mdr {

class MdrTrayController;
class MdrMatrixWindow;

// Singleton implementation of MdrShellDelegate that bridges MdrMessageHandler
// / MdrTabHelper / MdrDocumentNavigationThrottle RPCs directly to Chromium
// Views shell controllers, Viz SkSL shaders (ui::Layer::SetMdrShaderEffect),
// Windows 11 DWM Acrylic glass backdrop, Gaming Performance HUD
// (cc::LayerTreeDebugState::show_mdr_perf_hud), Per-Tab Audio DSP
// (media::mojom::AudioStreamFactory::SetGroupAudioDsp), MediaSession control,
// Side Sheet, Web Panels, Glance, Split View, Containers, Fonts & Themes.
class MdrKernelBridge : public MdrShellDelegate {
 public:
  static MdrKernelBridge* GetInstance();

  MdrKernelBridge(const MdrKernelBridge&) = delete;
  MdrKernelBridge& operator=(const MdrKernelBridge&) = delete;

  // Applies any persisted shader / HUD preferences onto a newly created
  // browser window so settings survive restarts cleanly.
  void SyncWindowKernelState(BrowserWindowInterface* browser);

  // MdrShellDelegate:
  void ApplyShader(Profile* profile, int preset_id, double intensity) override;
  void ApplyHud(Profile* profile, bool enabled) override;
  void UpdateHudMetrics(content::WebContents* web_contents,
                        float heap_mb,
                        uint32_t long_tasks) override;
  void ApplyTabAudioDsp(content::WebContents* web_contents,
                        float gain,
                        bool voice_boost,
                        bool denoise) override;
  void OnSettingsChanged(Profile* profile,
                         const base::DictValue& settings) override;
  void OnToolbarLayoutChanged(Profile* profile,
                              const base::ListValue& layout) override;
  void OnCustomFontImported(Profile* profile,
                            const std::string& font_path) override;
  void OpenGlance(Profile* profile,
                  content::WebContents* opener,
                  const GURL& url) override;
  void OpenInSplitView(Profile* profile,
                       const GURL& url,
                       bool mobile_sync) override;
  void ToggleSplitView(Profile* profile) override;
  void ToggleMultiViewportSync(Profile* profile,
                               std::optional<bool> force_enabled) override;
  void OpenSideSheet(Profile* profile, const std::string& tab_id) override;
  bool ShowMatrix(Profile* profile, std::string draft) override;
  void OpenWebPanel(Profile* profile,
                    const std::string& panel_id,
                    const GURL& url,
                    bool mobile_ua) override;
  void ShowCommandPalette(Profile* profile) override;
  void CloseCommandPalette(Profile* profile) override;
  void CaptureScreenshot(Profile* profile,
                         content::WebContents* target,
                         const std::string& mode,
                         const std::string& format,
                         const std::vector<std::string>& batch_urls,
                         CaptureCallback callback) override;
  void CaptureRegionScreenshot(content::WebContents* target,
                               const base::DictValue& region_data) override;
  void OpenRecordStudio(Profile* profile, bool reuse_existing) override;
  void RecordRecentMediaFile(const base::FilePath& path) override;
  bool OpenUrlSmart(Profile* profile,
                    const GURL& target,
                    bool foreground) override;
  base::ListValue GetBranchHistory(content::WebContents* target) override;
  void FocusTab(Profile* profile, int tab_id) override;
  void ArchiveTab(Profile* profile, int tab_id) override;
  void EnrichTabInfo(content::WebContents* wc,
                     base::DictValue& tab_dict) override;
  void ControlMediaSession(Profile* profile,
                           const std::string& action) override;
  bool OpenUrlInContainer(Profile* profile,
                          const GURL& url,
                          const std::string& container_id,
                          content::WebContents* replace_contents) override;
  std::optional<std::string> MatchContainerForHost(
      Profile* profile,
      std::string_view host) override;
  void RefreshContainers(Profile* profile) override;
  base::ListValue SearchBookmarks(Profile* profile,
                                  const std::string& query,
                                  int limit) override;
  void SyncProxyTray(Profile* profile) override;
  void OnCoreServiceShutdown(Profile* profile) override;
  void StartNativeEyeDropper(Profile* profile) override;
  bool ToggleCompactMode(Profile* profile,
                         std::optional<bool> force_enabled) override;
  bool ToggleVerticalTabs(Profile* profile,
                          std::optional<bool> force_enabled) override;
  void ApplyOverlayScrollbar(bool enabled) override;

 private:
  class NativeEyeDropperSession;
  friend class base::NoDestructor<MdrKernelBridge>;
  MdrKernelBridge();
  ~MdrKernelBridge() override;

  void EnsureTrayController(Profile* profile);
  void ShutdownMatrix();
  void LaunchNativeEyeDropperNow(base::WeakPtr<Profile> profile);
  void OnNativeEyeDropperFinished();

  void EnsureAudioStreamFactoryBound();
  void EnsureMediaControllerBound();
  void ApplyShaderToBrowser(BrowserWindowInterface* browser,
                            int preset_id,
                            double intensity);
  void ApplyHudToBrowser(BrowserWindowInterface* browser, bool enabled);
  static BrowserWindowInterface* FindActiveBrowser(
      Profile* profile,
      content::WebContents* preferred_contents = nullptr);

  mojo::Remote<media::mojom::AudioStreamFactory> audio_stream_factory_;
  mojo::Remote<media_session::mojom::MediaControllerManager>
      media_controller_manager_;
  mojo::Remote<media_session::mojom::MediaController> active_media_controller_;

  bool last_hud_enabled_ = false;
  float last_v8_heap_mb_ = 0.0f;
  uint32_t last_long_tasks_ = 0;

  std::unique_ptr<MdrTrayController> tray_controller_;
  std::map<Profile*, std::unique_ptr<MdrMatrixWindow>> matrix_windows_;
  base::CallbackListSubscription matrix_shutdown_;
  bool matrix_stopping_ = false;
  std::unique_ptr<NativeEyeDropperSession> eye_dropper_session_;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_KERNEL_BRIDGE_H_
