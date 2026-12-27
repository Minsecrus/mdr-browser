// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_WEBUI_MDR_ASSETS_DATA_SOURCE_H_
#define CHROME_BROWSER_MDR_WEBUI_MDR_ASSETS_DATA_SOURCE_H_

#include <optional>
#include <string>
#include <string_view>

#include "content/public/browser/url_data_source.h"

namespace mdr {

// Serves self-contained WebUI assets for mdr:// and lab:// from mdr_assets.zip
// (adjacent to chrome.exe, with dev fallback to mdr-ui/dist).
class MdrAssetsDataSource : public content::URLDataSource {
 public:
  // |scheme| must be "mdr" or "lab".
  explicit MdrAssetsDataSource(std::string scheme);
  MdrAssetsDataSource(const MdrAssetsDataSource&) = delete;
  MdrAssetsDataSource& operator=(const MdrAssetsDataSource&) = delete;
  ~MdrAssetsDataSource() override;

  // Blocking helper safe to invoke on a MayBlock worker thread to read an
  // asset directly from mdr_assets.zip or dev dist/ (e.g.
  // "inject/mdr-page-agent.js").
  static std::optional<std::string> LoadAssetBlocking(
      std::string_view asset_path);

  // content::URLDataSource:
  std::string GetSource() override;
  void StartDataRequest(
      const GURL& url,
      const content::WebContents::Getter& wc_getter,
      content::URLDataSource::GotDataCallback callback) override;
  std::string GetMimeType(const GURL& url) override;
  bool ShouldReplaceExistingSource() override;
  bool AllowCaching() override;
  bool ShouldAddContentSecurityPolicy() override;
  std::string GetContentSecurityPolicy(
      network::mojom::CSPDirectiveName directive) override;
  bool ShouldDenyXFrameOptions() override;
  bool ShouldServiceRequest(const GURL& url,
                            content::BrowserContext* browser_context,
                            int render_process_id) override;
  bool ShouldServeMimeTypeAsContentTypeHeader() override;
  std::string GetAccessControlAllowOriginForOrigin(
      const std::string& origin) override;

 private:
  const std::string scheme_;
};

// Registers mdr:// and lab:// URLDataSources at most once per BrowserContext
// (both regular and incognito/OTR profiles). Safe to call repeatedly.
void EnsureMdrDataSourcesRegistered(content::BrowserContext* browser_context);

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_WEBUI_MDR_ASSETS_DATA_SOURCE_H_
