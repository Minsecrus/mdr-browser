// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/ui/mdr_matrix_window.h"

#include <utility>

#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/no_destructor.h"
#include "base/strings/string_number_conversions.h"
#include "base/task/sequenced_task_runner.h"
#include "chrome/browser/file_select_helper.h"
#include "chrome/browser/mdr/mdr_matrix_session.h"
#include "chrome/browser/media/webrtc/media_capture_devices_dispatcher.h"
#include "chrome/browser/media/webrtc/media_stream_capture_indicator.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_tabstrip.h"
#include "chrome/browser/ui/browser_window/public/profile_browser_collection.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "content/public/browser/file_select_listener.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/page_navigator.h"
#include "content/public/browser/permission_controller.h"
#include "content/public/browser/permission_descriptor_util.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/web_contents.h"
#include "mojo/public/cpp/bindings/callback_helpers.h"
#include "third_party/blink/public/common/permissions/permission_utils.h"
#include "third_party/blink/public/mojom/permissions/permission_status.mojom-shared.h"
#include "ui/base/models/dialog_model.h"
#include "ui/base/page_transition_types.h"
#include "ui/views/bubble/bubble_dialog_model_host.h"
#include "ui/views/controls/webview/webview.h"
#include "ui/views/window/dialog_delegate.h"
#include "url/gurl.h"

#if BUILDFLAG(IS_WIN)
#include "chrome/browser/browser_process.h"
#include "chrome/browser/status_icons/status_icon.h"
#include "chrome/browser/status_icons/status_tray.h"
#include "chrome/browser/win/app_icon.h"
#include "ui/gfx/image/image_family.h"
#include "ui/gfx/image/image_skia.h"
#include "ui/message_center/public/cpp/notifier_id.h"
#endif

namespace mdr {
namespace {

using MediaResult = blink::mojom::MediaStreamRequestResult;
using StreamType = blink::mojom::MediaStreamType;

bool CanRecordVoiceMessage(content::WebContents* contents,
                           content::RenderFrameHost* frame) {
  if (!frame || frame != contents->GetPrimaryMainFrame() ||
      !frame->IsRenderFrameLive() || !frame->IsActive() ||
      frame->GetLastCommittedURL() != GURL(kMdrMatrixUrl) ||
      contents->GetVisibility() == content::Visibility::HIDDEN ||
      contents->GetBrowserContext()->ShutdownStarted()) {
    return false;
  }
  // An explicit denial in Chromium settings or enterprise policy takes
  // precedence. Even a pre-existing grant still requires the one-shot dialog.
  auto descriptor = content::PermissionDescriptorUtil::
      CreatePermissionDescriptorForPermissionType(
          blink::PermissionType::AUDIO_CAPTURE);
  return contents->GetBrowserContext()
             ->GetPermissionController()
             ->GetPermissionStatusForCurrentDocument(descriptor, frame) !=
         blink::mojom::PermissionStatus::DENIED;
}

class MatrixWebView final : public views::WebView {
 public:
  explicit MatrixWebView(Profile* profile) : views::WebView(profile) {
    SetPreferredSize(gfx::Size(1120, 780));
  }
  gfx::Size GetMinimumSize() const override { return gfx::Size(360, 420); }
};

}  // namespace

MdrMatrixWindow::MdrMatrixWindow(Profile* profile) {
  SetHasWindowSizeControls(true);
  SetTitle(u"Matrix · MDR");
  contents_ = content::WebContents::Create(
      content::WebContents::CreateParams(profile));
  MarkMatrixWindow(contents_.get(), base::BindRepeating(
      &MdrMatrixWindow::OnUnread, weak_factory_.GetWeakPtr()));
  contents_->SetDelegate(this);
  Observe(contents_.get());
  auto view = std::make_unique<MatrixWebView>(profile);
  view->SetWebContents(contents_.get());
  SetContentsView(std::move(view));

  widget_ = std::make_unique<views::Widget>();
  views::Widget::InitParams params(views::Widget::InitParams::CLIENT_OWNS_WIDGET,
                                   views::Widget::InitParams::TYPE_WINDOW);
  params.name = "MdrMatrixWindow";
  params.delegate = this;
  widget_->Init(std::move(params));
  LoadClient();
}

MdrMatrixWindow::~MdrMatrixWindow() {
  weak_factory_.InvalidateWeakPtrs();
  RemoveTrayIcon();
  Observe(nullptr);
  contents_->SetDelegate(nullptr);
  // Detach the WebView before releasing the profile's WebContents.
  widget_.reset();
  contents_.reset();
}

void MdrMatrixWindow::LoadClient() {
  content::NavigationController::LoadURLParams params{GURL(kMdrMatrixUrl)};
  params.transition_type = ui::PAGE_TRANSITION_AUTO_TOPLEVEL;
  params.should_replace_current_entry = true;
  contents_->GetController().LoadURLWithParams(params);
}

void MdrMatrixWindow::Show(std::string draft) {
  // Keep each profile's session isolated, but show only one Matrix window
  // in this process, including when activated from a tray notification.
  static base::NoDestructor<base::WeakPtr<MdrMatrixWindow>> visible;
  if (*visible && visible->get() != this) {
    (*visible)->widget_->Hide();
  }
  *visible = weak_factory_.GetWeakPtr();
  RecoverIfCrashed();
  if (!draft.empty()) {
    SetMatrixDraft(contents_.get(), std::move(draft));
    auto* frame = contents_->GetPrimaryMainFrame();
    if (frame && frame->IsRenderFrameLive() &&
        frame->GetLastCommittedURL() == GURL(kMdrMatrixUrl)) {
      // Notify a ready client. During startup the same pending draft is read
      // by the initial matrix.takeDraft call; no content enters this script.
      frame->ExecuteJavaScript(
          u"window.dispatchEvent(new Event('mdr-matrix-draft'))", {});
    }
  }
  if (widget_->IsMinimized()) {
    widget_->Restore();
  }
  if (!widget_->IsVisible()) {
    widget_->Show();
  }
  widget_->Activate();
  contents_->Focus();
}

bool MdrMatrixWindow::OnCloseRequested(views::Widget::ClosedReason reason) {
  widget_->Hide();
  return false;
}

void MdrMatrixWindow::OnUnread(int count, bool notify) {
  if (count <= 0) {
    SetTitle(u"Matrix · MDR");
    RemoveTrayIcon();
    return;
  }
  SetTitle(u"(" + base::NumberToString16(count) + u") Matrix · MDR");
#if BUILDFLAG(IS_WIN)
  // Use a Windows Shell balloon, not an HTML notification. Neither room
  // names nor message contents are sent to the OS. Coalesce message bursts.
  if (!notify || widget_->IsActive() || !g_browser_process ||
      g_browser_process->IsShuttingDown() ||
      (!last_notification_.is_null() &&
       base::TimeTicks::Now() - last_notification_ < base::Seconds(5))) {
    return;
  }
  if (!tray_icon_) {
    tray_ = g_browser_process->status_tray();
    if (!tray_) {
      return;
    }
    auto icons = GetAppIconImageFamily();
    if (!icons) {
      return;
    }
    tray_icon_ = tray_->CreateStatusIcon(
        StatusTray::OTHER_ICON,
        icons->CreateExact(GetSmallAppIconSize()).AsImageSkia(), u"Matrix · MDR");
    if (!tray_icon_) {
      return;
    }
    tray_icon_->AddObserver(this);
  }
  last_notification_ = base::TimeTicks::Now();
  tray_icon_->DisplayBalloon(
      gfx::ImageSkia(), u"Matrix", u"收到新消息",
      message_center::NotifierId(message_center::NotifierType::SYSTEM_COMPONENT,
                                 "mdr.matrix"));
#endif
}

void MdrMatrixWindow::RemoveTrayIcon() {
#if BUILDFLAG(IS_WIN)
  if (tray_icon_) {
    tray_icon_->RemoveObserver(this);
    StatusIcon* icon = tray_icon_.get();
    tray_icon_ = nullptr;
    tray_->RemoveStatusIcon(icon);
  }
  tray_ = nullptr;
#endif
}

void MdrMatrixWindow::OnStatusIconClicked() {
  Show({});
}

#if BUILDFLAG(IS_WIN)
void MdrMatrixWindow::OnBalloonClicked() {
  Show({});
}
#endif

void MdrMatrixWindow::CloseContents(content::WebContents* source) {
  widget_->Hide();
}

void MdrMatrixWindow::ActivateContents(content::WebContents* source) {
  Show({});
}

void MdrMatrixWindow::RunFileChooser(
    content::RenderFrameHost* frame,
    scoped_refptr<content::FileSelectListener> listener,
    const blink::mojom::FileChooserParams& params) {
  if (frame != contents_->GetPrimaryMainFrame() ||
      frame->GetLastCommittedURL() != GURL(kMdrMatrixUrl)) {
    listener->FileSelectionCanceled();
    return;
  }
  FileSelectHelper::RunFileChooser(frame, std::move(listener), params);
}

void MdrMatrixWindow::RequestMediaAccessPermission(
    content::WebContents* source,
    const content::MediaStreamRequest& request,
    content::MediaResponseCallback callback) {
  auto* frame = content::RenderFrameHost::FromID(request.render_process_id,
                                                 request.render_frame_id);
  if (source != contents_.get() || microphone_prompt_ || !widget_->IsActive() ||
      request.request_type != blink::MEDIA_GENERATE_STREAM ||
      request.audio_type != StreamType::DEVICE_AUDIO_CAPTURE ||
      request.video_type != StreamType::NO_SERVICE ||
      !request.user_gesture || !CanRecordVoiceMessage(source, frame) ||
      request.url_origin != frame->GetLastCommittedOrigin() ||
      !IsMatrixOrigin(request.url_origin) ||
      !frame->ConsumeTransientUserActivation()) {
    std::move(callback).Run({}, MediaResult::PERMISSION_DENIED, nullptr);
    return;
  }

  // Grant only this request from this document. Cancelling, closing the
  // prompt, or losing the requesting document never stores a permission.
  auto choice = mojo::WrapCallbackWithDefaultInvokeIfNotRun(
      base::BindOnce(&MdrMatrixWindow::OnMicrophoneChoice,
                     weak_factory_.GetWeakPtr(), frame->GetWeakDocumentPtr(),
                     request, std::move(callback)),
      false);
  auto model = ui::DialogModel::Builder()
                   .SetTitle(u"允许 Matrix 使用麦克风？")
                   .AddParagraph(ui::DialogModelLabel(
                       u"仅用于录制这条语音消息。关闭或隐藏窗口会停止录音。"))
                   .AddOkButton(
                       base::BindOnce(std::move(choice), true),
                       ui::DialogModel::Button::Params().SetLabel(u"允许这一次"))
                   .AddCancelButton(base::DoNothing(),
                                    ui::DialogModel::Button::Params().SetLabel(
                                        u"取消"))
                   .OverrideDefaultButton(ui::mojom::DialogButton::kCancel)
                   .Build();
  auto dialog = views::BubbleDialogModelHost::CreateModal(
      std::move(model), ui::mojom::ModalType::kWindow);
  auto* prompt = views::DialogDelegate::CreateDialogWidget(
      std::move(dialog), widget_->GetNativeWindow(), widget_->GetNativeView());
  microphone_prompt_ = prompt->GetWeakPtr();
  prompt->Show();
}

void MdrMatrixWindow::OnMicrophoneChoice(
    content::WeakDocumentPtr document,
    const content::MediaStreamRequest& request,
    content::MediaResponseCallback callback,
    bool allowed) {
  if (!allowed || !widget_->IsVisible() || widget_->IsMinimized() ||
      !CanRecordVoiceMessage(contents_.get(),
                             document.AsRenderFrameHostIfValid())) {
    std::move(callback).Run({}, MediaResult::PERMISSION_DENIED, nullptr);
    return;
  }
  auto* dispatcher = MediaCaptureDevicesDispatcher::GetInstance();
  auto audio = dispatcher->GetPreferredAudioDeviceForBrowserContext(
      contents_->GetBrowserContext(), request.requested_audio_device_ids);
  if (!audio) {
    std::move(callback).Run({}, MediaResult::NO_HARDWARE, nullptr);
    return;
  }
  auto devices = blink::mojom::StreamDevices::New();
  devices->audio_device = std::move(audio);
  auto indicator = dispatcher->GetMediaStreamCaptureIndicator()
                       ->RegisterMediaStream(contents_.get(), *devices);
  blink::mojom::StreamDevicesSet streams;
  streams.stream_devices.push_back(std::move(devices));
  std::move(callback).Run(streams, MediaResult::OK, std::move(indicator));
}

void MdrMatrixWindow::OnVisibilityChanged(content::Visibility visibility) {
  if (visibility == content::Visibility::HIDDEN) {
    StopMicrophone();
  }
}

void MdrMatrixWindow::OnFrameIsCapturingMediaStreamChanged(
    content::RenderFrameHost* frame,
    bool capturing) {
  // Device startup is asynchronous and may finish after the window closes.
  if (capturing && contents_->GetVisibility() == content::Visibility::HIDDEN) {
    StopMicrophone();
  }
}

void MdrMatrixWindow::StopMicrophone() {
  if (microphone_prompt_) {
    microphone_prompt_->Close();
  }
  MediaCaptureDevicesDispatcher::GetInstance()
      ->GetMediaStreamCaptureIndicator()
      ->StopMediaCapturing(contents_.get(),
                           MediaStreamCaptureIndicator::kUserMedia);
}

void MdrMatrixWindow::PrimaryMainFrameRenderProcessGone(
    base::TerminationStatus status) {
  StopMicrophone();
  // Retry one crash automatically. Repeated failures wait for explicit reopen.
  if (!last_recovery_.is_null() &&
      base::TimeTicks::Now() - last_recovery_ < base::Minutes(1)) {
    return;
  }
  base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(
      FROM_HERE, base::BindOnce(&MdrMatrixWindow::RecoverIfCrashed,
                                weak_factory_.GetWeakPtr()),
      base::Seconds(2));
}

void MdrMatrixWindow::RecoverIfCrashed() {
  if (contents_->IsCrashed() && !contents_->IsLoading() &&
      !contents_->GetBrowserContext()->ShutdownStarted()) {
    last_recovery_ = base::TimeTicks::Now();
    LoadClient();
  }
}

void MdrMatrixWindow::OpenLink(const GURL& url, bool user_gesture) {
  // Discard the opener and never navigate the credential-bearing window away.
  if (!user_gesture || !url.SchemeIsHTTPOrHTTPS() || url.has_username() ||
      url.has_password()) {
    return;
  }
  Profile* profile = Profile::FromBrowserContext(contents_->GetBrowserContext());
  if (auto* collection = ProfileBrowserCollection::GetForProfile(profile)) {
    if (auto* browser = collection->FindTabbedBrowser(false)) {
      chrome::AddTabAt(browser, url, -1, true);
    }
  }
}

content::WebContents* MdrMatrixWindow::OpenURLFromTab(
    content::WebContents* source,
    const content::OpenURLParams& params,
    base::OnceCallback<void(content::NavigationHandle&)> callback) {
  OpenLink(params.url, params.user_gesture);
  return nullptr;
}

content::WebContents* MdrMatrixWindow::AddNewContents(
    content::WebContents* source,
    std::unique_ptr<content::WebContents> new_contents,
    const GURL& target_url,
    WindowOpenDisposition disposition,
    const blink::mojom::WindowFeatures& features,
    bool user_gesture,
    bool* was_blocked) {
  if (was_blocked) {
    *was_blocked = true;
  }
  OpenLink(target_url, user_gesture);
  return nullptr;
}

}  // namespace mdr
