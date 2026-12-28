// Copyright 2026 MDR Browser Authors
// SPDX-License-Identifier: MIT
// See the LICENSE file at the root of the MDR Browser repository.

#ifndef CHROME_BROWSER_MDR_WEBUI_MDR_MATRIX_UI_H_
#define CHROME_BROWSER_MDR_WEBUI_MDR_MATRIX_UI_H_

#include "content/public/browser/web_ui_controller.h"

namespace mdr {

// Deliberately independent of MdrUI. The renderer can talk to a Matrix
// homeserver, so it may not receive the general browser RPC bridge.
class MdrMatrixUI final : public content::WebUIController {
 public:
  explicit MdrMatrixUI(content::WebUI* web_ui);
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_WEBUI_MDR_MATRIX_UI_H_
