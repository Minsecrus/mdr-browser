// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_WEBUI_MDR_FILE_URL_LOADER_FACTORY_H_
#define CHROME_BROWSER_MDR_WEBUI_MDR_FILE_URL_LOADER_FACTORY_H_

#include <cstdint>

#include "base/memory/weak_ptr.h"
#include "mojo/public/cpp/bindings/pending_receiver.h"
#include "mojo/public/cpp/bindings/pending_remote.h"
#include "mojo/public/cpp/bindings/remote.h"
#include "services/network/public/cpp/self_deleting_url_loader_factory.h"
#include "services/network/public/mojom/url_loader_factory.mojom.h"
#include "url/origin.h"

namespace content {
class BrowserContext;
class RenderFrameHost;
}  // namespace content

namespace mdr {

// Handles subresource and worker requests on the mdr:// scheme:
// - mdr://file/<token>[/<name>] -> token-gated zero-copy HTTP 206 byte-range
//   streaming from local disk via mojo::FileDataSource + mojo::DataPipeProducer
//   (strictly restricted to mdr:// and lab:// initiators).
// - All other mdr://<host>/... requests -> forwarded transparently to the
//   standard WebUIURLLoaderFactory backed by MdrAssetsDataSource.
class MdrFileURLLoaderFactory : public network::SelfDeletingURLLoaderFactory {
 public:
  static mojo::PendingRemote<network::mojom::URLLoaderFactory> CreateForFrame(
      content::BrowserContext* browser_context,
      content::RenderFrameHost* frame_host,
      const url::Origin& request_initiator_origin_lock);

  static mojo::PendingRemote<network::mojom::URLLoaderFactory> CreateForWorker(
      content::BrowserContext* browser_context,
      const url::Origin& request_initiator_origin_lock);

  MdrFileURLLoaderFactory(
      content::BrowserContext* browser_context,
      const url::Origin& request_initiator_origin_lock,
      mojo::PendingRemote<network::mojom::URLLoaderFactory>
          fallback_webui_factory,
      mojo::PendingReceiver<network::mojom::URLLoaderFactory> factory_receiver,
      base::SelfDeletingPassKey pass_key);
  MdrFileURLLoaderFactory(const MdrFileURLLoaderFactory&) = delete;
  MdrFileURLLoaderFactory& operator=(const MdrFileURLLoaderFactory&) = delete;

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
  ~MdrFileURLLoaderFactory() override;

  base::WeakPtr<content::BrowserContext> browser_context_;
  const url::Origin request_initiator_origin_lock_;
  mojo::Remote<network::mojom::URLLoaderFactory> fallback_webui_factory_;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_WEBUI_MDR_FILE_URL_LOADER_FACTORY_H_
