// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_WEBUI_MDR_WEB_UI_CONTROLLER_FACTORY_H_
#define CHROME_BROWSER_MDR_WEBUI_MDR_WEB_UI_CONTROLLER_FACTORY_H_

#include <memory>

#include "base/no_destructor.h"
#include "content/public/browser/web_ui_controller_factory.h"

namespace mdr {

// Custom WebUIControllerFactory handling mdr:// and lab:// URLs without
// hitting WebUIConfigMap's chrome://-only CHECK.
class MdrWebUIControllerFactory : public content::WebUIControllerFactory {
 public:
  static MdrWebUIControllerFactory* GetInstance();

  MdrWebUIControllerFactory(const MdrWebUIControllerFactory&) = delete;
  MdrWebUIControllerFactory& operator=(const MdrWebUIControllerFactory&) =
      delete;

  // content::WebUIControllerFactory:
  std::unique_ptr<content::WebUIController> CreateWebUIControllerForURL(
      content::WebUI* web_ui,
      const GURL& url) override;
  content::WebUI::TypeID GetWebUIType(content::BrowserContext* browser_context,
                                      const GURL& url) override;
  bool UseWebUIForURL(content::BrowserContext* browser_context,
                      const GURL& url) override;

 private:
  friend class base::NoDestructor<MdrWebUIControllerFactory>;

  MdrWebUIControllerFactory();
  ~MdrWebUIControllerFactory() override;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_WEBUI_MDR_WEB_UI_CONTROLLER_FACTORY_H_
