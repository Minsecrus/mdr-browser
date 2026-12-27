// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/webui/mdr_matrix_ui.h"

#include <memory>
#include <string>
#include <utility>

#include "base/base64.h"
#include "base/functional/bind.h"
#include "base/memory/weak_ptr.h"
#include "base/values.h"
#include "base/strings/string_number_conversions.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/mdr_matrix_session.h"
#include "chrome/browser/mdr/mdr_prefs.h"
#include "chrome/browser/mdr/storage/mdr_secret_store.h"
#include "chrome/browser/mdr/webui/mdr_assets_data_source.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "components/prefs/pref_service.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_ui.h"
#include "content/public/browser/web_ui_message_handler.h"

namespace mdr {
namespace {

class MatrixHandler final : public content::WebUIMessageHandler {
 public:
  void RegisterMessages() override {
    web_ui()->RegisterMessageCallback(
        "mdr.matrix", base::BindRepeating(&MatrixHandler::Handle,
                                           base::Unretained(this)));
  }

  void OnJavascriptDisallowed() override { weak_.InvalidateWeakPtrs(); }

 private:
  bool IsOwner() {
    auto* contents = web_ui()->GetWebContents();
    return contents && IsMatrixWindow(contents) &&
           web_ui()->GetRenderFrameHost() == contents->GetPrimaryMainFrame() &&
           contents->GetLastCommittedURL() == GURL(kMdrMatrixUrl) &&
           Profile::FromWebUI(web_ui())->IsRegularProfile();
  }

  void Handle(const base::ListValue& args) {
    if (args.size() != 3 || !args[0].is_string() || !args[1].is_string() ||
        !args[2].is_string() || !IsOwner()) {
      return;
    }
    AllowJavascript();
    const auto& id = args[0].GetString();
    const auto& action = args[1].GetString();
    if (action == "unread" || action == "notify") {
      int count;
      if (!base::StringToInt(args[2].GetString(), &count) || count < 0) {
        Fail(id);
        return;
      }
      UpdateMatrixUnread(web_ui()->GetWebContents(), count, action == "notify");
      ResolveJavascriptCallback(base::Value(id), base::Value());
      return;
    }
    if (action == "draft") {
      ResolveJavascriptCallback(base::Value(id),
          base::Value(TakeMatrixDraft(web_ui()->GetWebContents())));
      return;
    }
    if ((action != "load" && action != "save" && action != "clear") ||
        args[2].GetString().size() > 65536u) {
      Fail(id);
      return;
    }
    if (action == "clear") {
      Profile::FromWebUI(web_ui())->GetPrefs()->ClearPref(prefs::kMatrixSession);
      ResolveJavascriptCallback(base::Value(id), base::Value());
      return;
    }
    auto* core = MdrCoreServiceFactory::GetForProfile(Profile::FromWebUI(web_ui()));
    if (!core || !core->secret_store()) {
      Fail(id);
      return;
    }
    core->secret_store()->EnsureReady(base::BindOnce(
        &MatrixHandler::WithStore, weak_.GetWeakPtr(), id, action,
        args[2].GetString()));
  }

  void Fail(const std::string& id) {
    RejectJavascriptCallback(base::Value(id), base::Value("OSCrypt unavailable"));
  }

  void WithStore(std::string id, std::string action, std::string input) {
    if (!IsJavascriptAllowed() || !IsOwner()) {
      return;
    }
    Profile* profile = Profile::FromWebUI(web_ui());
    auto* core = MdrCoreServiceFactory::GetForProfile(profile);
    if (!core || !core->secret_store()) {
      Fail(id);
      return;
    }
    auto* store = core->secret_store();
    auto* preferences = profile->GetPrefs();
    base::Value result;
    if (action == "save") {
      auto cipher = store->EncryptString(input);
      if (!cipher) {
        Fail(id);
        return;
      }
      preferences->SetString(prefs::kMatrixSession, base::Base64Encode(*cipher));
    } else {
      const auto& saved = preferences->GetString(prefs::kMatrixSession);
      if (!saved.empty()) {
        auto cipher = base::Base64Decode(saved);
        if (!cipher) {
          Fail(id);
          return;
        }
        auto plain = store->DecryptData(*cipher);
        if (!plain) {
          Fail(id);
          return;
        }
        result = base::Value(std::move(*plain));
      }
    }
    ResolveJavascriptCallback(base::Value(id), result);
  }

  base::WeakPtrFactory<MatrixHandler> weak_{this};
};

}  // namespace

MdrMatrixUI::MdrMatrixUI(content::WebUI* web_ui)
    : content::WebUIController(web_ui) {
  EnsureMdrDataSourcesRegistered(Profile::FromWebUI(web_ui));
  web_ui->AddMessageHandler(std::make_unique<MatrixHandler>());
}

}  // namespace mdr
