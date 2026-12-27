// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/net/mdr_tracking_strip_throttle.h"

#include <string>
#include <string_view>
#include <vector>

#include "base/containers/fixed_flat_set.h"
#include "base/strings/string_util.h"
#include "net/url_request/redirect_info.h"
#include "services/network/public/cpp/resource_request.h"
#include "url/gurl.h"
#include "url/origin.h"

namespace mdr {

namespace {

constexpr auto kExactTrackingParams = base::MakeFixedFlatSet<std::string_view>({
    "spm",         "spm_id_from", "from_spmid", "vd_source",  "fbclid",
    "gclid",       "gbraid",      "wbraid",     "dclid",      "yclid",
    "msclkid",     "ttclid",      "twclid",     "igshid",     "igsh",
    "mc_cid",      "mc_eid",      "si",         "ref_src",    "ref_url",
    "_hsenc",      "_hsmi",       "mkt_tok",    "vero_id",    "s_cid",
    "oly_anon_id", "oly_enc_id",  "rb_clickid", "wickedid",   "share_source",
    "share_medium","share_plat",  "share_session_id",         "share_tag",
    "buvid",       "is_story_h5", "mid",        "up_id",      "x-from",
});

bool IsTrackingParamKey(std::string_view key) {
  const std::string lower = base::ToLowerASCII(key);
  if (lower.starts_with("utm_") || lower.starts_with("hsa_")) {
    return true;
  }
  return kExactTrackingParams.contains(lower);
}

}  // namespace

MdrTrackingStripThrottle::MdrTrackingStripThrottle() = default;
MdrTrackingStripThrottle::~MdrTrackingStripThrottle() = default;

// static
GURL MdrTrackingStripThrottle::StripTrackingParams(const GURL& url) {
  if (!url.is_valid() || !url.SchemeIsHTTPOrHTTPS() || !url.has_query()) {
    return url;
  }

  const std::string_view query = url.query();
  if (query.empty()) {
    return url;
  }

  std::vector<std::string_view> kept;
  bool stripped_any = false;
  size_t pos = 0;
  while (pos <= query.size()) {
    size_t amp = query.find('&', pos);
    std::string_view pair = amp == std::string_view::npos
                                ? query.substr(pos)
                                : query.substr(pos, amp - pos);
    if (!pair.empty()) {
      size_t eq = pair.find('=');
      std::string_view key =
          eq == std::string_view::npos ? pair : pair.substr(0, eq);
      if (IsTrackingParamKey(key)) {
        stripped_any = true;
      } else {
        kept.push_back(pair);
      }
    }
    if (amp == std::string_view::npos) {
      break;
    }
    pos = amp + 1;
  }

  if (!stripped_any) {
    return url;
  }

  GURL::Replacements replacements;
  std::string rebuilt;
  if (kept.empty()) {
    replacements.ClearQuery();
  } else {
    rebuilt = base::JoinString(kept, "&");
    replacements.SetQueryStr(rebuilt);
  }
  return url.ReplaceComponents(replacements);
}

void MdrTrackingStripThrottle::WillStartRequest(
    network::ResourceRequest* request,
    bool* /*defer*/) {
  if (!request || request->method != "GET") {
    return;
  }
  GURL cleaned = StripTrackingParams(request->url);
  if (cleaned != request->url && cleaned.is_valid()) {
    request->url = std::move(cleaned);
  }
}

void MdrTrackingStripThrottle::WillRedirectRequest(
    net::RedirectInfo* redirect_info,
    const network::mojom::URLResponseHead& /*response_head*/,
    bool* /*defer*/,
    network::HttpRequestHeadersUpdateParams* /*headers_update_params*/) {
  if (!redirect_info || redirect_info->new_method != "GET") {
    return;
  }
  GURL cleaned = StripTrackingParams(redirect_info->new_url);
  if (cleaned != redirect_info->new_url && cleaned.is_valid() &&
      url::IsSameOriginWith(cleaned, redirect_info->new_url)) {
    redirect_info->new_url = std::move(cleaned);
  }
}

}  // namespace mdr
