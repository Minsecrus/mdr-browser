// Copyright 2026 MDR Browser Authors
// SPDX-License-Identifier: MIT
// See the LICENSE file at the root of the MDR Browser repository.

#include "chrome/browser/mdr/webui/mdr_ui.h"

#include <memory>

#include "chrome/browser/mdr/webui/mdr_assets_data_source.h"
#include "chrome/browser/mdr/webui/mdr_message_handler.h"
#include "chrome/browser/profiles/profile.h"
#include "content/public/browser/web_ui.h"

namespace mdr {

MdrUI::MdrUI(content::WebUI* web_ui) : content::WebUIController(web_ui) {
  EnsureMdrDataSourcesRegistered(Profile::FromWebUI(web_ui));
  web_ui->AddMessageHandler(std::make_unique<MdrMessageHandler>());
}

MdrUI::~MdrUI() = default;

}  // namespace mdr
