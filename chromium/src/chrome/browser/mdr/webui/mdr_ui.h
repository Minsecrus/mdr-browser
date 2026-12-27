// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_WEBUI_MDR_UI_H_
#define CHROME_BROWSER_MDR_WEBUI_MDR_UI_H_

#include "content/public/browser/web_ui_controller.h"

namespace mdr {

// WebUIController for all mdr://* and lab://* pages.
class MdrUI : public content::WebUIController {
 public:
  explicit MdrUI(content::WebUI* web_ui);
  MdrUI(const MdrUI&) = delete;
  MdrUI& operator=(const MdrUI&) = delete;
  ~MdrUI() override;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_WEBUI_MDR_UI_H_
