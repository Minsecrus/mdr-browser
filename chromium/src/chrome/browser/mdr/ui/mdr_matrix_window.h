// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_MATRIX_WINDOW_H_
#define CHROME_BROWSER_MDR_UI_MDR_MATRIX_WINDOW_H_

#include <memory>
#include <string>

#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "base/time/time.h"
#include "build/build_config.h"
#include "chrome/browser/status_icons/status_icon_observer.h"
#include "content/public/browser/weak_document_ptr.h"
#include "content/public/browser/web_contents_delegate.h"
#include "content/public/browser/web_contents_observer.h"
#include "ui/views/widget/widget.h"
#include "ui/views/widget/widget_delegate.h"

class Profile;
class StatusIcon;
class StatusTray;

namespace mdr {

// Owned by MdrKernelBridge until profile shutdown. No tab strip, session
// restore entry, or second instance when a different browser window opens it.
class MdrMatrixWindow final : public views::WidgetDelegate,
                              public StatusIconObserver,
                              public content::WebContentsDelegate,
                              public content::WebContentsObserver {
 public:
  explicit MdrMatrixWindow(Profile* profile);
  ~MdrMatrixWindow() override;
  MdrMatrixWindow(const MdrMatrixWindow&) = delete;
  MdrMatrixWindow& operator=(const MdrMatrixWindow&) = delete;

  void Show(std::string draft);

 private:
  bool OnCloseRequested(views::Widget::ClosedReason reason) override;
  void CloseContents(content::WebContents* source) override;
  void ActivateContents(content::WebContents* source) override;
  void RunFileChooser(
      content::RenderFrameHost* frame,
      scoped_refptr<content::FileSelectListener> listener,
      const blink::mojom::FileChooserParams& params) override;
  void RequestMediaAccessPermission(
      content::WebContents* source,
      const content::MediaStreamRequest& request,
      content::MediaResponseCallback callback) override;
  void OnVisibilityChanged(content::Visibility visibility) override;
  void OnFrameIsCapturingMediaStreamChanged(content::RenderFrameHost* frame,
                                            bool capturing) override;
  void OnMicrophoneChoice(content::WeakDocumentPtr document,
                          const content::MediaStreamRequest& request,
                          content::MediaResponseCallback callback,
                          bool allowed);
  void StopMicrophone();
  content::WebContents* OpenURLFromTab(
      content::WebContents* source,
      const content::OpenURLParams& params,
      base::OnceCallback<void(content::NavigationHandle&)> callback) override;
  content::WebContents* AddNewContents(
      content::WebContents* source,
      std::unique_ptr<content::WebContents> new_contents,
      const GURL& target_url,
      WindowOpenDisposition disposition,
      const blink::mojom::WindowFeatures& features,
      bool user_gesture,
      bool* was_blocked) override;
  void PrimaryMainFrameRenderProcessGone(base::TerminationStatus status) override;

  void LoadClient();
  void RecoverIfCrashed();
  void OpenLink(const GURL& url, bool user_gesture);
  void OnUnread(int count, bool notify);
  void RemoveTrayIcon();
  void OnStatusIconClicked() override;
#if BUILDFLAG(IS_WIN)
  void OnBalloonClicked() override;
  raw_ptr<StatusTray> tray_ = nullptr;
  raw_ptr<StatusIcon> tray_icon_ = nullptr;
  base::TimeTicks last_notification_;
#endif

  std::unique_ptr<content::WebContents> contents_;
  std::unique_ptr<views::Widget> widget_;
  base::WeakPtr<views::Widget> microphone_prompt_;
  base::TimeTicks last_recovery_;
  base::WeakPtrFactory<MdrMatrixWindow> weak_factory_{this};
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_MATRIX_WINDOW_H_
