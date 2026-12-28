// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_WEBUI_MDR_MESSAGE_HANDLER_H_
#define CHROME_BROWSER_MDR_WEBUI_MDR_MESSAGE_HANDLER_H_

#include <string>

#include "base/callback_list.h"
#include "base/containers/flat_map.h"
#include "base/files/file_path.h"
#include "base/memory/scoped_refptr.h"
#include "base/memory/weak_ptr.h"
#include "base/values.h"
#include "chrome/browser/mdr/net/mdr_xray_telemetry_service.h"
#include "content/public/browser/web_ui_message_handler.h"
#include "ui/shell_dialogs/select_file_dialog.h"

class Profile;

namespace content {
class WebContents;
class WebUI;
}

namespace mdr {

class MdrCoreService;

// Adds the toolbar color of the window showing |web_ui|.
void AttachChromeColors(base::DictValue& snapshot, content::WebUI* web_ui);

// Bidirectional JSON RPC & event bridge for all mdr://* and lab://* WebUI
// pages. Supports chrome.send('mdr.rpc', [callbackId, method, params]) as well
// as chrome.send('mdrRpc', [callbackId, {method, params}]).
class MdrMessageHandler : public content::WebUIMessageHandler,
                          public ui::SelectFileDialog::Listener {
 public:
  MdrMessageHandler();
  MdrMessageHandler(const MdrMessageHandler&) = delete;
  MdrMessageHandler& operator=(const MdrMessageHandler&) = delete;
  ~MdrMessageHandler() override;

  // content::WebUIMessageHandler:
  void RegisterMessages() override;
  void OnJavascriptAllowed() override;
  void OnJavascriptDisallowed() override;

  // ui::SelectFileDialog::Listener:
  void FileSelected(const ui::SelectedFileInfo& file, int index) override;
  void FileSelectionCanceled() override;

 private:
  void HandleRpcMessage(const base::ListValue& args);
  void DispatchRpc(const std::string& callback_id,
                   const std::string& method,
                   base::DictValue params);

  // Namespace handlers.
  bool HandleSettingsRpc(const std::string& callback_id,
                         const std::string& method,
                         base::DictValue params);
  bool HandleDbRpc(const std::string& callback_id,
                   const std::string& method,
                   base::DictValue params);
  bool HandleAiRpc(const std::string& callback_id,
                   const std::string& method,
                   base::DictValue params);
  bool HandleFsRpc(const std::string& callback_id,
                   const std::string& method,
                   base::DictValue params);
  bool HandleNetAndProxyRpc(const std::string& callback_id,
                            const std::string& method,
                            base::DictValue params);
  bool HandleShieldsRpc(const std::string& callback_id,
                        const std::string& method,
                        base::DictValue params);
  bool HandleShellRpc(const std::string& callback_id,
                      const std::string& method,
                      base::DictValue params);
  bool HandleMemoryRpc(const std::string& callback_id,
                       const std::string& method,
                       base::DictValue params);
  bool HandleSyncRpc(const std::string& callback_id,
                     const std::string& method,
                     base::DictValue params);
  bool HandleRecordRpc(const std::string& callback_id,
                       const std::string& method,
                       base::DictValue params);
  bool HandleBrowserRpc(const std::string& callback_id,
                        const std::string& method,
                        base::DictValue params);

  void OnCoreEvent(const std::string& channel, const base::Value& payload);
  void Resolve(const std::string& callback_id, base::Value result);
  void Reject(const std::string& callback_id, const std::string& error);

  Profile* GetProfile();
  MdrCoreService* GetCoreService();
  content::WebContents* FindTargetWebContents(int tab_id);

  enum class PendingDialogKind { kFile, kCustomFont, kFolder };

  void OpenNativeFileDialog(const std::string& callback_id,
                            const base::ListValue* filters,
                            PendingDialogKind kind);

  base::CallbackListSubscription event_sub_;
  MdrXrayTelemetryService::ScopedSubscriber xray_sub_;
  scoped_refptr<ui::SelectFileDialog> file_dialog_;
  std::string pending_dialog_callback_id_;
  PendingDialogKind pending_dialog_kind_ = PendingDialogKind::kFile;

  struct RecordSaveSession {
    base::FilePath temp_path;
    base::FilePath final_path;
    uint64_t bytes_written = 0;
  };
  base::flat_map<std::string, RecordSaveSession> record_save_sessions_;
  int record_save_seq_ = 0;

  base::WeakPtrFactory<MdrMessageHandler> weak_ptr_factory_{this};
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_WEBUI_MDR_MESSAGE_HANDLER_H_
