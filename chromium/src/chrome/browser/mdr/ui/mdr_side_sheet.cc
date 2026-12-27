// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/ui/mdr_side_sheet.h"

#include <utility>

#include "base/functional/bind.h"
#include "base/strings/escape.h"
#include "base/values.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/media/webrtc/media_capture_devices_dispatcher.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/side_panel/side_panel_content_proxy.h"
#include "chrome/browser/ui/side_panel/side_panel_entry.h"
#include "chrome/browser/ui/side_panel/side_panel_entry_id.h"
#include "chrome/browser/ui/side_panel/side_panel_entry_key.h"
#include "chrome/browser/ui/side_panel/side_panel_enums.h"
#include "chrome/browser/ui/side_panel/side_panel_registry.h"
#include "chrome/browser/ui/side_panel/side_panel_ui.h"
#include "chrome/browser/ui/side_panel/side_panel_util.h"
#include "chrome/browser/ui/views/eye_dropper/eye_dropper.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "content/public/browser/eye_dropper.h"
#include "ui/base/metadata/metadata_header_macros.h"
#include "ui/base/metadata/metadata_impl_macros.h"
#include "ui/views/controls/webview/webview.h"
#include "url/gurl.h"

namespace mdr {

namespace {

constexpr int kMdrSideSheetDefaultWidth = 396;

// Custom WebView that wires Chromium's native screen-wide EyeDropper loupe AND
// MediaCaptureDevicesDispatcher so both `new window.EyeDropper().open()` and
// `navigator.mediaDevices.getDisplayMedia()` / microphone `getUserMedia()` work
// seamlessly inside the Right Side Sheet (`mdr://sidepanel/`).
class MdrSideSheetWebView : public views::WebView {
  METADATA_HEADER(MdrSideSheetWebView, views::WebView)

 public:
  explicit MdrSideSheetWebView(content::BrowserContext* browser_context)
      : views::WebView(browser_context) {}
  ~MdrSideSheetWebView() override = default;

  std::unique_ptr<content::EyeDropper> OpenEyeDropper(
      content::RenderFrameHost* frame,
      content::EyeDropperListener* listener) override {
    return ShowEyeDropper(frame, listener);
  }

  void RequestMediaAccessPermission(
      content::WebContents* web_contents,
      const content::MediaStreamRequest& request,
      content::MediaResponseCallback callback) override {
    MediaCaptureDevicesDispatcher::GetInstance()->ProcessMediaAccessRequest(
        web_contents, request, std::move(callback), /*extension=*/nullptr);
  }

  bool CheckMediaAccessPermission(
      content::RenderFrameHost* render_frame_host,
      const url::Origin& security_origin,
      blink::mojom::MediaStreamType type) override {
    return MediaCaptureDevicesDispatcher::GetInstance()
        ->CheckMediaAccessPermission(render_frame_host, security_origin, type);
  }
};

BEGIN_METADATA(MdrSideSheetWebView)
END_METADATA

}  // namespace

DEFINE_USER_DATA(MdrSideSheet);

// static
MdrSideSheet* MdrSideSheet::From(BrowserWindowInterface* browser) {
  return browser ? Get(browser->GetUnownedUserDataHost()) : nullptr;
}

MdrSideSheet::MdrSideSheet(BrowserWindowInterface* browser,
                           SidePanelRegistry* global_registry)
    : browser_(browser),
      scoped_unowned_user_data_(browser->GetUnownedUserDataHost(), *this) {
  if (!global_registry) {
    return;
  }
  auto entry = std::make_unique<SidePanelEntry>(
      SidePanelEntry::Key(SidePanelEntryId::kMdrSideSheet),
      base::BindRepeating(&MdrSideSheet::CreateSideSheetView,
                          base::Unretained(this)),
      base::BindRepeating([]() { return kMdrSideSheetDefaultWidth; }));
  entry->set_should_show_header(false);
  global_registry->Register(std::move(entry));
}

MdrSideSheet::~MdrSideSheet() {
  active_web_view_ = nullptr;
}

void MdrSideSheet::ShowTab(std::string_view tab) {
  if (!tab.empty()) {
    pending_tab_ = std::string(tab);
  }
  if (!browser_) {
    return;
  }
  if (SidePanelUI* side_panel_ui = SidePanelUI::From(browser_)) {
    side_panel_ui->Show(SidePanelEntryId::kMdrSideSheet,
                        SidePanelOpenTrigger::kPinnedEntryToolbarButton);
  }
  if (MdrCoreService* core =
          MdrCoreServiceFactory::GetForProfile(browser_->GetProfile())) {
    base::DictValue payload;
    payload.Set("tab", pending_tab_);
    core->BroadcastEvent("sidepanel:tab", base::Value(std::move(payload)));
  }
}

void MdrSideSheet::Toggle() {
  if (!browser_) {
    return;
  }
  if (SidePanelUI* side_panel_ui = SidePanelUI::From(browser_)) {
    side_panel_ui->Toggle(SidePanelEntryKey(SidePanelEntryId::kMdrSideSheet),
                          SidePanelOpenTrigger::kPinnedEntryToolbarButton);
  }
}

std::unique_ptr<views::View> MdrSideSheet::CreateSideSheetView(
    SidePanelEntryScope& scope) {
  Profile* profile = scope.GetBrowserWindowInterface().GetProfile();
  auto web_view = std::make_unique<MdrSideSheetWebView>(profile);
  web_view->SetPreferredSize(gfx::Size(kMdrSideSheetDefaultWidth, 640));

  std::string url_spec = std::string(kMdrSidePanelUrl);
  if (const std::string tab = std::exchange(pending_tab_, {}); !tab.empty()) {
    url_spec +=
        "?tab=" + base::EscapeQueryParamValue(tab, /*use_plus=*/false);
  }
  web_view->LoadInitialURL(GURL(url_spec));
  SidePanelUtil::GetSidePanelContentProxy(web_view.get())->SetAvailable(true);
  active_web_view_ = web_view.get();
  return web_view;
}

}  // namespace mdr
