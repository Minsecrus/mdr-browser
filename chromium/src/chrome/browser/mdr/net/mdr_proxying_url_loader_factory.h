// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_NET_MDR_PROXYING_URL_LOADER_FACTORY_H_
#define CHROME_BROWSER_MDR_NET_MDR_PROXYING_URL_LOADER_FACTORY_H_

#include <cstdint>
#include <string>
#include <vector>

#include "base/memory/weak_ptr.h"
#include "content/public/browser/content_browser_client.h"
#include "mojo/public/cpp/bindings/pending_receiver.h"
#include "mojo/public/cpp/bindings/pending_remote.h"
#include "mojo/public/cpp/bindings/remote.h"
#include "services/network/public/cpp/self_deleting_url_loader_factory.h"
#include "services/network/public/mojom/url_loader_factory.mojom.h"

namespace content {
class BrowserContext;
class RenderFrameHost;
}  // namespace content

namespace network {
struct ResourceRequest;
class URLLoaderFactoryBuilder;
}  // namespace network

namespace mdr {

struct MdrCachedMockRule;
class MdrXrayTelemetryService;

// Proxies HTTP/HTTPS URLLoaderFactories created via
// ChromeContentBrowserClient::WillCreateURLLoaderFactory to provide:
// 1. Local Mock Server & URL redirect rules (zero network round-trip)
// 2. Per-host CORS & CSP bypass (including synthetic OPTIONS 204 preflight)
// 3. Real-time mdr://xray network waterfall & header diagnostics
class MdrProxyingURLLoaderFactory
    : public network::SelfDeletingURLLoaderFactory {
 public:
  // Returns true if |mock_rules| contains at least one enabled rule with a
  // non-empty pattern, or if any per-host CORS/CSP bypass is active.
  static bool HasActiveMockOrCorsRules(
      const std::vector<MdrCachedMockRule>& mock_rules,
      bool has_cors_bypass_hosts);

  // Clean predicate for MdrCoreService::ShouldProxyNetworkRequests().
  // Returns false whenever X-Ray is inactive (no active mdr://xray subscribers
  // and recording disabled) and there are no active mock/CORS/CSP rules,
  // bypassing the browser-process proxy hop completely.
  static bool ShouldProxyRequests(const MdrXrayTelemetryService* xray_telemetry,
                                  bool has_active_mock_or_cors_rules);

  static void MaybeProxyRequest(
      content::BrowserContext* browser_context,
      content::RenderFrameHost* frame,
      content::ContentBrowserClient::URLLoaderFactoryType type,
      const url::Origin& request_initiator,
      network::URLLoaderFactoryBuilder& factory_builder);

  MdrProxyingURLLoaderFactory(
      content::BrowserContext* browser_context,
      int tab_id,
      mojo::PendingReceiver<network::mojom::URLLoaderFactory> factory_receiver,
      mojo::PendingRemote<network::mojom::URLLoaderFactory> target_factory,
      base::SelfDeletingPassKey pass_key);
  MdrProxyingURLLoaderFactory(const MdrProxyingURLLoaderFactory&) = delete;
  MdrProxyingURLLoaderFactory& operator=(const MdrProxyingURLLoaderFactory&) =
      delete;

  // network::mojom::URLLoaderFactory:
  void CreateLoaderAndStart(
      mojo::PendingReceiver<network::mojom::URLLoader> loader,
      int32_t request_id,
      uint32_t options,
      const network::ResourceRequest& request,
      mojo::PendingRemote<network::mojom::URLLoaderClient> client,
      const net::MutableNetworkTrafficAnnotationTag& traffic_annotation)
      override;

 private:
  ~MdrProxyingURLLoaderFactory() override;

  void OnTargetFactoryError();
  void ForwardToTarget(
      mojo::PendingReceiver<network::mojom::URLLoader> loader,
      int32_t request_id,
      uint32_t options,
      network::ResourceRequest request,
      mojo::PendingRemote<network::mojom::URLLoaderClient> client,
      net::MutableNetworkTrafficAnnotationTag traffic_annotation);

  base::WeakPtr<content::BrowserContext> browser_context_;
  const int tab_id_;
  mojo::Remote<network::mojom::URLLoaderFactory> target_factory_;
  base::WeakPtrFactory<MdrProxyingURLLoaderFactory> weak_ptr_factory_{this};
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_NET_MDR_PROXYING_URL_LOADER_FACTORY_H_
