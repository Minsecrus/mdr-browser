// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/ui/mdr_web_panel_manager.h"

#include <utility>

#include "base/functional/bind.h"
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
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/web_contents.h"
#include "third_party/blink/public/common/user_agent/user_agent_metadata.h"
#include "ui/base/page_transition_types.h"
#include "ui/views/controls/webview/webview.h"
#include "ui/views/layout/fill_layout.h"

namespace mdr {

namespace {

constexpr int kWebPanelDefaultWidth = 390;

// Mobile UA used for narrow persistent Web Panels so responsive mobile layouts
// render cleanly inside the side panel.
constexpr char kMobileWebPanelUserAgent[] =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/160.0.0.0 Mobile Safari/537.36";

class PersistentWebPanelHostView : public views::WebView {
 public:
  PersistentWebPanelHostView(Profile* profile,
                             base::OnceClosure on_destroy_cb)
      : views::WebView(profile), on_destroy_cb_(std::move(on_destroy_cb)) {}

  ~PersistentWebPanelHostView() override {
    // Detach WebContents before destruction so the manager keeps it alive!
    SetWebContents(nullptr);
    if (on_destroy_cb_) {
      std::move(on_destroy_cb_).Run();
    }
  }

 private:
  base::OnceClosure on_destroy_cb_;
};

}  // namespace

DEFINE_USER_DATA(MdrWebPanelManager);

// static
MdrWebPanelManager* MdrWebPanelManager::From(BrowserWindowInterface* browser) {
  return browser ? Get(browser->GetUnownedUserDataHost()) : nullptr;
}

MdrWebPanelManager::MdrWebPanelManager(BrowserWindowInterface* browser,
                                       SidePanelRegistry* global_registry)
    : browser_(browser),
      scoped_unowned_user_data_(browser->GetUnownedUserDataHost(), *this) {
  if (!global_registry) {
    return;
  }
  auto entry = std::make_unique<SidePanelEntry>(
      SidePanelEntry::Key(SidePanelEntryId::kMdrWebPanel),
      base::BindRepeating(&MdrWebPanelManager::CreateWebPanelHostView,
                          base::Unretained(this)),
      base::BindRepeating([]() { return kWebPanelDefaultWidth; }));
  global_registry->Register(std::move(entry));
}

MdrWebPanelManager::~MdrWebPanelManager() {
  if (host_web_view_) {
    host_web_view_->SetWebContents(nullptr);
    host_web_view_ = nullptr;
  }
  panels_.clear();
}

void MdrWebPanelManager::OpenPanel(const std::string& panel_id,
                                   const GURL& url,
                                   bool mobile_ua) {
  if (!browser_ || panel_id.empty() || !url.is_valid()) {
    return;
  }
  active_panel_id_ = panel_id;
  GetOrCreatePanelContents(panel_id, url, mobile_ua);

  if (SidePanelUI* side_panel_ui = SidePanelUI::From(browser_)) {
    side_panel_ui->Show(SidePanelEntryId::kMdrWebPanel,
                        SidePanelOpenTrigger::kPinnedEntryToolbarButton);
  }
  AttachActiveContentsToHost();
}

void MdrWebPanelManager::RemovePanel(const std::string& panel_id) {
  auto it = panels_.find(panel_id);
  if (it == panels_.end()) {
    return;
  }
  if (host_web_view_ &&
      host_web_view_->GetWebContents() == it->second.web_contents.get()) {
    host_web_view_->SetWebContents(nullptr);
  }
  panels_.erase(it);
}

content::WebContents* MdrWebPanelManager::GetOrCreatePanelContents(
    const std::string& panel_id,
    const GURL& url,
    bool mobile_ua) {
  auto it = panels_.find(panel_id);
  if (it != panels_.end() && it->second.web_contents) {
    if (it->second.url != url) {
      it->second.url = url;
      content::NavigationController::LoadURLParams params(url);
      params.transition_type = ui::PAGE_TRANSITION_AUTO_TOPLEVEL;
      params.override_user_agent =
          mobile_ua ? content::NavigationController::UA_OVERRIDE_TRUE
                    : content::NavigationController::UA_OVERRIDE_FALSE;
      it->second.web_contents->GetController().LoadURLWithParams(params);
    }
    return it->second.web_contents.get();
  }

  Profile* profile = browser_ ? browser_->GetProfile() : nullptr;
  if (!profile) {
    return nullptr;
  }
  content::WebContents::CreateParams create_params(profile);
  auto wc = content::WebContents::Create(create_params);
  if (mobile_ua) {
    wc->SetUserAgentOverride(
        blink::UserAgentOverride::UserAgentOnly(kMobileWebPanelUserAgent),
        /*override_in_new_tabs=*/false);
  }

  content::NavigationController::LoadURLParams params(url);
  params.transition_type = ui::PAGE_TRANSITION_AUTO_TOPLEVEL;
  params.override_user_agent =
      mobile_ua ? content::NavigationController::UA_OVERRIDE_TRUE
                : content::NavigationController::UA_OVERRIDE_FALSE;
  wc->GetController().LoadURLWithParams(params);

  PanelEntry entry;
  entry.url = url;
  entry.mobile_ua = mobile_ua;
  entry.web_contents = std::move(wc);
  auto* raw = entry.web_contents.get();
  panels_[panel_id] = std::move(entry);
  return raw;
}

void MdrWebPanelManager::AttachActiveContentsToHost() {
  if (!host_web_view_) {
    return;
  }
  auto it = panels_.find(active_panel_id_);
  if (it == panels_.end() || !it->second.web_contents) {
    GetOrCreatePanelContents("dict", GURL("https://www.bing.com/dict"),
                             /*mobile_ua=*/true);
    active_panel_id_ = "dict";
    it = panels_.find(active_panel_id_);
  }
  if (it != panels_.end() && it->second.web_contents) {
    host_web_view_->SetWebContents(it->second.web_contents.get());
  }
}

std::unique_ptr<views::View> MdrWebPanelManager::CreateWebPanelHostView(
    SidePanelEntryScope& scope) {
  Profile* profile = scope.GetBrowserWindowInterface().GetProfile();
  auto view = std::make_unique<PersistentWebPanelHostView>(
      profile, base::BindOnce(
                   [](base::WeakPtr<MdrWebPanelManager> self) {
                     if (self) {
                       self->host_web_view_ = nullptr;
                     }
                   },
                   weak_factory_.GetWeakPtr()));
  view->SetPreferredSize(gfx::Size(kWebPanelDefaultWidth, 640));
  host_web_view_ = view.get();
  AttachActiveContentsToHost();
  SidePanelUtil::GetSidePanelContentProxy(view.get())->SetAvailable(true);
  return view;
}

}  // namespace mdr
