// Copyright 2026 MDR Browser Authors
// SPDX-License-Identifier: MIT
// See the LICENSE file at the root of the MDR Browser repository.

#include "chrome/common/mdr/mdr_url_constants.h"

#include "base/containers/fixed_flat_set.h"
#include "base/strings/string_util.h"
#include "chrome/common/webui_url_constants.h"
#include "url/gurl.h"

// A new tab opens the home page.
static_assert(std::string_view(chrome::kChromeUINewTabURL) ==
              mdr::kMdrHomeUrl);

namespace mdr {

namespace {

constexpr auto kKnownMdrHosts = base::MakeFixedFlatSet<std::string_view>({
    kMdrHomeHost,
    kMdrReaderHost,
    kMdrLabHost,
    kMdrRoadmapHost,
    kMdrXrayHost,
    kMdrProxyHost,
    kMdrScriptsHost,
    kMdrAiHost,
    kMdrFeedsHost,
    kMdrBenchHost,
    kMdrToolsHost,
    kMdrHwHost,
    kMdrFocusHost,
    kMdrPadHost,
    kMdrArcadeHost,
    kMdrSidePanelHost,
    kMdrSettingsHost,
    kMdrOverlayHost,
    kMdrSyncHost,
    kMdrMatrixHost,
});

}  // namespace

bool IsMdrScheme(std::string_view scheme) {
  return scheme == kMdrScheme || scheme == kLabScheme;
}

bool IsMdrUrl(const GURL& url) {
  return url.is_valid() && IsMdrScheme(url.scheme());
}

bool IsKnownMdrHost(std::string_view host) {
  return kKnownMdrHosts.contains(host);
}

std::string ResolveMdrAssetPath(const GURL& url) {
  if (!url.is_valid() || !IsMdrScheme(url.scheme())) {
    return "home.html";
  }

  std::string path = url.GetPath();
  while (!path.empty() && path.front() == '/') {
    path.erase(path.begin());
  }

  // The chat origin must never serve another privileged application.
  if (url.host() == kMdrMatrixHost) {
    if (url == GURL(kMdrMatrixUrl)) {
      return "matrix.html";
    }
    if (!(path.starts_with("static/") || path.starts_with("assets/fonts/")) ||
        path.find("..") != std::string::npos ||
        !(path.ends_with(".js") || path.ends_with(".css") ||
          path.ends_with(".wasm") || path.ends_with(".woff2") ||
          path.ends_with(".ttf") || path.ends_with(".svg"))) {
      return {};
    }
    return path;
  }
  if (base::EqualsCaseInsensitiveASCII(path, "matrix.html")) {
    return {};
  }

  // Strip any accidental leading "./" or traversal segments defensively.
  if (path.find("..") != std::string::npos ||
      path.find('\\') != std::string::npos) {
    return "home.html";
  }

  // Direct subresource paths emitted by Vite (assets/*, fonts/*, wasm/*,
  // inject/*, vendor/*, *.html, *.js, *.css, *.wasm, *.ttf, *.json, *.svg).
  if (!path.empty() && path != "index.html") {
    const size_t dot = path.rfind('.');
    const size_t slash = path.rfind('/');
    const bool has_extension =
        dot != std::string::npos && (slash == std::string::npos || dot > slash);
    if (has_extension) {
      return path;
    }
  }

  if (url.scheme() == kLabScheme) {
    return "lab.html";
  }

  const std::string host = base::ToLowerASCII(url.host());
  if (IsKnownMdrHost(host)) {
    return host + ".html";
  }
  return "home.html";
}

}  // namespace mdr
