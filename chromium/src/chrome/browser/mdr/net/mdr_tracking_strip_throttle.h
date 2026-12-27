// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_NET_MDR_TRACKING_STRIP_THROTTLE_H_
#define CHROME_BROWSER_MDR_NET_MDR_TRACKING_STRIP_THROTTLE_H_

#include "third_party/blink/public/common/loader/url_loader_throttle.h"

class GURL;

namespace mdr {

// Strips known URL tracking parameters (utm_*, spm, vd_source, fbclid, gclid,
// etc.) transparently across navigations, redirects, and subresources.
class MdrTrackingStripThrottle : public blink::URLLoaderThrottle {
 public:
  MdrTrackingStripThrottle();
  MdrTrackingStripThrottle(const MdrTrackingStripThrottle&) = delete;
  MdrTrackingStripThrottle& operator=(const MdrTrackingStripThrottle&) = delete;
  ~MdrTrackingStripThrottle() override;

  // Returns a cleaned copy of |url| with tracking query parameters stripped.
  // Returns |url| unchanged if not HTTP(S) or if no tracking params matched.
  static GURL StripTrackingParams(const GURL& url);

  // blink::URLLoaderThrottle:
  void WillStartRequest(network::ResourceRequest* request,
                        bool* defer) override;
  void WillRedirectRequest(
      net::RedirectInfo* redirect_info,
      const network::mojom::URLResponseHead& response_head,
      bool* defer,
      network::HttpRequestHeadersUpdateParams* headers_update_params) override;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_NET_MDR_TRACKING_STRIP_THROTTLE_H_
