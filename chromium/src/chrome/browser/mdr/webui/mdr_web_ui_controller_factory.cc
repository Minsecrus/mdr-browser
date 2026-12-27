// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/webui/mdr_web_ui_controller_factory.h"

#include "chrome/browser/mdr/webui/mdr_matrix_ui.h"
#include "chrome/browser/mdr/webui/mdr_ui.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "content/public/browser/web_ui.h"
#include "url/gurl.h"

namespace mdr {

// static
MdrWebUIControllerFactory* MdrWebUIControllerFactory::GetInstance() {
  static base::NoDestructor<MdrWebUIControllerFactory> instance;
  return instance.get();
}

MdrWebUIControllerFactory::MdrWebUIControllerFactory() = default;
MdrWebUIControllerFactory::~MdrWebUIControllerFactory() = default;

bool MdrWebUIControllerFactory::UseWebUIForURL(
    content::BrowserContext* /*browser_context*/,
    const GURL& url) {
  if (!IsMdrUrl(url)) {
    return false;
  }
  // mdr://file/* streams raw local file bytes rather than hosting a WebUI page.
  if (url.SchemeIs(kMdrScheme) && url.host() == kMdrFileHost) {
    return false;
  }
  return true;
}

content::WebUI::TypeID MdrWebUIControllerFactory::GetWebUIType(
    content::BrowserContext* browser_context,
    const GURL& url) {
  if (!UseWebUIForURL(browser_context, url)) {
    return content::WebUI::kNoWebUI;
  }
  if (url.host() == kMdrMatrixHost) {
    static constexpr char kMatrixType[] = "mdr.matrix";
    return reinterpret_cast<content::WebUI::TypeID>(kMatrixType);
  }
  return reinterpret_cast<content::WebUI::TypeID>(this);
}

std::unique_ptr<content::WebUIController>
MdrWebUIControllerFactory::CreateWebUIControllerForURL(content::WebUI* web_ui,
                                                       const GURL& url) {
  if (!UseWebUIForURL(nullptr, url)) {
    return nullptr;
  }
  if (url.host() == kMdrMatrixHost) {
    return std::make_unique<MdrMatrixUI>(web_ui);
  }
  return std::make_unique<MdrUI>(web_ui);
}

}  // namespace mdr
