// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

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
