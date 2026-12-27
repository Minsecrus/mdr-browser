// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_NET_MDR_SHIELDS_THROTTLE_H_
#define CHROME_BROWSER_MDR_NET_MDR_SHIELDS_THROTTLE_H_

#include <memory>
#include <optional>
#include <string>

#include "base/memory/scoped_refptr.h"
#include "chrome/browser/mdr/net/mdr_shields_engine.h"
#include "content/public/browser/content_browser_client.h"
#include "third_party/blink/public/common/loader/url_loader_throttle.h"
#include "url/origin.h"

namespace content {
class RenderFrameHost;
class WebContents;
}  // namespace content

namespace network {
class URLLoaderFactoryBuilder;
}  // namespace network

namespace mdr {

// Network-layer Shields ad & tracker blocker (ADR-0002 D4).
//
// Provides two complementary zero-UI-overhead enforcement hooks backed by the
// same RefCountedThreadSafe MdrShieldsEngine immutable snapshot:
// 1. blink::URLLoaderThrottle (via CreateURLLoaderThrottles /
//    CreateURLLoaderThrottlesForKeepAlive): blocks matching subframes/iframes,
//    redirects, workers, prefetches, and keepalive/sendBeacon telemetry with
//    net::ERR_BLOCKED_BY_CLIENT.
// 2. MaybeProxySubresources() (via WillCreateURLLoaderFactory): attaches a
//    lightweight off-UI-thread (ThreadPool) URLLoaderFactory interceptor for
//    document/worker subresources (scripts, images, XHR/fetch, CSS, media)
//    with zero UI-thread hops, zero header dict copying, and zero-copy
//    pass-through for allowed requests. Skips the proxy completely when
//    Shields is disabled or paused on the initiating site.
class MdrShieldsThrottle : public blink::URLLoaderThrottle {
 public:
  // Factory helpers returning nullptr immediately when Shields is disabled.
  static std::unique_ptr<MdrShieldsThrottle> MaybeCreate(
      MdrShieldsEngine* engine,
      content::WebContents* web_contents);
  static std::unique_ptr<MdrShieldsThrottle> MaybeCreate(
      MdrShieldsEngine* engine,
      int tab_id,
      std::string page_host);

  // Off-UI-thread subresource enforcement hook for
  // ChromeContentBrowserClient::WillCreateURLLoaderFactory.
  static void MaybeProxySubresources(
      MdrShieldsEngine* engine,
      content::RenderFrameHost* frame,
      content::ContentBrowserClient::URLLoaderFactoryType type,
      const url::Origin& request_initiator,
      network::URLLoaderFactoryBuilder& factory_builder);

  MdrShieldsThrottle(scoped_refptr<MdrShieldsEngine::SharedState> state,
                     int tab_id,
                     std::string page_host);
  MdrShieldsThrottle(const MdrShieldsThrottle&) = delete;
  MdrShieldsThrottle& operator=(const MdrShieldsThrottle&) = delete;
  ~MdrShieldsThrottle() override;

  // blink::URLLoaderThrottle:
  void DetachFromCurrentSequence() override;
  void WillStartRequest(network::ResourceRequest* request,
                        bool* defer) override;
  void WillRedirectRequest(
      net::RedirectInfo* redirect_info,
      const network::mojom::URLResponseHead& response_head,
      bool* defer,
      network::HttpRequestHeadersUpdateParams* headers_update_params) override;

 private:
  scoped_refptr<MdrShieldsEngine::SharedState> state_;
  const int tab_id_;
  std::string page_host_;
  std::optional<url::Origin> initiator_;
  MdrResourceType resource_type_ = MdrResourceType::kOther;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_NET_MDR_SHIELDS_THROTTLE_H_
