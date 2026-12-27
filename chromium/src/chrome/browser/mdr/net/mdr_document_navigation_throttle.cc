// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/net/mdr_document_navigation_throttle.h"

#include <memory>
#include <string>

#include "base/files/file_path.h"
#include "base/functional/bind.h"
#include "base/memory/weak_ptr.h"
#include "base/strings/escape.h"
#include "base/strings/string_util.h"
#include "base/task/sequenced_task_runner.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/mdr_matrix_session.h"
#include "chrome/browser/mdr/mdr_shell_delegate.h"
#include "chrome/browser/mdr/mdr_tab_helper.h"
#include "chrome/browser/mdr/webui/mdr_file_registry.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/common/mdr/mdr_file_extensions.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/navigation_handle.h"
#include "content/public/browser/navigation_throttle_registry.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/security_principal.h"
#include "content/public/browser/site_instance.h"
#include "content/public/browser/storage_partition_config.h"
#include "content/public/browser/web_contents.h"
#include "net/base/filename_util.h"
#include "net/http/http_content_disposition.h"
#include "net/http/http_response_headers.h"
#include "ui/base/page_transition_types.h"
#include "url/gurl.h"

namespace mdr {

namespace {

bool IsMatrixURL(const GURL& url) {
  return url.SchemeIs(kMdrScheme) && url.host() == kMdrMatrixHost;
}

void RouteToMatrix(base::WeakPtr<content::WebContents> wc) {
  if (!wc || wc->IsBeingDestroyed()) {
    return;
  }
  auto* profile = Profile::FromBrowserContext(wc->GetBrowserContext());
  if (!profile || profile->ShutdownStarted()) {
    return;
  }
  // Do not replace an existing tab (including a partially filled form).
  // Startup/new-tab navigations have no previous document to fall back to.
  if (wc->GetController().IsInitialNavigation() && !wc->IsLoading()) {
    content::NavigationController::LoadURLParams home{GURL(kMdrHomeUrl)};
    home.transition_type = ui::PAGE_TRANSITION_AUTO_TOPLEVEL;
    home.should_replace_current_entry = true;
    wc->GetController().LoadURLWithParams(home);
  }
  if (!profile->IsRegularProfile() || profile->IsOffTheRecord()) {
    return;
  }
  auto* core = MdrCoreServiceFactory::GetForProfile(profile);
  if (core && core->shell_delegate()) {
    core->shell_delegate()->ShowMatrix(profile, {});
  }
}

void NavigateWebContentsToReader(base::WeakPtr<content::WebContents> wc,
                                 const GURL& reader_url) {
  if (!wc || !reader_url.is_valid()) {
    return;
  }
  content::NavigationController::LoadURLParams params(reader_url);
  params.transition_type = ui::PAGE_TRANSITION_AUTO_TOPLEVEL;
  params.should_replace_current_entry = true;
  wc->GetController().LoadURLWithParams(params);
}

void RouteWebContentsToContainer(base::WeakPtr<content::WebContents> wc,
                                 const GURL& target_url,
                                 std::string container_id) {
  if (!wc || !target_url.is_valid() || container_id.empty()) {
    return;
  }
  Profile* profile = Profile::FromBrowserContext(wc->GetBrowserContext());
  MdrCoreService* core =
      MdrCoreServiceFactory::GetForBrowserContext(wc->GetBrowserContext());
  if (!profile || !core || !core->shell_delegate()) {
    return;
  }
  core->shell_delegate()->OpenUrlInContainer(profile, target_url, container_id,
                                             wc.get());
}

bool HasQueryBypassFlag(const GURL& url, std::string_view flag) {
  if (!url.has_query()) {
    return false;
  }
  return url.query().find(flag) != std::string_view::npos;
}

}  // namespace

// static
void MdrDocumentNavigationThrottle::MaybeCreateAndAdd(
    content::NavigationThrottleRegistry& registry) {
  content::NavigationHandle& handle = registry.GetNavigationHandle();
  content::WebContents* wc = handle.GetWebContents();
  const bool matrix_window = IsMatrixWindow(wc);
  if (wc && !matrix_window) {
    MdrTabHelper::CreateForWebContents(wc);
  }
  if (!handle.IsInPrimaryMainFrame() && !matrix_window &&
      !IsMatrixURL(handle.GetURL())) {
    return;
  }
  registry.AddThrottle(
      std::make_unique<MdrDocumentNavigationThrottle>(registry));
}

MdrDocumentNavigationThrottle::MdrDocumentNavigationThrottle(
    content::NavigationThrottleRegistry& registry)
    : content::NavigationThrottle(registry) {}

MdrDocumentNavigationThrottle::~MdrDocumentNavigationThrottle() = default;

content::NavigationThrottle::ThrottleCheckResult
MdrDocumentNavigationThrottle::WillStartRequest() {
  content::NavigationHandle* handle = navigation_handle();
  const GURL& url = handle->GetURL();
  content::WebContents* contents = handle->GetWebContents();
  if (IsMatrixWindow(contents)) {
    return handle->IsInPrimaryMainFrame() && url == GURL(kMdrMatrixUrl)
               ? PROCEED
               : CANCEL_AND_IGNORE;
  }
  if (IsMatrixURL(url)) {
    if (contents && handle->IsInPrimaryMainFrame() &&
        (!handle->IsRendererInitiated() || handle->HasUserGesture())) {
      base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
          FROM_HERE, base::BindOnce(&RouteToMatrix, contents->GetWeakPtr()));
    }
    return CANCEL_AND_IGNORE;
  }
  if (!url.is_valid()) {
    return PROCEED;
  }

  // Multi-Account Container domain auto-routing for HTTP(S) navigations.
  if (url.SchemeIsHTTPOrHTTPS() && !HasQueryBypassFlag(url, "mdr_no_container=1")) {
    if (content::WebContents* wc = handle->GetWebContents()) {
      Profile* profile = Profile::FromBrowserContext(wc->GetBrowserContext());
      MdrCoreService* core =
          MdrCoreServiceFactory::GetForBrowserContext(wc->GetBrowserContext());
      if (profile && core && core->shell_delegate()) {
        if (auto matched_container =
                core->shell_delegate()->MatchContainerForHost(profile,
                                                              url.host())) {
          content::RenderFrameHost* rfh = wc->GetPrimaryMainFrame();
          content::SiteInstance* si = rfh ? rfh->GetSiteInstance() : nullptr;
          bool already_in_container = false;
          if (si) {
            const content::StoragePartitionConfig& cfg =
                si->GetSecurityPrincipal().GetStoragePartitionConfig();
            already_in_container =
                cfg.partition_domain() == "mdr_container" &&
                cfg.partition_name() == *matched_container;
          }
          if (!already_in_container) {
            base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
                FROM_HERE,
                base::BindOnce(&RouteWebContentsToContainer, wc->GetWeakPtr(),
                               url, std::move(*matched_container)));
            return CANCEL_AND_IGNORE;
          }
        }
      }
    }
    return PROCEED;
  }

  if (!url.SchemeIsFile() || HasQueryBypassFlag(url, "mdr_raw=1")) {
    return PROCEED;
  }

  base::FilePath file_path;
  if (!net::FileURLToFilePath(url, &file_path) || file_path.empty()) {
    return PROCEED;
  }

  const std::string ext = ExtractNormalizedExtension(file_path);
  if (ext.empty() || !IsMdrLocalInterceptExtension(ext)) {
    return PROCEED;
  }

  content::WebContents* wc = handle->GetWebContents();
  if (!wc) {
    return PROCEED;
  }
  MdrCoreService* core =
      MdrCoreServiceFactory::GetForBrowserContext(wc->GetBrowserContext());
  if (!core || !core->file_registry()) {
    return PROCEED;
  }

  const std::string token = core->file_registry()->RegisterFile(file_path);
  if (token.empty()) {
    return PROCEED;
  }

  const std::string basename = file_path.BaseName().AsUTF8Unsafe();
  const std::string reader_spec =
      std::string(kMdrReaderUrl) + "?token=" + token + "&ext=" +
      base::EscapeQueryParamValue(ext, /*use_plus=*/false) + "&name=" +
      base::EscapeQueryParamValue(basename, /*use_plus=*/false) + "&path=" +
      base::EscapeQueryParamValue(file_path.AsUTF8Unsafe(), /*use_plus=*/false);

  base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
      FROM_HERE, base::BindOnce(&NavigateWebContentsToReader, wc->GetWeakPtr(),
                                GURL(reader_spec)));
  return CANCEL_AND_IGNORE;
}

content::NavigationThrottle::ThrottleCheckResult
MdrDocumentNavigationThrottle::WillProcessResponse() {
  content::NavigationHandle* handle = navigation_handle();
  const GURL& url = handle->GetURL();
  if (!url.is_valid() || !url.SchemeIsHTTPOrHTTPS() ||
      HasQueryBypassFlag(url, "mdr_download=1")) {
    return PROCEED;
  }

  const net::HttpResponseHeaders* headers = handle->GetResponseHeaders();
  if (!headers) {
    return PROCEED;
  }

  // Never intercept normal HTML web pages.
  std::string mime_type;
  headers->GetMimeType(&mime_type);
  mime_type = base::ToLowerASCII(mime_type);
  if (mime_type == "text/html" || mime_type == "application/xhtml+xml" ||
      mime_type == "application/pdf") {
    return PROCEED;
  }

  bool is_attachment = false;
  std::string filename;
  if (std::optional<std::string> cd_header =
          headers->GetNormalizedHeader("content-disposition")) {
    net::HttpContentDisposition cd(*cd_header, std::string());
    is_attachment = cd.is_attachment();
    filename = cd.filename();
  }

  std::string ext =
      !filename.empty() ? ExtractNormalizedExtensionFromPath(filename)
                        : ExtractNormalizedExtensionFromPath(url.GetPath());

  const bool should_preview =
      IsMdrOnlinePreviewMimeType(mime_type) ||
      (!ext.empty() && IsMdrOnlinePreviewExtension(ext) &&
       (is_attachment || mime_type.empty() ||
        mime_type == "application/octet-stream" ||
        mime_type.starts_with("text/plain")));

  if (!should_preview) {
    return PROCEED;
  }

  content::WebContents* wc = handle->GetWebContents();
  if (!wc) {
    return PROCEED;
  }

  if (filename.empty()) {
    filename = url.ExtractFileName();
    if (filename.empty()) {
      filename = "document." + (ext.empty() ? "bin" : ext);
    }
  }
  if (ext.empty()) {
    ext = ExtractNormalizedExtensionFromPath(filename);
  }

  const std::string reader_spec =
      std::string(kMdrReaderUrl) + "?remote=" +
      base::EscapeQueryParamValue(url.spec(), /*use_plus=*/false) + "&ext=" +
      base::EscapeQueryParamValue(ext, /*use_plus=*/false) + "&name=" +
      base::EscapeQueryParamValue(filename, /*use_plus=*/false);

  base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
      FROM_HERE, base::BindOnce(&NavigateWebContentsToReader, wc->GetWeakPtr(),
                                GURL(reader_spec)));
  return CANCEL_AND_IGNORE;
}

const char* MdrDocumentNavigationThrottle::GetNameForLogging() {
  return "MdrDocumentNavigationThrottle";
}

}  // namespace mdr
