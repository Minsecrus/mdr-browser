// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/ui/mdr_split_sync_controller.h"

#include <cmath>
#include <utility>
#include <vector>

#include "base/containers/span.h"
#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/json/json_writer.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"
#include "base/time/time.h"
#include "base/values.h"
#include "chrome/browser/mdr/mdr_tab_helper.h"
#include "chrome/browser/ui/browser_tabstrip.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/tabs/split_tab_metrics.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "components/split_tabs/split_tab_visual_data.h"
#include "components/tabs/public/split_tab_data.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/web_contents.h"
#include "content/public/common/isolated_world_ids.h"
#include "third_party/blink/public/common/user_agent/user_agent_metadata.h"
#include "ui/base/page_transition_types.h"

namespace mdr {

namespace {

constexpr char kMobileSyncUserAgent[] =
    "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/160.0.0.0 Mobile Safari/537.36";

constexpr int kMobileSyncViewportWidth = 390;
constexpr int kMobileSyncViewportHeight = 844;
constexpr double kMobileSplitRatio = 0.65;
// Matches ISOLATED_WORLD_ID_CHROME_INTERNAL (ISOLATED_WORLD_ID_CONTENT_END + 3)
// and stays within [ISOLATED_WORLD_ID_GLOBAL + 1, ISOLATED_WORLD_ID_MAX].
constexpr int32_t kMdrSyncIsolatedWorldId =
    content::ISOLATED_WORLD_ID_CONTENT_END + 3;

}  // namespace

DEFINE_USER_DATA(MdrSplitSyncController);

// static
MdrSplitSyncController* MdrSplitSyncController::From(
    BrowserWindowInterface* browser) {
  return browser ? Get(browser->GetUnownedUserDataHost()) : nullptr;
}

MdrSplitSyncController::MdrSplitSyncController(BrowserWindowInterface* browser)
    : browser_(browser),
      scoped_unowned_user_data_(browser->GetUnownedUserDataHost(), *this) {}

MdrSplitSyncController::~MdrSplitSyncController() {
  sync_timer_.Stop();
  DetachMobileEmulation();
}

void MdrSplitSyncController::OpenInSplitView(const GURL& url,
                                             bool mobile_sync) {
  if (!browser_ || !url.is_valid()) {
    return;
  }
  TabStripModel* model = browser_->GetTabStripModel();
  if (!model || model->empty()) {
    return;
  }

  const int left_idx = model->active_index();
  content::WebContents* left_wc = model->GetWebContentsAt(left_idx);
  if (!left_wc) {
    return;
  }

  // Deduplicate existing mdr:// tabs when opening a normal Split View pane
  // (e.g. pairing with an already-open mdr://settings or mdr://reader tab
  // instead of spawning a second copy).
  int existing_mdr_idx = TabStripModel::kNoTab;
  if (!mobile_sync && IsMdrUrl(url)) {
    const std::string target_host =
        url.SchemeIs(kLabScheme) ? std::string(kMdrLabHost)
                                 : base::ToLowerASCII(url.host());
    if (!target_host.empty() && target_host != kMdrHomeHost &&
        target_host != kMdrSidePanelHost && target_host != kMdrOverlayHost) {
      for (int i = 0; i < model->count(); ++i) {
        content::WebContents* wc = model->GetWebContentsAt(i);
        if (!wc) {
          continue;
        }
        GURL tab_url = wc->GetVisibleURL();
        if (!tab_url.is_valid() || tab_url.is_empty()) {
          tab_url = wc->GetLastCommittedURL();
        }
        if (!IsMdrUrl(tab_url)) {
          continue;
        }
        const std::string tab_host =
            tab_url.SchemeIs(kLabScheme) ? std::string(kMdrLabHost)
                                         : base::ToLowerASCII(tab_url.host());
        if (tab_host != target_host) {
          continue;
        }
        if (target_host == kMdrReaderHost &&
            tab_url.GetQuery() != url.GetQuery()) {
          continue;
        }
        existing_mdr_idx = i;
        break;
      }
    }
  }

  if (existing_mdr_idx == left_idx) {
    return;
  }
  const auto left_split = model->GetSplitForTab(left_idx);
  if (existing_mdr_idx != TabStripModel::kNoTab && left_split.has_value() &&
      model->GetSplitForTab(existing_mdr_idx) == left_split) {
    model->ActivateTabAt(existing_mdr_idx);
    if (content::WebContents* wc = model->GetWebContentsAt(existing_mdr_idx)) {
      wc->Focus();
    }
    return;
  }

  // Reuse an existing standalone mdr:// tab if one is open in this window.
  content::WebContents* right_wc = nullptr;
  int right_idx = TabStripModel::kNoTab;
  if (existing_mdr_idx != TabStripModel::kNoTab &&
      !model->GetSplitForTab(existing_mdr_idx).has_value()) {
    right_wc = model->GetWebContentsAt(existing_mdr_idx);
  }

  // If active tab is already split, close previous split first.
  if (auto existing = model->GetSplitForTab(left_idx)) {
    model->RemoveSplit(*existing);
  }

  if (right_wc) {
    right_idx = model->GetIndexOfWebContents(right_wc);
  } else {
    right_wc = chrome::AddAndReturnTabAt(
        browser_, url, model->active_index() + 1, /*foreground=*/false);
    if (!right_wc) {
      return;
    }
    right_idx = model->GetIndexOfWebContents(right_wc);
  }
  if (right_idx == TabStripModel::kNoTab) {
    return;
  }

  split_tabs::SplitTabVisualData visual(
      split_tabs::SplitTabLayout::kSideBySide,
      mobile_sync ? kMobileSplitRatio : 0.5);
  split_tabs::SplitTabId split_id = model->AddToNewSplit(
      std::vector<int>{right_idx}, visual,
      split_tabs::SplitTabCreatedSource::kToolbarButton);

  active_split_id_ = split_id;
  if (mobile_sync) {
    multi_viewport_active_ = true;
    desktop_wc_ = left_wc;
    mobile_wc_ = right_wc;
    last_synced_url_ = url;
    last_scroll_ratio_ = -1.0;
    ApplyMobileEmulation(mobile_wc_);
    if (MdrTabHelper* left_helper =
            MdrTabHelper::GetOrCreateForWebContents(desktop_wc_)) {
      left_helper->ExecutePageAction("splitSyncStart", "{\"role\":\"master\"}");
    }
    if (MdrTabHelper* right_helper =
            MdrTabHelper::GetOrCreateForWebContents(mobile_wc_)) {
      right_helper->ExecutePageAction("splitSyncStart", "{\"role\":\"slave\"}");
    }
    sync_timer_.Start(FROM_HERE, base::Milliseconds(180), this,
                      &MdrSplitSyncController::SyncScrollAndNavigation);
  }
}

void MdrSplitSyncController::ToggleSplitView() {
  if (!browser_) {
    return;
  }
  TabStripModel* model = browser_->GetTabStripModel();
  if (!model || model->empty()) {
    return;
  }
  const int active_idx = model->active_index();
  if (auto existing = model->GetSplitForTab(active_idx)) {
    sync_timer_.Stop();
    DetachMobileEmulation();
    multi_viewport_active_ = false;
    active_split_id_.reset();
    model->RemoveSplit(*existing);
    return;
  }

  // Pair with the next tab if available, otherwise open a fresh mdr://home tab.
  if (active_idx + 1 < model->count()) {
    split_tabs::SplitTabVisualData visual(
        split_tabs::SplitTabLayout::kSideBySide, 0.5);
    active_split_id_ = model->AddToNewSplit(
        std::vector<int>{active_idx + 1}, visual,
        split_tabs::SplitTabCreatedSource::kToolbarButton);
  } else {
    OpenInSplitView(GURL("mdr://home/"), /*mobile_sync=*/false);
  }
}

void MdrSplitSyncController::ToggleMultiViewportSync(
    std::optional<bool> force_enabled) {
  const bool want_enable = force_enabled.value_or(!multi_viewport_active_);
  if (!want_enable) {
    sync_timer_.Stop();
    DetachMobileEmulation();
    multi_viewport_active_ = false;
    if (browser_ && browser_->GetTabStripModel() &&
        active_split_id_.has_value() &&
        browser_->GetTabStripModel()->ContainsSplit(*active_split_id_)) {
      browser_->GetTabStripModel()->RemoveSplit(*active_split_id_);
    }
    active_split_id_.reset();
    desktop_wc_ = nullptr;
    mobile_wc_ = nullptr;
    return;
  }

  if (!browser_ || !browser_->GetTabStripModel()) {
    return;
  }
  content::WebContents* active =
      browser_->GetTabStripModel()->GetActiveWebContents();
  const GURL url =
      active && active->GetLastCommittedURL().is_valid()
          ? active->GetLastCommittedURL()
          : GURL("mdr://home/");
  OpenInSplitView(url, /*mobile_sync=*/true);
}

void MdrSplitSyncController::ApplyMobileEmulation(
    content::WebContents* mobile_wc) {
  DetachMobileEmulation();
  if (!mobile_wc) {
    return;
  }
  mobile_wc->SetUserAgentOverride(
      blink::UserAgentOverride::UserAgentOnly(kMobileSyncUserAgent),
      /*override_in_new_tabs=*/false);

  // Reload with mobile UA applied.
  const GURL url = mobile_wc->GetLastCommittedURL();
  if (url.is_valid()) {
    content::NavigationController::LoadURLParams params(url);
    params.override_user_agent =
        content::NavigationController::UA_OVERRIDE_TRUE;
    mobile_wc->GetController().LoadURLWithParams(params);
  }

  // Apply crisp mobile viewport metrics (390x844 @ DPR 2, touch enabled) via
  // public DevToolsAgentHost protocol.
  mobile_devtools_host_ = content::DevToolsAgentHost::GetOrCreateFor(mobile_wc);
  if (mobile_devtools_host_ && mobile_devtools_host_->AttachClient(this)) {
    base::DictValue msg;
    msg.Set("id", 1);
    msg.Set("method", "Emulation.setDeviceMetricsOverride");
    base::DictValue p;
    p.Set("width", kMobileSyncViewportWidth);
    p.Set("height", kMobileSyncViewportHeight);
    p.Set("deviceScaleFactor", 2.0);
    p.Set("mobile", true);
    msg.Set("params", std::move(p));
    if (auto json = base::WriteJson(msg)) {
      mobile_devtools_host_->DispatchProtocolMessage(
          this, base::as_byte_span(*json));
    }

    base::DictValue touch_msg;
    touch_msg.Set("id", 2);
    touch_msg.Set("method", "Emulation.setTouchEmulationEnabled");
    base::DictValue tp;
    tp.Set("enabled", true);
    touch_msg.Set("params", std::move(tp));
    if (auto json = base::WriteJson(touch_msg)) {
      mobile_devtools_host_->DispatchProtocolMessage(
          this, base::as_byte_span(*json));
    }
  }
}

void MdrSplitSyncController::DetachMobileEmulation() {
  if (mobile_devtools_host_) {
    mobile_devtools_host_->DetachClient(this);
    mobile_devtools_host_.reset();
  }
}

void MdrSplitSyncController::SyncScrollAndNavigation() {
  if (!multi_viewport_active_ || !browser_ || !browser_->GetTabStripModel()) {
    sync_timer_.Stop();
    return;
  }
  TabStripModel* model = browser_->GetTabStripModel();
  if (!desktop_wc_ || !mobile_wc_ ||
      model->GetIndexOfWebContents(desktop_wc_) == TabStripModel::kNoTab ||
      model->GetIndexOfWebContents(mobile_wc_) == TabStripModel::kNoTab) {
    ToggleMultiViewportSync(false);
    return;
  }

  // 1. Sync navigation URL from Desktop pane -> Mobile pane.
  const GURL desktop_url = desktop_wc_->GetLastCommittedURL();
  if (desktop_url.is_valid() && desktop_url != last_synced_url_ &&
      desktop_url.SchemeIsHTTPOrHTTPS()) {
    last_synced_url_ = desktop_url;
    content::NavigationController::LoadURLParams params(desktop_url);
    params.override_user_agent =
        content::NavigationController::UA_OVERRIDE_TRUE;
    mobile_wc_->GetController().LoadURLWithParams(params);
  }

  // 2. Sync normalized scroll ratio from Desktop pane -> Mobile pane.
  content::RenderFrameHost* rfh = desktop_wc_->GetPrimaryMainFrame();
  if (!rfh || !rfh->IsRenderFrameLive() ||
      rfh->GetLifecycleState() !=
          content::RenderFrameHost::LifecycleState::kActive) {
    return;
  }
  rfh->ExecuteJavaScriptInIsolatedWorld(
      u"(() => { const max = Math.max(1, "
      u"document.documentElement.scrollHeight - window.innerHeight); "
      u"return window.scrollY / max; })()",
      base::BindOnce(
          [](base::WeakPtr<MdrSplitSyncController> self, base::Value result) {
            if (!self || !self->multi_viewport_active_ || !self->mobile_wc_ ||
                !self->browser_ || !self->browser_->GetTabStripModel() ||
                self->browser_->GetTabStripModel()->GetIndexOfWebContents(
                    self->mobile_wc_) == TabStripModel::kNoTab ||
                !result.is_double()) {
              return;
            }
            const double ratio = result.GetDouble();
            if (std::abs(ratio - self->last_scroll_ratio_) < 0.005) {
              return;
            }
            self->last_scroll_ratio_ = ratio;
            if (MdrTabHelper* helper =
                    MdrTabHelper::GetOrCreateForWebContents(self->mobile_wc_)) {
              base::DictValue payload;
              payload.Set("scrollRatio", ratio);
              helper->ExecutePageAction(
                  "splitSyncScroll", base::WriteJson(payload).value_or("{}"));
            }
            if (content::RenderFrameHost* mrfh =
                    self->mobile_wc_->GetPrimaryMainFrame();
                mrfh && mrfh->IsRenderFrameLive() &&
                mrfh->GetLifecycleState() ==
                    content::RenderFrameHost::LifecycleState::kActive) {
              std::u16string js =
                  u"(() => { const max = Math.max(1, "
                  u"document.documentElement.scrollHeight - "
                  u"window.innerHeight); window.scrollTo(0, max * " +
                  base::UTF8ToUTF16(base::NumberToString(ratio)) + u"); })()";
              mrfh->ExecuteJavaScriptInIsolatedWorld(js, base::NullCallback(),
                                                     kMdrSyncIsolatedWorldId);
            }
          },
          weak_factory_.GetWeakPtr()),
      kMdrSyncIsolatedWorldId);
}

void MdrSplitSyncController::DispatchProtocolMessage(
    content::DevToolsAgentHost* /*agent_host*/,
    base::span<const uint8_t> /*message*/) {}

void MdrSplitSyncController::AgentHostClosed(
    content::DevToolsAgentHost* /*agent_host*/) {
  mobile_devtools_host_.reset();
}

}  // namespace mdr
