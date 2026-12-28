// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/webui/mdr_matrix_ui.h"

#include <memory>
#include <string>
#include <utility>

#include "base/base64.h"
#include "base/callback_list.h"
#include "base/functional/bind.h"
#include "base/json/json_writer.h"
#include "base/memory/scoped_refptr.h"
#include "base/memory/weak_ptr.h"
#include "base/strings/string_number_conversions.h"
#include "base/values.h"
#include "chrome/browser/mdr/mdr_background_pages.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/mdr_matrix_session.h"
#include "chrome/browser/mdr/mdr_prefs.h"
#include "chrome/browser/mdr/mdr_shell_delegate.h"
#include "chrome/browser/mdr/storage/mdr_secret_store.h"
#include "chrome/browser/mdr/webui/mdr_assets_data_source.h"
#include "chrome/browser/mdr/webui/mdr_message_handler.h"
#include "chrome/browser/notifications/notification_display_service.h"
#include "chrome/browser/notifications/notification_display_service_factory.h"
#include "chrome/browser/notifications/notification_handler.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "components/prefs/pref_service.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_ui.h"
#include "content/public/browser/web_ui_message_handler.h"
#include "ui/base/models/image_model.h"
#include "ui/message_center/public/cpp/notification.h"
#include "ui/message_center/public/cpp/notification_delegate.h"
#include "ui/message_center/public/cpp/notifier_id.h"

namespace mdr {
namespace {

constexpr char kNotificationId[] = "mdr.matrix";

void ShowMatrix(base::WeakPtr<Profile> profile) {
  auto* core =
      profile ? MdrCoreServiceFactory::GetForProfile(profile.get()) : nullptr;
  if (core && core->shell_delegate()) {
    core->shell_delegate()->ShowMatrix(profile.get(), {});
  }
}

// Appearance only. The other settings stay out of a renderer that talks to
// remote servers.
std::string AppearanceJson(const base::DictValue& settings) {
  base::DictValue appearance;
  for (const char* key : {"theme", "fonts", "chromeColors"}) {
    if (const auto* value = settings.FindDict(key)) {
      appearance.Set(key, value->Clone());
    }
  }
  return base::WriteJson(appearance).value_or("{}");
}

class MatrixHandler final : public content::WebUIMessageHandler {
 public:
  ~MatrixHandler() override { ClearUnread(); }

  void RegisterMessages() override {
    profile_ = Profile::FromWebUI(web_ui())->GetWeakPtr();
    web_ui()->RegisterMessageCallback(
        "mdr.matrix", base::BindRepeating(&MatrixHandler::Handle,
                                           base::Unretained(this)));
  }

  void OnJavascriptAllowed() override {
    if (auto* core = MdrCoreServiceFactory::GetForProfile(profile_.get())) {
      events_ = core->AddEventListener(base::BindRepeating(
          &MatrixHandler::OnCoreEvent, weak_.GetWeakPtr()));
    }
  }

  void OnJavascriptDisallowed() override {
    events_ = {};
    weak_.InvalidateWeakPtrs();
    ClearUnread();
  }

 private:
  // A URL alone does not grant access. The document must be the main frame of
  // the profile's one Matrix tab, not a preview, side panel or second copy.
  bool IsOwner() {
    auto* contents = web_ui()->GetWebContents();
    return contents && contents == GetMatrixTab(profile_.get()) &&
           web_ui()->GetRenderFrameHost() == contents->GetPrimaryMainFrame() &&
           contents->GetLastCommittedURL() == GURL(kMdrMatrixUrl);
  }

  void Handle(const base::ListValue& args) {
    if (args.size() != 3 || !args[0].is_string() || !args[1].is_string() ||
        !args[2].is_string() || !profile_) {
      return;
    }
    const auto& id = args[0].GetString();
    const auto& action = args[1].GetString();
    AllowJavascript();
    if (!IsOwner()) {
      Fail(id);
      return;
    }
    if (action == "appearance") {
      auto settings = prefs::GetSettingsSnapshot(profile_->GetPrefs());
      AttachChromeColors(settings, web_ui());
      ResolveJavascriptCallback(base::Value(id),
                                base::Value(AppearanceJson(settings)));
      return;
    }
    if (action == "unread" || action == "notify") {
      int count;
      if (!base::StringToInt(args[2].GetString(), &count) || count < 0) {
        Fail(id);
        return;
      }
      has_unread_ = count > 0;
      UpdateMatrixUnread(profile_.get(), count);
      if (!count) {
        CloseNotification();
      } else if (action == "notify") {
        Notify();
      }
      ResolveJavascriptCallback(base::Value(id), base::Value());
      return;
    }
    if (action == "running") {
      // Signed in: keep receiving messages after the tab was closed.
      if (auto* core = MdrCoreServiceFactory::GetForProfile(profile_.get())) {
        core->background_pages()->SetRunning(web_ui()->GetWebContents(),
                                             args[2].GetString() == "1");
      }
      ResolveJavascriptCallback(base::Value(id), base::Value());
      return;
    }
    if (action == "draft") {
      ResolveJavascriptCallback(base::Value(id),
                                base::Value(TakeMatrixDraft(profile_.get())));
      return;
    }
    if (action == "open") {
      // Only the two links of the shared top bar, never an arbitrary URL.
      const auto& page = args[2].GetString();
      auto* core = MdrCoreServiceFactory::GetForProfile(profile_.get());
      if ((page != "home" && page != "settings") || !core ||
          !core->shell_delegate()) {
        Fail(id);
        return;
      }
      core->shell_delegate()->OpenUrlSmart(
          profile_.get(), GURL(page == "home" ? kMdrHomeUrl : kMdrSettingsUrl),
          /*foreground=*/true);
      ResolveJavascriptCallback(base::Value(id), base::Value());
      return;
    }
    if (action == "oauth") {
      const auto& url = args[2].GetString();
      if (url.empty()) {
        CancelMatrixSignIn(profile_.get());
        ResolveJavascriptCallback(base::Value(id), base::Value());
      } else if (!BeginMatrixSignIn(
                     web_ui()->GetWebContents(), GURL(url),
                     base::BindOnce(&MatrixHandler::OnSignInReturned,
                                    weak_.GetWeakPtr(), id))) {
        Fail(id);
      }
      return;
    }
    if ((action != "load" && action != "save" && action != "clear") ||
        args[2].GetString().size() > 65536u) {
      Fail(id);
      return;
    }
    if (action == "clear") {
      profile_->GetPrefs()->ClearPref(prefs::kMatrixSession);
      ResolveJavascriptCallback(base::Value(id), base::Value());
      return;
    }
    auto* core = MdrCoreServiceFactory::GetForProfile(profile_.get());
    if (!core || !core->secret_store()) {
      Fail(id);
      return;
    }
    core->secret_store()->EnsureReady(base::BindOnce(
        &MatrixHandler::WithStore, weak_.GetWeakPtr(), id, action,
        args[2].GetString()));
  }

  void Fail(const std::string& id) {
    RejectJavascriptCallback(base::Value(id), base::Value("Unavailable"));
  }

  void OnCoreEvent(const std::string& channel, const base::Value& payload) {
    if (!payload.is_dict()) {
      return;
    }
    if (channel == "settings:changed") {
      FireWebUIListener("mdr.appearance",
                        base::Value(AppearanceJson(payload.GetDict())));
    } else if (channel == "theme:chromeColors") {
      base::DictValue settings;
      settings.Set("chromeColors", payload.Clone());
      FireWebUIListener("mdr.appearance",
                        base::Value(AppearanceJson(settings)));
    }
  }

  void OnSignInReturned(const std::string& id, const std::string& redirect) {
    if (IsJavascriptAllowed() && IsOwner()) {
      ResolveJavascriptCallback(base::Value(id), base::Value(redirect));
    }
  }

  // Neither room names nor message contents leave the page.
  void Notify() {
    message_center::Notification notification(
        message_center::NOTIFICATION_TYPE_SIMPLE, kNotificationId, u"Matrix",
        u"收到新消息", ui::ImageModel(), std::u16string(), GURL(kMdrMatrixUrl),
        message_center::NotifierId(
            message_center::NotifierType::SYSTEM_COMPONENT, kNotificationId),
        message_center::RichNotificationData(),
        base::MakeRefCounted<message_center::HandleNotificationClickDelegate>(
            base::BindRepeating(&ShowMatrix, profile_)));
    NotificationDisplayServiceFactory::GetForProfile(profile_.get())
        ->Display(NotificationHandler::Type::TRANSIENT, notification,
                  /*metadata=*/nullptr);
  }

  void CloseNotification() {
    NotificationDisplayServiceFactory::GetForProfile(profile_.get())
        ->Close(NotificationHandler::Type::TRANSIENT, kNotificationId);
  }

  // The badge belongs to a running client. Clear it when the page goes away.
  void ClearUnread() {
    if (std::exchange(has_unread_, false) && profile_ &&
        !profile_->ShutdownStarted()) {
      UpdateMatrixUnread(profile_.get(), 0);
      CloseNotification();
    }
  }

  void WithStore(std::string id, std::string action, std::string input) {
    if (!IsJavascriptAllowed() || !IsOwner()) {
      return;
    }
    auto* core = MdrCoreServiceFactory::GetForProfile(profile_.get());
    if (!core || !core->secret_store()) {
      Fail(id);
      return;
    }
    auto* store = core->secret_store();
    auto* preferences = profile_->GetPrefs();
    base::Value result;
    if (action == "save") {
      auto cipher = store->EncryptString(input);
      if (!cipher) {
        Fail(id);
        return;
      }
      preferences->SetString(prefs::kMatrixSession, base::Base64Encode(*cipher));
      // OAuth servers invalidate a refresh token once it was used. Do not
      // risk losing its replacement to the delayed preference write.
      preferences->CommitPendingWrite();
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

  base::WeakPtr<Profile> profile_;
  base::CallbackListSubscription events_;
  bool has_unread_ = false;
  base::WeakPtrFactory<MatrixHandler> weak_{this};
};

}  // namespace

MdrMatrixUI::MdrMatrixUI(content::WebUI* web_ui)
    : content::WebUIController(web_ui) {
  EnsureMdrDataSourcesRegistered(Profile::FromWebUI(web_ui));
  web_ui->AddMessageHandler(std::make_unique<MatrixHandler>());
}

}  // namespace mdr
