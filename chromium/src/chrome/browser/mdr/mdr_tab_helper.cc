// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/mdr_tab_helper.h"

#include <utility>

#include "base/containers/span.h"
#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/hash/sha1.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/strings/escape.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "base/time/time.h"
#include "base/values.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/mdr_matrix_session.h"
#include "chrome/browser/mdr/mdr_shell_delegate.h"
#include "chrome/browser/mdr/services/mdr_file_watcher_service.h"
#include "chrome/browser/mdr/services/mdr_http_gateway.h"
#include "chrome/browser/mdr/storage/mdr_database.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "components/sessions/content/session_tab_helper.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/navigation_handle.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/security_principal.h"
#include "content/public/browser/site_instance.h"
#include "content/public/browser/web_contents.h"
#include "content/public/common/isolated_world_ids.h"
#include "net/base/filename_util.h"
#include "third_party/blink/public/common/associated_interfaces/associated_interface_provider.h"
#include "ui/base/page_transition_types.h"
#include "ui/base/window_open_disposition.h"
#include "url/gurl.h"

namespace mdr {

WEB_CONTENTS_USER_DATA_KEY_IMPL(MdrTabHelper);

MdrTabHelper::MdrTabHelper(content::WebContents* web_contents)
    : content::WebContentsObserver(web_contents),
      content::WebContentsUserData<MdrTabHelper>(*web_contents) {}

MdrTabHelper::~MdrTabHelper() {
  StopPdfWatch();
}

MdrCoreService* MdrTabHelper::GetCoreService() const {
  if (!web_contents()) {
    return nullptr;
  }
  return MdrCoreServiceFactory::GetForBrowserContext(
      web_contents()->GetBrowserContext());
}

mojo::AssociatedRemote<mojom::MdrRenderFrame>
MdrTabHelper::GetRenderFrameRemote(content::RenderFrameHost* rfh) {
  mojo::AssociatedRemote<mojom::MdrRenderFrame> remote;
  // Page tools (text extraction, scripts, selection actions) never reach into
  // private conversations. The site is known before the document commits.
  if (rfh && rfh->GetSiteInstance()->GetSecurityPrincipal().SchemeIs(kMdrScheme) &&
      rfh->GetSiteInstance()->GetSecurityPrincipal().GetHost() ==
          kMdrMatrixHost) {
    return remote;
  }
  if (rfh && rfh->IsRenderFrameLive() && rfh->GetRemoteAssociatedInterfaces()) {
    rfh->GetRemoteAssociatedInterfaces()->GetInterface(&remote);
  }
  return remote;
}

void MdrTabHelper::PushHostChannelToFrame(content::RenderFrameHost* rfh) {
  auto remote = GetRenderFrameRemote(rfh);
  if (!remote.is_bound()) {
    return;
  }
  mojo::PendingRemote<mojom::MdrRenderFrameHost> host_remote;
  host_receivers_.Add(this, host_remote.InitWithNewPipeAndPassReceiver(),
                      rfh->GetGlobalId());
  remote->BindHost(std::move(host_remote));
}

void MdrTabHelper::RenderFrameCreated(
    content::RenderFrameHost* render_frame_host) {
  if (!render_frame_host) {
    return;
  }
  PushHostChannelToFrame(render_frame_host);
}

void MdrTabHelper::ReadyToCommitNavigation(
    content::NavigationHandle* navigation_handle) {
  if (!navigation_handle || navigation_handle->IsSameDocument()) {
    return;
  }
  content::RenderFrameHost* rfh = navigation_handle->GetRenderFrameHost();
  if (!rfh) {
    return;
  }
  const GURL& url = navigation_handle->GetURL();
  if (!url.SchemeIsHTTPOrHTTPS()) {
    return;
  }

  MdrCoreService* core = GetCoreService();
  if (!core) {
    return;
  }

  PushHostChannelToFrame(rfh);
  auto remote = GetRenderFrameRemote(rfh);
  if (!remote.is_bound()) {
    return;
  }
  auto payload = core->BuildDomainPayloadForUrl(url);
  if (time_dilation_ != 1.0) {
    payload->time_dilation = time_dilation_;
  }
  if (god_mode_) {
    payload->god_mode = true;
    if (payload->page_agent_js.empty()) {
      if (auto core_js = core->GetCachedAgentModuleJs("core")) {
        payload->page_agent_js = std::move(*core_js);
      }
    }
  }
  remote->ApplyDomainPayload(std::move(payload));
}

void MdrTabHelper::DidFinishNavigation(
    content::NavigationHandle* navigation_handle) {
  if (!navigation_handle || !navigation_handle->IsInPrimaryMainFrame() ||
      !navigation_handle->HasCommitted() ||
      navigation_handle->IsSameDocument()) {
    return;
  }
  const GURL& url = navigation_handle->GetURL();
  base::FilePath file_path;
  if (url.SchemeIsFile() && net::FileURLToFilePath(url, &file_path) &&
      base::EndsWith(file_path.AsUTF8Unsafe(), ".pdf",
                     base::CompareCase::INSENSITIVE_ASCII)) {
    StartPdfWatch(file_path);
  } else {
    StopPdfWatch();
  }
}

void MdrTabHelper::WebContentsDestroyed() {
  StopPdfWatch();
}

void MdrTabHelper::StartPdfWatch(const base::FilePath& file_path) {
  if (file_path.empty()) {
    StopPdfWatch();
    return;
  }
  if (!pdf_watch_id_.empty() && file_path == watched_pdf_path_) {
    return;
  }
  StopPdfWatch();
  MdrCoreService* core = GetCoreService();
  if (!core || !core->file_watcher()) {
    return;
  }
  pdf_watch_id_ = core->file_watcher()->WatchFile(file_path);
  watched_pdf_path_ = file_path;
  core_event_sub_ = core->AddEventListener(base::BindRepeating(
      &MdrTabHelper::OnCoreEvent, weak_ptr_factory_.GetWeakPtr()));
}

void MdrTabHelper::StopPdfWatch() {
  core_event_sub_ = {};
  if (!pdf_watch_id_.empty()) {
    if (MdrCoreService* core = GetCoreService();
        core && core->file_watcher()) {
      core->file_watcher()->UnwatchFile(pdf_watch_id_);
    }
    pdf_watch_id_.clear();
  }
  watched_pdf_path_.clear();
}

void MdrTabHelper::OnCoreEvent(const std::string& channel,
                               const base::Value& payload) {
  if (channel != "file:changed" || pdf_watch_id_.empty() || !payload.is_dict()) {
    return;
  }
  const std::string* watch_id = payload.GetDict().FindString("watchId");
  if (!watch_id || *watch_id != pdf_watch_id_) {
    return;
  }
  TriggerPdfLiveReload();
}

void MdrTabHelper::TriggerPdfLiveReload() {
  if (!web_contents()) {
    return;
  }
  constexpr int32_t kPdfReloadIsolatedWorldId =
      content::ISOLATED_WORLD_ID_CONTENT_END + 3;
  bool notified_pdf_extension = false;
  auto notify_frame = [&](content::RenderFrameHost* rfh) {
    if (!rfh || !rfh->IsRenderFrameLive() ||
        rfh->GetLifecycleState() !=
            content::RenderFrameHost::LifecycleState::kActive) {
      return;
    }
    const GURL& frame_url = rfh->GetLastCommittedURL();
    if (frame_url.SchemeIs("chrome-extension") &&
        frame_url.host() == "mhjfbmdgcfjbbpaeojofohoefgiehjai") {
      rfh->ExecuteJavaScriptInIsolatedWorld(
          u"window.postMessage({ type: 'mdrReloadPdf' }, '*');",
          base::NullCallback(), kPdfReloadIsolatedWorldId);
      notified_pdf_extension = true;
    }
  };
  web_contents()->ForEachRenderFrameHost(notify_frame);
  if (!notified_pdf_extension) {
    for (content::WebContents* inner : web_contents()->GetInnerWebContents()) {
      if (inner) {
        inner->ForEachRenderFrameHost(notify_frame);
      }
    }
  }
  if (!notified_pdf_extension) {
    web_contents()->GetController().Reload(content::ReloadType::BYPASSING_CACHE,
                                           /*check_for_repost=*/false);
  }
}

void MdrTabHelper::SetTimeDilation(double factor) {
  time_dilation_ = factor;
  if (!web_contents()) {
    return;
  }
  auto remote = GetRenderFrameRemote(web_contents()->GetPrimaryMainFrame());
  if (remote.is_bound()) {
    remote->SetTimeDilation(factor);
  }
}

void MdrTabHelper::SetGodModeVisibilitySpoof(bool enabled) {
  god_mode_ = enabled;
  if (!web_contents()) {
    return;
  }
  auto remote = GetRenderFrameRemote(web_contents()->GetPrimaryMainFrame());
  if (remote.is_bound()) {
    remote->SetGodModeVisibilitySpoof(enabled);
    remote->ExecuteAction("toggleGodMode", enabled ? "{\"enabled\":true}"
                                                   : "{\"enabled\":false}");
  }
}

void MdrTabHelper::ExecutePageAction(const std::string& action,
                                     const std::string& payload_json) {
  if (!web_contents()) {
    return;
  }
  content::RenderFrameHost* rfh = web_contents()->GetPrimaryMainFrame();
  if (!rfh) {
    return;
  }
  auto remote = GetRenderFrameRemote(rfh);
  if (remote.is_bound()) {
    mojo::PendingRemote<mojom::MdrRenderFrameHost> host_remote;
    host_receivers_.Add(this, host_remote.InitWithNewPipeAndPassReceiver(),
                        rfh->GetGlobalId());
    remote->BindHost(std::move(host_remote));
    remote->ExecuteAction(action, payload_json);
  }
}

void MdrTabHelper::TearOffElement(const std::string& selector) {
  if (!web_contents()) {
    return;
  }
  auto remote = GetRenderFrameRemote(web_contents()->GetPrimaryMainFrame());
  if (remote.is_bound()) {
    remote->TearOffElement(selector);
  }
}

void MdrTabHelper::TriggerPhysicsDestruction() {
  if (!web_contents()) {
    return;
  }
  auto remote = GetRenderFrameRemote(web_contents()->GetPrimaryMainFrame());
  if (remote.is_bound()) {
    remote->TriggerPhysicsDestruction();
  }
}

void MdrTabHelper::ExtractPageText(
    base::OnceCallback<void(const std::string& title,
                            const std::string& text,
                            const std::string& url)> callback) {
  if (!web_contents()) {
    std::move(callback).Run("", "", "");
    return;
  }
  auto remote = GetRenderFrameRemote(web_contents()->GetPrimaryMainFrame());
  if (!remote.is_bound()) {
    std::move(callback).Run("", "", "");
    return;
  }
  auto* raw_remote = new mojo::AssociatedRemote<mojom::MdrRenderFrame>(
      std::move(remote));
  (*raw_remote)
      ->ExtractPageText(base::BindOnce(
          [](mojo::AssociatedRemote<mojom::MdrRenderFrame>* owned_remote,
             base::OnceCallback<void(const std::string&, const std::string&,
                                     const std::string&)> cb,
             const std::string& title, const std::string& text,
             const std::string& url) {
            delete owned_remote;
            std::move(cb).Run(title, text, url);
          },
          raw_remote, std::move(callback)));
}

// ── mojom::MdrRenderFrameHost ───────────────────────────────────────────────

void MdrTabHelper::GmXmlHttpRequest(mojom::MdrGmHttpRequestPtr request,
                                    GmXmlHttpRequestCallback callback) {
  MdrCoreService* core = GetCoreService();
  if (!core || !core->http_gateway() || !request) {
    auto resp = mojom::MdrGmHttpResponse::New();
    resp->error = "MDR HTTP gateway unavailable";
    std::move(callback).Run(std::move(resp));
    return;
  }

  MdrHttpRequest http_req;
  http_req.method = request->method.empty() ? "GET" : request->method;
  http_req.url = request->url;
  http_req.body = request->body;
  http_req.timeout_ms = request->timeout_ms;

  if (!request->headers_json.empty()) {
    if (auto parsed = base::JSONReader::ReadDict(
            request->headers_json, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
      for (const auto [k, v] : *parsed) {
        if (v.is_string()) {
          http_req.headers.emplace_back(k, v.GetString());
        }
      }
    }
  }

  core->http_gateway()->SendRequest(
      std::move(http_req),
      base::BindOnce(
          [](GmXmlHttpRequestCallback cb, MdrHttpResponse res) {
            auto mojo_resp = mojom::MdrGmHttpResponse::New();
            mojo_resp->status = res.status;
            mojo_resp->status_text = std::move(res.status_text);
            mojo_resp->response_headers_json =
                base::WriteJson(res.headers).value_or("{}");
            mojo_resp->response_text = std::move(res.body);
            mojo_resp->final_url = std::move(res.final_url);
            mojo_resp->error = std::move(res.error);
            std::move(cb).Run(std::move(mojo_resp));
          },
          std::move(callback)));
}

void MdrTabHelper::GmGetValue(const std::string& script_id,
                              const std::string& key,
                              GmGetValueCallback callback) {
  MdrCoreService* core = GetCoreService();
  if (!core) {
    std::move(callback).Run(std::nullopt);
    return;
  }
  core->db()
      .AsyncCall(&MdrDatabase::GetScriptValue)
      .WithArgs(script_id, key)
      .Then(std::move(callback));
}

void MdrTabHelper::GmSetValue(const std::string& script_id,
                              const std::string& key,
                              const std::string& value) {
  if (MdrCoreService* core = GetCoreService()) {
    core->UpdateCachedScriptValue(script_id, key, value);
    core->db()
        .AsyncCall(base::IgnoreResult(&MdrDatabase::SetScriptValue))
        .WithArgs(script_id, key, value);
  }
}

void MdrTabHelper::SaveDomPatch(const std::string& host_pattern,
                                const std::string& kind,
                                const std::string& selector,
                                const std::string& payload) {
  MdrCoreService* core = GetCoreService();
  if (!core) {
    return;
  }
  base::DictValue patch;
  patch.Set("hostPattern", host_pattern);
  patch.Set("kind", kind);
  patch.Set("selector", selector);
  patch.Set("payload", payload);
  patch.Set("enabled", true);
  core->db()
      .AsyncCall(&MdrDatabase::UpsertPatch)
      .WithArgs(std::move(patch))
      .Then(base::BindOnce(
          [](base::WeakPtr<MdrTabHelper> self, base::DictValue /*saved*/) {
            if (self && self->GetCoreService()) {
              self->GetCoreService()->RefreshRuntimeRules();
            }
          },
          weak_ptr_factory_.GetWeakPtr()));
}

void MdrTabHelper::SaveAnnotation(const std::string& doc_url,
                                  const std::string& doc_title,
                                  const std::string& anchor,
                                  const std::string& quote,
                                  const std::string& note,
                                  const std::string& color) {
  MdrCoreService* core = GetCoreService();
  if (!core) {
    return;
  }
  const std::string hash =
      base::HexEncodeLower(base::SHA1Hash(base::as_byte_span(doc_url)));
  base::DictValue item;
  item.Set("docHash", hash);
  item.Set("docUrl", doc_url);
  item.Set("docTitle", doc_title);
  item.Set("format", "web");
  item.Set("anchor", anchor);
  item.Set("quote", quote);
  item.Set("note", note);
  item.Set("color", color.empty() ? "yellow" : color);
  core->db()
      .AsyncCall(base::IgnoreResult(&MdrDatabase::UpsertAnnotation))
      .WithArgs(std::move(item));
}

void MdrTabHelper::SaveClipping(const std::string& url,
                                const std::string& text_fragment_url,
                                const std::string& title,
                                const std::string& excerpt,
                                const std::string& note) {
  MdrCoreService* core = GetCoreService();
  if (!core) {
    return;
  }
  base::DictValue clip;
  clip.Set("url", url);
  clip.Set("textFragmentUrl",
           text_fragment_url.empty() ? url : text_fragment_url);
  clip.Set("title", title);
  clip.Set("excerpt", excerpt);
  clip.Set("note", note);
  clip.Set("tags", base::ListValue());
  core->db()
      .AsyncCall(base::IgnoreResult(&MdrDatabase::AddClipping))
      .WithArgs(std::move(clip));
}

void MdrTabHelper::ReportDwellText(const std::string& url,
                                   const std::string& title,
                                   const std::string& snippet) {
  MdrCoreService* core = GetCoreService();
  if (!core || url.empty()) {
    return;
  }
  base::DictValue entry;
  entry.Set("url", url);
  entry.Set("title", title);
  entry.Set("snippet", snippet);
  entry.Set("visitedAt",
            static_cast<double>(base::Time::Now().InMillisecondsSinceUnixEpoch()));
  core->db()
      .AsyncCall(base::IgnoreResult(&MdrDatabase::IndexHistoryPage))
      .WithArgs(std::move(entry));

  base::DictValue evt;
  evt.Set("url", url);
  evt.Set("title", title);
  core->BroadcastEvent("page:dwell", base::Value(std::move(evt)));
}

void MdrTabHelper::SuperDragAction(const std::string& kind,
                                   const std::string& text,
                                   const std::string& url,
                                   const std::string& direction) {
  if (!web_contents()) {
    return;
  }
  GURL target;
  if ((kind == "link" || kind == "image") && !url.empty()) {
    target = GURL(url);
  } else if (!text.empty()) {
    target = GURL("https://www.google.com/search?q=" +
                  base::EscapeQueryParamValue(text, /*use_plus=*/true));
  }
  if (!target.is_valid()) {
    return;
  }
  const WindowOpenDisposition disp =
      (direction == "U" || direction == "up")
          ? WindowOpenDisposition::kNewForegroundTab
          : WindowOpenDisposition::kNewBackgroundTab;
  web_contents()->OpenURL(
      content::OpenURLParams(target, content::Referrer(), disp,
                             ui::PAGE_TRANSITION_LINK, false),
      /*navigation_handle_callback=*/{});
}

void MdrTabHelper::MouseGestureAction(const std::string& gesture) {
  if (!web_contents()) {
    return;
  }
  if (gesture == "L") {
    if (web_contents()->GetController().CanGoBack()) {
      web_contents()->GetController().GoBack();
    }
  } else if (gesture == "R") {
    if (web_contents()->GetController().CanGoForward()) {
      web_contents()->GetController().GoForward();
    }
  } else if (gesture == "DU" || gesture == "UD") {
    web_contents()->GetController().Reload(content::ReloadType::NORMAL, true);
  } else if (gesture == "DR") {
    web_contents()->Close();
  }
}

void MdrTabHelper::OpenGlance(const GURL& url) {
  if (!web_contents() || !url.is_valid()) {
    return;
  }
  if (MdrCoreService* core = GetCoreService();
      core && core->shell_delegate()) {
    Profile* profile =
        Profile::FromBrowserContext(web_contents()->GetBrowserContext());
    core->shell_delegate()->OpenGlance(profile, web_contents(), url);
    return;
  }
  web_contents()->OpenURL(
      content::OpenURLParams(url, content::Referrer(),
                             WindowOpenDisposition::kNewForegroundTab,
                             ui::PAGE_TRANSITION_LINK, false),
      /*navigation_handle_callback=*/{});
}

void MdrTabHelper::SendToLab(const std::string& language,
                             const std::string& code) {
  if (!web_contents()) {
    return;
  }
  const std::string lab_url =
      std::string(kMdrLabUrl) + "?module=runner&lang=" +
      base::EscapeQueryParamValue(language, /*use_plus=*/false) + "&input=" +
      base::EscapeQueryParamValue(code.substr(0, 4096), /*use_plus=*/false);
  const GURL lab_gurl(lab_url);
  if (MdrCoreService* core = GetCoreService(); core && core->shell_delegate()) {
    Profile* profile =
        Profile::FromBrowserContext(web_contents()->GetBrowserContext());
    if (core->shell_delegate()->OpenUrlSmart(profile, lab_gurl,
                                             /*foreground=*/true)) {
      return;
    }
  }
  web_contents()->OpenURL(
      content::OpenURLParams(lab_gurl, content::Referrer(),
                             WindowOpenDisposition::kNewForegroundTab,
                             ui::PAGE_TRANSITION_LINK, false),
      /*navigation_handle_callback=*/{});
}

void MdrTabHelper::ReportPerfMetrics(double fps,
                                     double heap_mb,
                                     int32_t long_tasks) {
  MdrCoreService* core = GetCoreService();
  if (!core) {
    return;
  }
  base::DictValue metrics;
  metrics.Set("fps", fps);
  metrics.Set("heapMb", heap_mb);
  metrics.Set("longTasks", long_tasks);
  if (web_contents()) {
    metrics.Set("url", web_contents()->GetLastCommittedURL().spec());
    if (core->shell_delegate()) {
      core->shell_delegate()->UpdateHudMetrics(
          web_contents(), static_cast<float>(heap_mb),
          static_cast<uint32_t>(long_tasks > 0 ? long_tasks : 0));
    }
  }
  core->BroadcastEvent("perf:metrics", base::Value(std::move(metrics)));
}

void MdrTabHelper::ReportAgentResult(const std::string& kind,
                                     const std::string& data_json) {
  MdrCoreService* core = GetCoreService();
  if (!core || kind.empty()) {
    return;
  }

  base::Value data_val(base::DictValue{});
  if (!data_json.empty()) {
    if (auto parsed = base::JSONReader::Read(
            data_json, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
      data_val = std::move(*parsed);
    }
  }

  if (kind == "selectionTranslate") {
    base::DictValue stamped;
    if (data_val.is_dict()) {
      stamped = core->SetPendingSelectionTranslate(data_val.GetDict().Clone());
    }
    if (web_contents() && core->shell_delegate()) {
      Profile* profile =
          Profile::FromBrowserContext(web_contents()->GetBrowserContext());
      core->shell_delegate()->OpenSideSheet(profile, "translate");
    }
    if (!stamped.empty()) {
      core->BroadcastEvent("selection:text", base::Value(std::move(stamped)));
    }
  } else if (kind == "captureRegionScreenshot") {
    if (web_contents() && data_val.is_dict() && core->shell_delegate()) {
      core->shell_delegate()->CaptureRegionScreenshot(web_contents(),
                                                      data_val.GetDict());
    }
  } else if (kind == "startRegionRecord") {
    if (web_contents() && data_val.is_dict()) {
      base::DictValue payload = data_val.GetDict().Clone();
      const int tab_id =
          sessions::SessionTabHelper::IdForTab(web_contents()).id();
      if (tab_id > 0) {
        payload.Set("tabId", tab_id);
      }
      if (!payload.FindString("sourceUrl")) {
        payload.Set("sourceUrl", web_contents()->GetLastCommittedURL().spec());
      }
      base::DictValue stamped = core->SetPendingRecordRegion(std::move(payload));
      core->BroadcastEvent("record:region", base::Value(std::move(stamped)));
      if (core->shell_delegate()) {
        Profile* profile =
            Profile::FromBrowserContext(web_contents()->GetBrowserContext());
        core->shell_delegate()->OpenRecordStudio(profile,
                                                 /*reuse_existing=*/true);
      }
    }
  }

  base::DictValue msg;
  msg.Set("kind", kind);
  msg.Set("data", std::move(data_val));
  core->BroadcastEvent("agent:result", base::Value(std::move(msg)));
}

void MdrTabHelper::SetSitePref(const std::string& pref_json) {
  MdrCoreService* core = GetCoreService();
  if (!core || pref_json.empty()) {
    return;
  }
  auto parsed = base::JSONReader::ReadDict(
      pref_json, base::JSON_PARSE_CHROMIUM_EXTENSIONS);
  if (!parsed) {
    return;
  }
  const std::string* host = parsed->FindString("host");
  if (!host || host->empty()) {
    return;
  }
  core->db()
      .AsyncCall(&MdrDatabase::SetSitePref)
      .WithArgs(std::move(*parsed))
      .Then(base::BindOnce(
          [](base::WeakPtr<MdrTabHelper> self, base::DictValue /*saved*/) {
            if (self && self->GetCoreService()) {
              self->GetCoreService()->RefreshRuntimeRules();
            }
          },
          weak_ptr_factory_.GetWeakPtr()));
}

void MdrTabHelper::LoadAgentModule(const std::string& module_name,
                                   LoadAgentModuleCallback callback) {
  MdrCoreService* core = GetCoreService();
  if (!core) {
    std::move(callback).Run(std::string());
    return;
  }
  core->LoadAgentModuleAsync(module_name, std::move(callback));
}

}  // namespace mdr
