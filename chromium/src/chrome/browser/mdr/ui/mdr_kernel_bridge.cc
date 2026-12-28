// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/ui/mdr_kernel_bridge.h"

#include <algorithm>
#include <cstdio>
#include <utility>

#include "base/files/file_path.h"
#include "base/functional/bind.h"
#include "base/json/json_writer.h"
#include "base/memory/weak_ptr.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/sequenced_task_runner.h"
#include "base/time/time.h"
#include "build/build_config.h"
#include "cc/debug/layer_tree_debug_state.h"
#include "chrome/browser/bookmarks/bookmark_model_factory.h"
#include "chrome/browser/mdr/mdr_background_pages.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/mdr_matrix_session.h"
#include "chrome/browser/mdr/mdr_prefs.h"
#include "chrome/browser/mdr/ui/mdr_command_palette_overlay.h"
#include "chrome/browser/mdr/ui/mdr_container_manager.h"
#include "chrome/browser/mdr/ui/mdr_easy_files_bubble.h"
#include "chrome/browser/mdr/ui/mdr_font_manager.h"
#include "chrome/browser/mdr/ui/mdr_glance_overlay.h"
#include "chrome/browser/mdr/ui/mdr_hub_bubble.h"
#include "chrome/browser/mdr/ui/mdr_screenshot_controller.h"
#include "chrome/browser/mdr/ui/mdr_side_sheet.h"
#include "chrome/browser/mdr/ui/mdr_split_sync_controller.h"
#include "chrome/browser/mdr/ui/mdr_tab_feature.h"
#include "chrome/browser/mdr/ui/mdr_theme_tinter.h"
#include "chrome/browser/mdr/ui/mdr_tray_controller.h"
#include "chrome/browser/mdr/ui/mdr_web_panel_manager.h"
#include "chrome/browser/mdr/ui/mdr_win11_shell.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_commands.h"
#include "chrome/browser/ui/browser_tabstrip.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/browser_window/public/profile_browser_collection.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "chrome/browser/ui/views/frame/browser_view.h"
#include "chrome/browser/ui/views/toolbar/toolbar_view.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "components/bookmarks/browser/bookmark_model.h"
#include "components/bookmarks/browser/bookmark_node.h"
#include "components/bookmarks/browser/titled_url_match.h"
#include "components/bookmarks/browser/titled_url_node.h"
#include "components/eye_dropper/eye_dropper_view.h"
#include "components/prefs/pref_service.h"
#include "components/query_parser/query_parser.h"
#include "components/sessions/content/session_tab_helper.h"
#include "components/split_tabs/split_tab_id.h"
#include "components/tabs/public/split_tab_data.h"
#include "components/tabs/public/tab_interface.h"
#include "content/public/browser/audio_service.h"
#include "content/public/browser/eye_dropper.h"
#include "content/public/browser/eye_dropper_listener.h"
#include "content/public/browser/media_session.h"
#include "content/public/browser/media_session_service.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/render_widget_host_view.h"
#include "content/public/browser/web_contents.h"
#include "third_party/skia/include/core/SkColor.h"
#include "ui/base/base_window.h"
#include "ui/base/clipboard/clipboard_buffer.h"
#include "ui/base/clipboard/scoped_clipboard_writer.h"
#include "ui/base/page_transition_types.h"
#include "ui/compositor/compositor.h"
#include "ui/compositor/layer.h"
#include "ui/views/view.h"
#include "ui/views/widget/widget.h"

#if BUILDFLAG(IS_WIN)
#include <dwmapi.h>
#include <windows.h>

#include "ui/views/win/hwnd_util.h"
#endif

namespace mdr {

namespace {

constexpr int kPresetFrostedWhiteKey = 3;

#if BUILDFLAG(IS_WIN)
void ApplyWindowsDwmBackdrop(views::Widget* widget, bool frosted_acrylic) {
  if (!widget) {
    return;
  }
  HWND hwnd = views::HWNDForWidget(widget);
  if (!hwnd) {
    return;
  }
  // DWMWA_SYSTEMBACKDROP_TYPE = 38:
  //   0 = DWMSBT_AUTO (default)
  //   3 = DWMSBT_TRANSIENTWINDOW (Windows 11 Acrylic frosted glass)
  const DWORD dwm_backdrop = frosted_acrylic ? 3 : 0;
  ::DwmSetWindowAttribute(hwnd, 38, &dwm_backdrop, sizeof(dwm_backdrop));

  MARGINS margins = frosted_acrylic ? MARGINS{-1, -1, -1, -1}
                                    : MARGINS{0, 0, 0, 0};
  ::DwmExtendFrameIntoClientArea(hwnd, &margins);
}
#endif

void CollectTopBookmarks(const bookmarks::BookmarkNode* node,
                         int limit,
                         base::ListValue& out) {
  if (!node || static_cast<int>(out.size()) >= limit) {
    return;
  }
  if (node->is_url()) {
    base::DictValue item;
    item.Set("title", base::UTF16ToUTF8(node->GetTitle()));
    item.Set("url", node->url().spec());
    out.Append(std::move(item));
    return;
  }
  for (const auto& child : node->children()) {
    CollectTopBookmarks(child.get(), limit, out);
    if (static_cast<int>(out.size()) >= limit) {
      break;
    }
  }
}

}  // namespace

class MdrKernelBridge::NativeEyeDropperSession
    : public content::EyeDropperListener {
 public:
  NativeEyeDropperSession(base::WeakPtr<MdrCoreService> core,
                          base::OnceClosure on_done)
      : core_(std::move(core)), on_done_(std::move(on_done)) {}
  ~NativeEyeDropperSession() override = default;

  bool Start(gfx::NativeView native_view) {
#if defined(USE_AURA)
    if (!native_view) {
      return false;
    }
    dropper_ = std::make_unique<eye_dropper::EyeDropperView>(
        native_view, native_view, this);
    return true;
#else
    return false;
#endif
  }

  // content::EyeDropperListener:
  void ColorSelected(SkColor color) override {
    char hex_buf[16];
    std::snprintf(hex_buf, sizeof(hex_buf), "#%02X%02X%02X", SkColorGetR(color),
                  SkColorGetG(color), SkColorGetB(color));
    const std::string hex(hex_buf);

    {
      ui::ScopedClipboardWriter writer(ui::ClipboardBuffer::kCopyPaste);
      writer.WriteText(base::UTF8ToUTF16(hex));
    }

    if (core_) {
      base::DictValue data;
      data.Set("hex", hex);
      data.Set("r", static_cast<int>(SkColorGetR(color)));
      data.Set("g", static_cast<int>(SkColorGetG(color)));
      data.Set("b", static_cast<int>(SkColorGetB(color)));
      data.Set("copied", true);

      base::DictValue evt;
      evt.Set("kind", "eyeDropper");
      evt.Set("data", std::move(data));
      core_->BroadcastEvent("agent:result", base::Value(std::move(evt)));
    }
    FinishAsync();
  }

  void ColorSelectionCanceled() override { FinishAsync(); }

 private:
  void FinishAsync() {
    if (on_done_) {
      base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
          FROM_HERE, std::move(on_done_));
    }
  }

  base::WeakPtr<MdrCoreService> core_;
  base::OnceClosure on_done_;
  std::unique_ptr<content::EyeDropper> dropper_;
};

// static
MdrKernelBridge* MdrKernelBridge::GetInstance() {
  static base::NoDestructor<MdrKernelBridge> instance;
  return instance.get();
}

MdrKernelBridge::MdrKernelBridge() = default;
MdrKernelBridge::~MdrKernelBridge() = default;

// static
BrowserWindowInterface* MdrKernelBridge::FindActiveBrowser(
    Profile* profile,
    content::WebContents* preferred_contents) {
  if (!profile) {
    return nullptr;
  }
  ProfileBrowserCollection* collection =
      ProfileBrowserCollection::GetForProfile(profile);
  if (!collection) {
    return nullptr;
  }

  if (preferred_contents) {
    BrowserWindowInterface* owner = nullptr;
    collection->ForEach(
        [&](BrowserWindowInterface* browser) {
          TabStripModel* model = browser ? browser->GetTabStripModel() : nullptr;
          if (model &&
              model->GetIndexOfWebContents(preferred_contents) !=
                  TabStripModel::kNoTab) {
            owner = browser;
            return false;
          }
          return true;
        },
        BrowserCollection::Order::kActivation);
    if (owner) {
      return owner;
    }
  }

  return collection->FindTabbedBrowser(/*match_original_profiles=*/true);
}

void MdrKernelBridge::SyncWindowKernelState(BrowserWindowInterface* browser) {
  if (!browser || !browser->GetProfile()) {
    return;
  }
  EnsureTrayController(browser->GetProfile());
  PrefService* pref_service = browser->GetProfile()->GetPrefs();
  if (!pref_service) {
    return;
  }
  const int preset_id = pref_service->GetInteger(prefs::kMdrShaderPresetId);
  const double intensity = pref_service->GetDouble(prefs::kMdrShaderIntensity);
  if (preset_id > 0) {
    ApplyShaderToBrowser(browser, preset_id, intensity);
  }
  const bool hud_enabled = pref_service->GetBoolean(prefs::kMdrHudEnabled);
  last_hud_enabled_ = hud_enabled;
  if (hud_enabled) {
    ApplyHudToBrowser(browser, true);
  }
}

void MdrKernelBridge::ApplyShaderToBrowser(BrowserWindowInterface* browser,
                                           int preset_id,
                                           double intensity) {
  BrowserView* browser_view = BrowserView::GetBrowserViewForBrowser(browser);
  if (!browser_view) {
    return;
  }

  if (views::View* contents = browser_view->contents_container()) {
    if (!contents->layer() && preset_id > 0) {
      contents->SetPaintToLayer();
    }
    if (ui::Layer* layer = contents->layer()) {
      layer->SetMdrShaderEffect(preset_id, static_cast<float>(intensity));
    }
  }

  const bool frosted = (preset_id == kPresetFrostedWhiteKey);
#if BUILDFLAG(IS_WIN)
  if (frosted) {
    ApplyWindowsDwmBackdrop(browser_view->GetWidget(), true);
  } else if (MdrWin11Shell* shell = MdrWin11Shell::From(browser)) {
    shell->ApplyMicaBackdrop();
  } else {
    ApplyWindowsDwmBackdrop(browser_view->GetWidget(), false);
  }
#endif

  if (TabStripModel* model = browser->GetTabStripModel()) {
    for (int i = 0; i < model->count(); ++i) {
      content::WebContents* wc = model->GetWebContentsAt(i);
      if (!wc) {
        continue;
      }
      if (content::RenderWidgetHostView* rwhv = wc->GetRenderWidgetHostView()) {
        rwhv->SetBackgroundColor(frosted ? SK_ColorTRANSPARENT : SK_ColorWHITE);
      }
    }
  }
}

void MdrKernelBridge::ApplyShader(Profile* profile,
                                  int preset_id,
                                  double intensity) {
  if (!profile) {
    return;
  }
  ProfileBrowserCollection* collection =
      ProfileBrowserCollection::GetForProfile(profile);
  if (!collection) {
    return;
  }
  collection->ForEach(
      [&](BrowserWindowInterface* browser) {
        ApplyShaderToBrowser(browser, preset_id, intensity);
        return true;
      },
      BrowserCollection::Order::kActivation);
}

void MdrKernelBridge::ApplyHudToBrowser(BrowserWindowInterface* browser,
                                        bool enabled) {
  BrowserView* browser_view = BrowserView::GetBrowserViewForBrowser(browser);
  if (!browser_view || !browser_view->GetWidget()) {
    return;
  }
  ui::Compositor* compositor = browser_view->GetWidget()->GetCompositor();
  if (!compositor) {
    return;
  }
  cc::LayerTreeDebugState state = compositor->GetLayerTreeDebugState();
  state.show_mdr_perf_hud = enabled;
  state.mdr_v8_heap_used_mb = last_v8_heap_mb_;
  state.mdr_long_task_count = last_long_tasks_;
  compositor->SetLayerTreeDebugState(state);
}

void MdrKernelBridge::ApplyHud(Profile* profile, bool enabled) {
  last_hud_enabled_ = enabled;
  if (!profile) {
    return;
  }
  ProfileBrowserCollection* collection =
      ProfileBrowserCollection::GetForProfile(profile);
  if (!collection) {
    return;
  }
  collection->ForEach(
      [&](BrowserWindowInterface* browser) {
        ApplyHudToBrowser(browser, enabled);
        return true;
      },
      BrowserCollection::Order::kActivation);
}

void MdrKernelBridge::UpdateHudMetrics(content::WebContents* web_contents,
                                       float heap_mb,
                                       uint32_t long_tasks) {
  last_v8_heap_mb_ = heap_mb;
  last_long_tasks_ = long_tasks;
  if (!last_hud_enabled_ || !web_contents) {
    return;
  }
  Profile* profile =
      Profile::FromBrowserContext(web_contents->GetBrowserContext());
  if (!profile) {
    return;
  }
  if (BrowserWindowInterface* browser =
          FindActiveBrowser(profile, web_contents)) {
    ApplyHudToBrowser(browser, true);
  }
}

void MdrKernelBridge::EnsureAudioStreamFactoryBound() {
  if (audio_stream_factory_.is_bound() &&
      audio_stream_factory_.is_connected()) {
    return;
  }
  audio_stream_factory_.reset();
  content::GetAudioServiceStreamFactoryBinder().Run(
      audio_stream_factory_.BindNewPipeAndPassReceiver());
  audio_stream_factory_.reset_on_disconnect();
}

void MdrKernelBridge::ApplyTabAudioDsp(content::WebContents* web_contents,
                                       float gain,
                                       bool voice_boost,
                                       bool denoise) {
  if (!web_contents) {
    return;
  }
  const float clamped_gain = std::clamp(gain, 0.0f, 4.0f);
  EnsureAudioStreamFactoryBound();
  if (audio_stream_factory_.is_bound()) {
    audio_stream_factory_->SetGroupAudioDsp(
        web_contents->GetAudioGroupId(), clamped_gain, voice_boost, denoise);
  }
  if (MdrTabFeature* feature = MdrTabFeature::FromWebContents(web_contents)) {
    feature->set_audio_gain(clamped_gain);
  }
}

void MdrKernelBridge::OnSettingsChanged(Profile* profile,
                                        const base::DictValue& settings) {
  if (!profile) {
    return;
  }
  MdrFontManager::GetInstance()->ApplyFontSettings(profile, settings);

  if (ProfileBrowserCollection* collection =
          ProfileBrowserCollection::GetForProfile(profile)) {
    collection->ForEach(
        [&](BrowserWindowInterface* browser) {
          if (MdrThemeTinter* tinter = MdrThemeTinter::From(browser)) {
            tinter->ApplyThemeFromSettings(settings);
          }
          if (MdrWin11Shell* shell = MdrWin11Shell::From(browser)) {
            shell->ApplySettings(settings);
          }
          return true;
        },
        BrowserCollection::Order::kActivation);
  }
}

void MdrKernelBridge::OnToolbarLayoutChanged(Profile* profile,
                                             const base::ListValue& layout) {
  if (!profile) {
    return;
  }
  if (PrefService* pref_service = profile->GetPrefs()) {
    if (auto serialized = base::WriteJson(layout)) {
      pref_service->SetString(prefs::kMdrToolbarLayoutJson, *serialized);
    }
  }
  if (ProfileBrowserCollection* collection =
          ProfileBrowserCollection::GetForProfile(profile)) {
    collection->ForEach(
        [&](BrowserWindowInterface* browser) {
          if (BrowserView* bv = BrowserView::GetBrowserViewForBrowser(browser);
              bv && bv->toolbar()) {
            bv->toolbar()->ApplyMdrToolbarLayout();
          }
          return true;
        },
        BrowserCollection::Order::kActivation);
  }
}

void MdrKernelBridge::OnCustomFontImported(Profile* profile,
                                           const std::string& font_path) {
  if (!profile || font_path.empty()) {
    return;
  }
  MdrFontManager::GetInstance()->RegisterCustomFont(
      profile, base::FilePath::FromUTF8Unsafe(font_path));
}

void MdrKernelBridge::OpenGlance(Profile* profile,
                                 content::WebContents* opener,
                                 const GURL& url) {
  BrowserWindowInterface* browser = FindActiveBrowser(profile, opener);
  if (!browser) {
    return;
  }
  BrowserView* browser_view = BrowserView::GetBrowserViewForBrowser(browser);
  views::Widget* widget = browser_view ? browser_view->GetWidget() : nullptr;
  MdrGlanceOverlay::Show(browser, widget, url);
}

void MdrKernelBridge::OpenInSplitView(Profile* profile,
                                      const GURL& url,
                                      bool mobile_sync) {
  BrowserWindowInterface* browser = FindActiveBrowser(profile);
  if (MdrSplitSyncController* split =
          browser ? MdrSplitSyncController::From(browser) : nullptr) {
    split->OpenInSplitView(url, mobile_sync);
  }
}

void MdrKernelBridge::ToggleSplitView(Profile* profile) {
  BrowserWindowInterface* browser = FindActiveBrowser(profile);
  if (MdrSplitSyncController* split =
          browser ? MdrSplitSyncController::From(browser) : nullptr) {
    split->ToggleSplitView();
  }
}

void MdrKernelBridge::ToggleMultiViewportSync(
    Profile* profile,
    std::optional<bool> force_enabled) {
  BrowserWindowInterface* browser = FindActiveBrowser(profile);
  if (MdrSplitSyncController* split =
          browser ? MdrSplitSyncController::From(browser) : nullptr) {
    split->ToggleMultiViewportSync(force_enabled);
  }
}

void MdrKernelBridge::OpenSideSheet(Profile* profile,
                                    const std::string& tab_id) {
  BrowserWindowInterface* browser = FindActiveBrowser(profile);
  if (MdrSideSheet* sheet = browser ? MdrSideSheet::From(browser) : nullptr) {
    sheet->ShowTab(tab_id);
  }
}

bool MdrKernelBridge::ShowMatrix(Profile* profile, std::string draft) {
  if (!OpenUrlSmart(profile, GURL(kMdrMatrixUrl), /*foreground=*/true)) {
    return false;
  }
  if (!draft.empty()) {
    SetMatrixDraft(profile, std::move(draft));
  }
  return true;
}

void MdrKernelBridge::OpenWebPanel(Profile* profile,
                                   const std::string& panel_id,
                                   const GURL& url,
                                   bool mobile_ua) {
  BrowserWindowInterface* browser = FindActiveBrowser(profile);
  if (MdrWebPanelManager* mgr =
          browser ? MdrWebPanelManager::From(browser) : nullptr) {
    mgr->OpenPanel(panel_id, url, mobile_ua);
  }
}

void MdrKernelBridge::ShowCommandPalette(Profile* profile) {
  MdrHubBubble::CloseActive();
  BrowserWindowInterface* browser = FindActiveBrowser(profile);
  if (!browser) {
    return;
  }
  BrowserView* browser_view = BrowserView::GetBrowserViewForBrowser(browser);
  MdrCommandPaletteOverlay::Show(
      browser, browser_view ? browser_view->GetWidget() : nullptr);
}

void MdrKernelBridge::CloseCommandPalette(Profile* /*profile*/) {
  MdrCommandPaletteOverlay::CloseActive();
  MdrHubBubble::CloseActive();
}

void MdrKernelBridge::CaptureScreenshot(
    Profile* profile,
    content::WebContents* target,
    const std::string& mode,
    const std::string& format,
    const std::vector<std::string>& batch_urls,
    CaptureCallback callback) {
  if (!target && profile) {
    if (BrowserWindowInterface* browser = FindActiveBrowser(profile);
        browser && browser->GetTabStripModel()) {
      target = browser->GetTabStripModel()->GetActiveWebContents();
    }
  }
  if (MdrHubBubble::IsOpen()) {
    MdrHubBubble::CloseActive();
    base::WeakPtr<Profile> weak_profile =
        profile ? profile->GetWeakPtr() : nullptr;
    base::WeakPtr<content::WebContents> weak_target =
        target ? target->GetWeakPtr() : nullptr;
    base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(
        FROM_HERE,
        base::BindOnce(
            [](base::WeakPtr<Profile> p,
               base::WeakPtr<content::WebContents> wc, std::string m,
               std::string f, std::vector<std::string> urls,
               CaptureCallback cb) {
              Profile* raw_profile = p.get();
              content::WebContents* raw_wc = wc.get();
              if (!raw_wc && raw_profile) {
                if (BrowserWindowInterface* b =
                        MdrKernelBridge::FindActiveBrowser(raw_profile);
                    b && b->GetTabStripModel()) {
                  raw_wc = b->GetTabStripModel()->GetActiveWebContents();
                }
              }
              MdrScreenshotController::Capture(raw_profile, raw_wc, m, f, urls,
                                               std::move(cb));
            },
            std::move(weak_profile), std::move(weak_target), mode, format,
            batch_urls, std::move(callback)),
        base::Milliseconds(160));
    return;
  }
  MdrScreenshotController::Capture(profile, target, mode, format, batch_urls,
                                   std::move(callback));
}

void MdrKernelBridge::CaptureRegionScreenshot(
    content::WebContents* target,
    const base::DictValue& region_data) {
  MdrScreenshotController::CaptureRegion(target, region_data,
                                         base::DoNothing());
}

void MdrKernelBridge::OpenRecordStudio(Profile* profile,
                                       bool /*reuse_existing*/) {
  OpenSideSheet(profile, "record");
}

void MdrKernelBridge::RecordRecentMediaFile(const base::FilePath& path) {
  if (!path.empty()) {
    MdrEasyFilesBubble::RecordRecentScreenshot(path);
  }
}

bool MdrKernelBridge::OpenUrlSmart(Profile* profile,
                                   const GURL& target,
                                   bool foreground) {
  if (!profile || !target.is_valid()) {
    return false;
  }
  // Bring back the live page of a feature that kept running without a tab.
  if (MdrCoreService* core = MdrCoreServiceFactory::GetForProfile(profile);
      core && IsMdrUrl(target) &&
      core->background_pages()->Find(target.host())) {
    BrowserWindowInterface* browser = FindActiveBrowser(profile);
    if (!browser) {
      browser = chrome::OpenEmptyWindow(
          profile, /*should_trigger_session_restore=*/false);
    }
    auto page = browser ? core->background_pages()->Take(target.host())
                        : nullptr;
    if (!page) {
      return false;
    }
    browser->GetTabStripModel()->AppendWebContents(std::move(page), foreground);
    if (foreground) {
      browser->GetWindow()->Show();
      browser->GetWindow()->Activate();
    }
    return true;
  }
  // Matrix keeps its device keys in a regular profile.
  if (IsMatrixURL(target) &&
      (!profile->IsRegularProfile() || profile->IsOffTheRecord() ||
       profile->ShutdownStarted())) {
    return false;
  }

  BrowserWindowInterface* active_browser = FindActiveBrowser(profile);
  TabStripModel* active_model =
      active_browser ? active_browser->GetTabStripModel() : nullptr;
  tabs::TabInterface* active_tab =
      active_model ? active_model->GetActiveTab() : nullptr;
  const std::optional<split_tabs::SplitTabId> active_split =
      active_tab ? active_tab->GetSplit() : std::nullopt;

  auto resolve_tab_url = [](content::WebContents* wc) -> GURL {
    if (!wc) {
      return GURL();
    }
    GURL u = wc->GetVisibleURL();
    if (!u.is_valid() || u.is_empty()) {
      u = wc->GetLastCommittedURL();
    }
    return u;
  };

  auto update_tab_subroute_if_needed = [&](content::WebContents* wc,
                                           const GURL& current_url) {
    if (!wc) {
      return;
    }
    if (current_url != target &&
        (!target.GetRef().empty() || !target.GetQuery().empty())) {
      wc->GetController().LoadURL(target, content::Referrer(),
                                  ui::PAGE_TRANSITION_AUTO_TOPLEVEL,
                                  std::string());
    }
  };

  // 1. Deduplicate mdr:// and lab:// pages across open tabs & Split Views.
  if (IsMdrUrl(target)) {
    const std::string target_host =
        target.SchemeIs(kLabScheme) ? std::string(kMdrLabHost)
                                    : base::ToLowerASCII(target.host());
    if (!target_host.empty() && target_host != kMdrSidePanelHost &&
        target_host != kMdrOverlayHost) {
      BrowserWindowInterface* match_browser = nullptr;
      TabStripModel* match_model = nullptr;
      tabs::TabInterface* match_tab = nullptr;
      int match_index = TabStripModel::kNoTab;
      GURL match_url;

      auto matches_target = [&](content::WebContents* wc, GURL* out_url) {
        GURL tab_url = resolve_tab_url(wc);
        if (!IsMdrUrl(tab_url)) {
          return false;
        }
        const std::string tab_host =
            tab_url.SchemeIs(kLabScheme) ? std::string(kMdrLabHost)
                                         : base::ToLowerASCII(tab_url.host());
        if (tab_host != target_host) {
          return false;
        }
        // Allow multiple mdr://reader tabs for different documents while
        // deduplicating identical documents or duplicate bare bookshelves.
        if (target_host == kMdrReaderHost &&
            tab_url.GetQuery() != target.GetQuery()) {
          return false;
        }
        *out_url = tab_url;
        return true;
      };

      // Prefer matching a tab already inside the active Split View (either
      // pane) before scanning the rest of the window / profile.
      if (active_split.has_value() && active_model) {
        if (split_tabs::SplitTabData* split_data =
                active_model->GetSplitData(*active_split)) {
          for (tabs::TabInterface* split_member : split_data->ListTabs()) {
            GURL tab_url;
            if (split_member &&
                matches_target(split_member->GetContents(), &tab_url)) {
              match_browser = active_browser;
              match_model = active_model;
              match_tab = split_member;
              match_index = active_model->GetIndexOfTab(split_member);
              match_url = tab_url;
              break;
            }
          }
        }
      }

      if (!match_tab) {
        if (ProfileBrowserCollection* collection =
                ProfileBrowserCollection::GetForProfile(profile)) {
          collection->ForEach(
              [&](BrowserWindowInterface* browser) {
                TabStripModel* model =
                    browser ? browser->GetTabStripModel() : nullptr;
                if (!model) {
                  return true;
                }
                for (int i = 0; i < model->count(); ++i) {
                  tabs::TabInterface* tab = model->GetTabAtIndex(i);
                  GURL tab_url;
                  if (tab && matches_target(tab->GetContents(), &tab_url)) {
                    match_browser = browser;
                    match_model = model;
                    match_tab = tab;
                    match_index = i;
                    match_url = tab_url;
                    return false;
                  }
                }
                return true;
              },
              BrowserCollection::Order::kActivation);
        }
      }

      if (match_tab && match_model && match_index != TabStripModel::kNoTab) {
        const bool in_same_active_split =
            active_split.has_value() && match_model == active_model &&
            match_tab->GetSplit() == active_split;

        if (in_same_active_split) {
          // Case A1: Already visible in left or right pane of current Split
          // View -> move focus straight to that pane without breaking split.
          if (foreground) {
            match_model->ActivateTab(match_tab);
            if (match_tab->GetContents()) {
              match_tab->GetContents()->Focus();
            }
            if (match_browser && match_browser->GetWindow()) {
              match_browser->GetWindow()->Show();
              match_browser->GetWindow()->Activate();
            }
          }
          update_tab_subroute_if_needed(match_tab->GetContents(), match_url);
          return true;
        }

        if (foreground && active_split.has_value() &&
            match_model == active_model && active_tab &&
            !match_tab->IsSplit()) {
          // Case A2: Existing standalone mdr:// tab in this window while in
          // Split View -> swap it into the active split pane (zero duplicate,
          // Split View preserved).
          active_model->UpdateTabInSplit(active_tab->GetHandle(),
                                         match_tab->GetHandle(),
                                         TabStripModel::SplitUpdateType::kSwap);
          active_model->ActivateTab(match_tab);
          if (match_tab->GetContents()) {
            match_tab->GetContents()->Focus();
          }
          if (active_browser && active_browser->GetWindow()) {
            active_browser->GetWindow()->Show();
            active_browser->GetWindow()->Activate();
          }
          update_tab_subroute_if_needed(match_tab->GetContents(), match_url);
          return true;
        }

        // Case A3: Single-pane mode (or existing tab is in another window /
        // another split) -> switch straight to it.
        if (foreground) {
          match_model->ActivateTabAt(match_index);
          if (match_browser && match_browser->GetWindow()) {
            match_browser->GetWindow()->Show();
            match_browser->GetWindow()->Activate();
          }
        }
        update_tab_subroute_if_needed(match_tab->GetContents(), match_url);
        return true;
      }
    }
  }

  // 2. Opening a brand-new page while inside Split View -> occupy the focused
  //    split pane instead of kicking the user out of Split View.
  if (foreground && active_split.has_value() && active_browser &&
      active_model && active_tab) {
    const GURL active_url = resolve_tab_url(active_tab->GetContents());
    const bool active_is_home =
        active_url.SchemeIs(kMdrScheme) && active_url.host() == kMdrHomeHost;
    if (active_is_home && active_tab->GetContents()) {
      active_tab->GetContents()->GetController().LoadURL(
          target, content::Referrer(), ui::PAGE_TRANSITION_LINK, std::string());
      return true;
    }
    if (content::WebContents* new_wc = chrome::AddAndReturnTabAt(
            active_browser, target, /*index=*/-1, /*foreground=*/false)) {
      if (tabs::TabInterface* new_tab =
              tabs::TabInterface::MaybeGetFromContents(new_wc)) {
        active_model->UpdateTabInSplit(active_tab->GetHandle(),
                                       new_tab->GetHandle(),
                                       TabStripModel::SplitUpdateType::kSwap);
        active_model->ActivateTab(new_tab);
        new_wc->Focus();
      }
      return true;
    }
  }

  // 3. Normal single-pane or background open.
  if (active_browser) {
    chrome::AddTabAt(active_browser, target, /*index=*/-1,
                     /*foreground=*/foreground);
    return true;
  }
  return false;
}

base::ListValue MdrKernelBridge::GetBranchHistory(
    content::WebContents* target) {
  if (MdrTabFeature* feature = MdrTabFeature::FromWebContents(target)) {
    return feature->BuildBranchHistoryList();
  }
  return base::ListValue();
}

void MdrKernelBridge::FocusTab(Profile* profile, int tab_id) {
  if (!profile || tab_id <= 0) {
    return;
  }
  ProfileBrowserCollection* collection =
      ProfileBrowserCollection::GetForProfile(profile);
  if (!collection) {
    return;
  }
  collection->ForEach(
      [&](BrowserWindowInterface* browser) {
        TabStripModel* model = browser ? browser->GetTabStripModel() : nullptr;
        if (!model) {
          return true;
        }
        for (int i = 0; i < model->count(); ++i) {
          content::WebContents* wc = model->GetWebContentsAt(i);
          if (wc && sessions::SessionTabHelper::IdForTab(wc).id() == tab_id) {
            model->ActivateTabAt(i);
            if (browser->GetWindow()) {
              browser->GetWindow()->Activate();
            }
            return false;
          }
        }
        return true;
      },
      BrowserCollection::Order::kActivation);
}

void MdrKernelBridge::ArchiveTab(Profile* profile, int tab_id) {
  if (!profile) {
    return;
  }
  ProfileBrowserCollection* collection =
      ProfileBrowserCollection::GetForProfile(profile);
  if (!collection) {
    return;
  }

  content::WebContents* target_wc = nullptr;
  collection->ForEach(
      [&](BrowserWindowInterface* browser) {
        TabStripModel* model = browser ? browser->GetTabStripModel() : nullptr;
        if (!model) {
          return true;
        }
        if (tab_id <= 0) {
          target_wc = model->GetActiveWebContents();
          return target_wc == nullptr;
        }
        for (int i = 0; i < model->count(); ++i) {
          content::WebContents* wc = model->GetWebContentsAt(i);
          if (wc && sessions::SessionTabHelper::IdForTab(wc).id() == tab_id) {
            target_wc = wc;
            return false;
          }
        }
        return true;
      },
      BrowserCollection::Order::kActivation);

  if (MdrTabFeature* feature = MdrTabFeature::FromWebContents(target_wc)) {
    feature->ArchiveAndClose();
  }
}

void MdrKernelBridge::EnrichTabInfo(content::WebContents* wc,
                                    base::DictValue& tab_dict) {
  if (!wc) {
    return;
  }
  if (MdrTabFeature* feature = MdrTabFeature::FromWebContents(wc)) {
    if (feature->parent_tab_id().has_value()) {
      tab_dict.Set("parentId", *feature->parent_tab_id());
    }
    tab_dict.Set("volume", feature->audio_gain());
  }
  const std::string container_id =
      MdrContainerManager::GetContainerIdForWebContents(wc);
  if (!container_id.empty()) {
    tab_dict.Set("containerId", container_id);
  }
}

void MdrKernelBridge::EnsureMediaControllerBound() {
  if (!media_controller_manager_.is_bound() ||
      !media_controller_manager_.is_connected()) {
    media_controller_manager_.reset();
    content::GetMediaSessionService().BindMediaControllerManager(
        media_controller_manager_.BindNewPipeAndPassReceiver());
    media_controller_manager_.reset_on_disconnect();
  }
  if (!active_media_controller_.is_bound() ||
      !active_media_controller_.is_connected()) {
    active_media_controller_.reset();
    if (media_controller_manager_.is_bound()) {
      media_controller_manager_->CreateActiveMediaController(
          active_media_controller_.BindNewPipeAndPassReceiver());
      active_media_controller_.reset_on_disconnect();
    }
  }
}

void MdrKernelBridge::ControlMediaSession(Profile* profile,
                                          const std::string& action) {
  const std::string lower = base::ToLowerASCII(action);
  content::WebContents* media_wc = nullptr;
  content::MediaSession* target_session = nullptr;

  if (ProfileBrowserCollection* collection =
          profile ? ProfileBrowserCollection::GetForProfile(profile)
                  : nullptr) {
    content::WebContents* fallback_session_wc = nullptr;
    collection->ForEach(
        [&](BrowserWindowInterface* browser) {
          TabStripModel* model = browser ? browser->GetTabStripModel() : nullptr;
          if (!model) {
            return true;
          }
          for (int i = 0; i < model->count(); ++i) {
            content::WebContents* wc = model->GetWebContentsAt(i);
            if (!wc) {
              continue;
            }
            content::MediaSession* session =
                content::MediaSession::GetIfExists(wc);
            if (wc->IsCurrentlyAudible()) {
              media_wc = wc;
              target_session = session;
              return false;
            }
            if (session && !fallback_session_wc) {
              fallback_session_wc = wc;
            }
          }
          return true;
        },
        BrowserCollection::Order::kActivation);

    if (!media_wc && fallback_session_wc) {
      media_wc = fallback_session_wc;
      target_session = content::MediaSession::GetIfExists(fallback_session_wc);
    }
  }

  if (lower == "mute" && media_wc) {
    media_wc->SetAudioMuted(!media_wc->IsAudioMuted());
    return;
  }

  if (target_session) {
    if (lower == "next") {
      target_session->NextTrack();
      return;
    }
    if (lower == "prev" || lower == "previous") {
      target_session->PreviousTrack();
      return;
    }
    if (lower == "pause") {
      target_session->Suspend(content::MediaSession::SuspendType::kUI);
      return;
    }
    if (lower == "play" || lower == "resume") {
      target_session->Resume(content::MediaSession::SuspendType::kUI);
      return;
    }
    if (lower == "toggle" || lower.empty()) {
      auto info = target_session->GetMediaSessionInfoSync();
      const bool playing =
          info && info->playback_state ==
                      media_session::mojom::MediaPlaybackState::kPlaying;
      if (playing) {
        target_session->Suspend(content::MediaSession::SuspendType::kUI);
      } else {
        target_session->Resume(content::MediaSession::SuspendType::kUI);
      }
      return;
    }
  }

  // Fallback to global active MediaController service (handles OS/background
  // media sessions cleanly).
  EnsureMediaControllerBound();
  if (!active_media_controller_.is_bound()) {
    return;
  }
  if (lower == "next") {
    active_media_controller_->NextTrack();
  } else if (lower == "prev" || lower == "previous") {
    active_media_controller_->PreviousTrack();
  } else if (lower == "pause") {
    active_media_controller_->Suspend();
  } else if (lower == "play" || lower == "resume") {
    active_media_controller_->Resume();
  } else if (lower == "mute") {
    active_media_controller_->SetMute(true);
  } else {
    active_media_controller_->ToggleSuspendResume();
  }
}

bool MdrKernelBridge::OpenUrlInContainer(
    Profile* profile,
    const GURL& url,
    const std::string& container_id,
    content::WebContents* replace_contents) {
  BrowserWindowInterface* browser =
      FindActiveBrowser(profile, replace_contents);
  return MdrContainerManager::GetInstance()->OpenUrlInContainer(
      profile, browser, url, container_id, replace_contents);
}

std::optional<std::string> MdrKernelBridge::MatchContainerForHost(
    Profile* profile,
    std::string_view host) {
  return MdrContainerManager::GetInstance()->MatchContainerForHost(profile,
                                                                   host);
}

void MdrKernelBridge::RefreshContainers(Profile* profile) {
  MdrContainerManager::GetInstance()->RefreshFromDatabase(profile);
}

base::ListValue MdrKernelBridge::SearchBookmarks(Profile* profile,
                                                 const std::string& query,
                                                 int limit) {
  base::ListValue out;
  const int capped = std::clamp(limit, 1, 50);
  bookmarks::BookmarkModel* model =
      profile ? BookmarkModelFactory::GetForBrowserContext(profile) : nullptr;
  if (!model || !model->loaded()) {
    return out;
  }

  const std::string trimmed =
      std::string(base::TrimWhitespaceASCII(query, base::TRIM_ALL));
  if (trimmed.empty()) {
    CollectTopBookmarks(model->bookmark_bar_node(), capped, out);
    if (static_cast<int>(out.size()) < capped) {
      CollectTopBookmarks(model->other_node(), capped, out);
    }
    return out;
  }

  std::vector<bookmarks::TitledUrlMatch> matches = model->GetBookmarksMatching(
      base::UTF8ToUTF16(trimmed), static_cast<size_t>(capped),
      query_parser::MatchingAlgorithm::DEFAULT);
  for (const auto& m : matches) {
    if (!m.node) {
      continue;
    }
    base::DictValue item;
    item.Set("title", base::UTF16ToUTF8(m.node->GetTitledUrlNodeTitle()));
    item.Set("url", m.node->GetTitledUrlNodeUrl().spec());
    out.Append(std::move(item));
  }
  return out;
}

void MdrKernelBridge::EnsureTrayController(Profile* profile) {
  if (!profile || profile->IsOffTheRecord()) {
    return;
  }
  MdrCoreService* core = MdrCoreServiceFactory::GetForProfile(profile);
  if (!core) {
    return;
  }
  if (!tray_controller_) {
    tray_controller_ = std::make_unique<MdrTrayController>();
  }
  tray_controller_->AddProfile(profile, core);
}

void MdrKernelBridge::SyncProxyTray(Profile* profile) {
  EnsureTrayController(profile);
}

void MdrKernelBridge::OnCoreServiceShutdown(Profile* profile) {
  eye_dropper_session_.reset();
  if (tray_controller_) {
    tray_controller_->RemoveProfile(profile);
    if (tray_controller_->empty()) {
      tray_controller_.reset();
    }
  }
}

void MdrKernelBridge::StartNativeEyeDropper(Profile* profile) {
  if (!profile) {
    return;
  }
  const bool had_overlay = MdrHubBubble::IsOpen();
  MdrHubBubble::CloseActive();
  CloseCommandPalette(profile);

  // Give closing popups (Hub bubble / Command Palette) a brief frame to vacate
  // the Windows compositor before EyeDropperView captures the desktop snapshot.
  const base::TimeDelta delay =
      had_overlay ? base::Milliseconds(100) : base::Milliseconds(20);
  base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(
      FROM_HERE,
      base::BindOnce(&MdrKernelBridge::LaunchNativeEyeDropperNow,
                     base::Unretained(this), profile->GetWeakPtr()),
      delay);
}

void MdrKernelBridge::LaunchNativeEyeDropperNow(base::WeakPtr<Profile> profile) {
  if (!profile) {
    return;
  }
  BrowserWindowInterface* browser = FindActiveBrowser(profile.get());
  if (!browser) {
    return;
  }
  gfx::NativeView native_view = gfx::NativeView();
  if (TabStripModel* model = browser->GetTabStripModel()) {
    if (content::WebContents* wc = model->GetActiveWebContents()) {
      native_view = wc->GetNativeView();
    }
  }
  if (!native_view) {
    if (BrowserView* bv = BrowserView::GetBrowserViewForBrowser(browser)) {
      native_view = bv->GetNativeWindow();
    }
  }
  if (!native_view) {
    return;
  }

  MdrCoreService* core = MdrCoreServiceFactory::GetForProfile(profile.get());
  eye_dropper_session_.reset();
  auto session = std::make_unique<NativeEyeDropperSession>(
      core ? core->GetWeakPtr() : nullptr,
      base::BindOnce(&MdrKernelBridge::OnNativeEyeDropperFinished,
                     base::Unretained(this)));
  if (session->Start(native_view)) {
    eye_dropper_session_ = std::move(session);
  }
}

void MdrKernelBridge::OnNativeEyeDropperFinished() {
  eye_dropper_session_.reset();
}

bool MdrKernelBridge::ToggleCompactMode(Profile* profile,
                                        std::optional<bool> force_enabled) {
  BrowserWindowInterface* browser = FindActiveBrowser(profile);
  if (MdrWin11Shell* shell = browser ? MdrWin11Shell::From(browser) : nullptr) {
    if (force_enabled.has_value()) {
      shell->SetCompactModeEnabled(*force_enabled);
    } else {
      shell->ToggleCompactMode();
    }
    return shell->IsCompactModeEnabled();
  }
  return false;
}

bool MdrKernelBridge::ToggleVerticalTabs(Profile* profile,
                                         std::optional<bool> force_enabled) {
  BrowserWindowInterface* browser = FindActiveBrowser(profile);
  if (MdrWin11Shell* shell = browser ? MdrWin11Shell::From(browser) : nullptr) {
    if (force_enabled.has_value()) {
      shell->SetVerticalTabsEnabled(*force_enabled);
    } else {
      shell->ToggleVerticalTabs();
    }
    return shell->IsVerticalTabsEnabled();
  }
  return false;
}

void MdrKernelBridge::ApplyOverlayScrollbar(bool enabled) {
  MdrWin11Shell::ApplyOverlayScrollbarPreference(enabled);
}

}  // namespace mdr
