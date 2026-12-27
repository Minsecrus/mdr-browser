// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_NET_MDR_MOCK_URL_LOADER_REQUEST_INTERCEPTOR_H_
#define CHROME_BROWSER_MDR_NET_MDR_MOCK_URL_LOADER_REQUEST_INTERCEPTOR_H_

#include "content/public/browser/frame_tree_node_id.h"
#include "content/public/browser/url_loader_request_interceptor.h"

namespace mdr {

// Intercepts top-level and subframe navigation requests matching active MDR
// Local Mock Server rules before they hit the network stack.
class MdrMockURLLoaderRequestInterceptor
    : public content::URLLoaderRequestInterceptor {
 public:
  explicit MdrMockURLLoaderRequestInterceptor(
      content::FrameTreeNodeId frame_tree_node_id);
  MdrMockURLLoaderRequestInterceptor(
      const MdrMockURLLoaderRequestInterceptor&) = delete;
  MdrMockURLLoaderRequestInterceptor& operator=(
      const MdrMockURLLoaderRequestInterceptor&) = delete;
  ~MdrMockURLLoaderRequestInterceptor() override;

  // content::URLLoaderRequestInterceptor:
  void MaybeCreateLoader(
      const network::ResourceRequest& tentative_resource_request,
      content::BrowserContext* browser_context,
      LoaderCallback callback) override;

 private:
  const content::FrameTreeNodeId frame_tree_node_id_;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_NET_MDR_MOCK_URL_LOADER_REQUEST_INTERCEPTOR_H_
