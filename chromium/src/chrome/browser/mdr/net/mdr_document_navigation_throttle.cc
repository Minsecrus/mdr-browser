// Copyright 2026 MDR Browser Authors
// SPDX-License-Identifier: MIT
// See the LICENSE file at the root of the MDR Browser repository.

#include "chrome/browser/mdr/net/mdr_document_navigation_throttle.h"

#include <memory>
#include <string>

#include "base/files/file_path.h"
#include "base/functional/bind.h"
#include "base/memory/weak_ptr.h"
#include "base/strings/escape.h"
#include "base/strings/string_util.h"
#include "base/task/sequenced_task_runner.h"
#include "chrome/browser/mdr/mdr_background_pages.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/mdr_matrix_session.h"
#include "chrome/browser/mdr/mdr_shell_delegate.h"
#include "chrome/browser/mdr/mdr_tab_helper.h"
#include "chrome/browser/mdr/webui/mdr_file_registry.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/common/mdr/mdr_file_extensions.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "components/tabs/public/tab_interface.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/navigation_handle.h"
#include "content/public/browser/navigation_throttle_registry.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/security_principal.h"
#include "content/public/browser/site_instance.h"
#include "content/public/browser/storage_partition_config.h"
#include "content/public/browser/web_contents.h"
#include "extensions/common/constants.h"
#include "net/base/filename_util.h"
#include "net/base/url_util.h"
#include "net/http/http_content_disposition.h"
#include "net/http/http_response_headers.h"
#include "ui/base/page_transition_types.h"
#include "url/gurl.h"
#include "url/origin.h"

namespace mdr {

namespace {

// Shows the one running copy of |url| instead of loading another in |wc|.
void RouteToPage(base::WeakPtr<content::WebContents> wc, const GURL& url) {
  if (!wc || wc->IsBeingDestroyed()) {
    return;
  }
  auto* profile = Profile::FromBrowserContext(wc->GetBrowserContext());
  if (!profile || profile->ShutdownStarted()) {
    return;
  }
  auto* core = MdrCoreServiceFactory::GetForProfile(profile);
  const bool shown = core && core->shell_delegate() &&
                     core->shell_delegate()->OpenUrlSmart(
                         profile, url, /*foreground=*/true);
  // Do not replace an existing tab (including a partially filled form).
  // Startup/new-tab navigations have no previous document to fall back to.
  // A duplicated or restored second copy just closes.
  if (!wc->GetController().IsInitialNavigation()) {
    return;
  }
  auto* tab = tabs::TabInterface::MaybeGetFromContents(wc.get());
  if (shown && tab) {
    tab->Close();
  } else if (!wc->IsLoading()) {
    content::NavigationController::LoadURLParams home{GURL(kMdrHomeUrl)};
    home.transition_type = ui::PAGE_TRANSITION_AUTO_TOPLEVEL;
    home.should_replace_current_entry = true;
    wc->GetController().LoadURLWithParams(home);
  }
}

// The document of an attachment that Matrix holds in memory, and the viewer.
bool IsPdfFrame(const GURL& url) {
  return url.SchemeIsBlob()
             ? IsMatrixOrigin(url::Origin::Create(url))
             : url.SchemeIs(extensions::kExtensionScheme) &&
                   url.host() == extension_misc::kPdfExtensionId;
}

// Where a reader URL for a saved web page (.mht) should go instead: the local
// file, which Chromium shows itself, or the link, which it downloads.
GURL GetWebArchiveUrl(const GURL& reader_url) {
  std::string value;
  if (net::GetValueForKeyInQuery(reader_url, "path", &value)) {
    const base::FilePath path = base::FilePath::FromUTF8Unsafe(value);
    return path.IsAbsolute() &&
                   IsWebArchiveExtension(ExtractNormalizedExtension(path))
               ? net::FilePathToFileURL(path)
               : GURL();
  }
  if (net::GetValueForKeyInQuery(reader_url, "remote", &value)) {
    const GURL remote(value);
    return remote.SchemeIsHTTPOrHTTPS() &&
                   IsWebArchiveExtension(
                       ExtractNormalizedExtensionFromPath(remote.GetPath()))
               ? remote
               : GURL();
  }
  return GURL();
}

void ReplaceNavigation(base::WeakPtr<content::WebContents> wc,
                       const GURL& url) {
  if (!wc || !url.is_valid()) {
    return;
  }
  content::NavigationController::LoadURLParams params(url);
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
  if (wc) {
    MdrTabHelper::CreateForWebContents(wc);
  }
  if (!handle.IsInPrimaryMainFrame() && !IsMatrixPage(wc) &&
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
  // The user can leave Matrix like any other page. Its own document may only
  // reload itself: links open in new tabs, and its only frames are received
  // PDFs in Chromium's viewer. Navigations by a WebUI document count as
  // browser-initiated, so check the initiator.
  const bool from_matrix = handle->GetInitiatorOrigin() &&
                           IsMatrixOrigin(*handle->GetInitiatorOrigin());
  if (IsMatrixPage(contents) &&
      (handle->IsInPrimaryMainFrame()
           ? from_matrix && url != GURL(kMdrMatrixUrl)
           : !IsPdfFrame(url))) {
    return CANCEL_AND_IGNORE;
  }
  if (handle->IsInPrimaryMainFrame() && FinishMatrixSignIn(contents, url)) {
    return CANCEL_AND_IGNORE;
  }
  if (IsMatrixURL(url)) {
    if (!contents || !handle->IsInPrimaryMainFrame() ||
        (handle->IsRendererInitiated() && !handle->HasUserGesture() &&
         !from_matrix)) {
      return CANCEL_AND_IGNORE;
    }
    Profile* profile =
        Profile::FromBrowserContext(contents->GetBrowserContext());
    content::WebContents* existing = GetMatrixTab(profile);
    if (url == GURL(kMdrMatrixUrl) && profile->IsRegularProfile() &&
        !profile->IsOffTheRecord() && (!existing || existing == contents)) {
      SetMatrixTab(contents);
      return PROCEED;
    }
    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
        FROM_HERE, base::BindOnce(&RouteToPage, contents->GetWeakPtr(),
                                  GURL(kMdrMatrixUrl)));
    return CANCEL_AND_IGNORE;
  }
  if (!url.is_valid()) {
    return PROCEED;
  }
  if (IsMdrUrl(url) && url.host() == kMdrReaderHost && contents) {
    if (const GURL archive = GetWebArchiveUrl(url); archive.is_valid()) {
      base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
          FROM_HERE, base::BindOnce(&ReplaceNavigation, contents->GetWeakPtr(),
                                    archive));
      return CANCEL_AND_IGNORE;
    }
  }
  // A page still running without a tab returns with its state.
  if (IsMdrUrl(url) && contents && handle->IsInPrimaryMainFrame()) {
    auto* core = MdrCoreServiceFactory::GetForBrowserContext(
        contents->GetBrowserContext());
    auto* running = core ? core->background_pages()->Find(url.host()) : nullptr;
    if (running && running != contents) {
      base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
          FROM_HERE, base::BindOnce(&RouteToPage, contents->GetWeakPtr(), url));
      return CANCEL_AND_IGNORE;
    }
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
      FROM_HERE, base::BindOnce(&ReplaceNavigation, wc->GetWeakPtr(),
                                GURL(reader_spec)));
  return CANCEL_AND_IGNORE;
}

content::NavigationThrottle::ThrottleCheckResult
MdrDocumentNavigationThrottle::WillRedirectRequest() {
  content::NavigationHandle* handle = navigation_handle();
  return handle->IsInPrimaryMainFrame() &&
                 FinishMatrixSignIn(handle->GetWebContents(), handle->GetURL())
             ? CANCEL_AND_IGNORE
             : PROCEED;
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

  // Mail and web archives share a MIME type.
  if (IsWebArchiveExtension(ext)) {
    return PROCEED;
  }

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
      FROM_HERE, base::BindOnce(&ReplaceNavigation, wc->GetWeakPtr(),
                                GURL(reader_spec)));
  return CANCEL_AND_IGNORE;
}

const char* MdrDocumentNavigationThrottle::GetNameForLogging() {
  return "MdrDocumentNavigationThrottle";
}

}  // namespace mdr
