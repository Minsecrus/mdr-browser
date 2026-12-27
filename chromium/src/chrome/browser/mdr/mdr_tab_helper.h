// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_MDR_TAB_HELPER_H_
#define CHROME_BROWSER_MDR_MDR_TAB_HELPER_H_

#include <string>

#include "base/callback_list.h"
#include "base/files/file_path.h"
#include "base/functional/callback.h"
#include "base/memory/weak_ptr.h"
#include "base/values.h"
#include "chrome/common/mdr/mdr_frame.mojom.h"
#include "content/public/browser/global_routing_id.h"
#include "content/public/browser/web_contents_observer.h"
#include "content/public/browser/web_contents_user_data.h"
#include "mojo/public/cpp/bindings/associated_remote.h"
#include "mojo/public/cpp/bindings/receiver_set.h"

namespace content {
class NavigationHandle;
class RenderFrameHost;
class WebContents;
}  // namespace content

namespace mdr {

class MdrCoreService;

// Per-WebContents bridge connecting MDR Browser backend services with
// renderer-side MdrRenderFrameObserver over associated Mojo interfaces.
class MdrTabHelper : public content::WebContentsObserver,
                     public content::WebContentsUserData<MdrTabHelper>,
                     public mojom::MdrRenderFrameHost {
 public:
  MdrTabHelper(const MdrTabHelper&) = delete;
  MdrTabHelper& operator=(const MdrTabHelper&) = delete;
  ~MdrTabHelper() override;

  // Pushes interactive commands to the primary main frame renderer.
  void SetTimeDilation(double factor);
  void SetGodModeVisibilitySpoof(bool enabled);
  void ExecutePageAction(const std::string& action,
                         const std::string& payload_json);
  void TearOffElement(const std::string& selector);
  void TriggerPhysicsDestruction();
  void ExtractPageText(
      base::OnceCallback<void(const std::string& title,
                              const std::string& text,
                              const std::string& url)> callback);

  double time_dilation() const { return time_dilation_; }
  bool god_mode() const { return god_mode_; }

  // content::WebContentsObserver:
  void RenderFrameCreated(content::RenderFrameHost* render_frame_host) override;
  void ReadyToCommitNavigation(
      content::NavigationHandle* navigation_handle) override;
  void DidFinishNavigation(
      content::NavigationHandle* navigation_handle) override;
  void WebContentsDestroyed() override;

  // mojom::MdrRenderFrameHost:
  void GmXmlHttpRequest(mojom::MdrGmHttpRequestPtr request,
                        GmXmlHttpRequestCallback callback) override;
  void GmGetValue(const std::string& script_id,
                  const std::string& key,
                  GmGetValueCallback callback) override;
  void GmSetValue(const std::string& script_id,
                  const std::string& key,
                  const std::string& value) override;
  void SaveDomPatch(const std::string& host_pattern,
                    const std::string& kind,
                    const std::string& selector,
                    const std::string& payload) override;
  void SaveAnnotation(const std::string& doc_url,
                      const std::string& doc_title,
                      const std::string& anchor,
                      const std::string& quote,
                      const std::string& note,
                      const std::string& color) override;
  void SaveClipping(const std::string& url,
                    const std::string& text_fragment_url,
                    const std::string& title,
                    const std::string& excerpt,
                    const std::string& note) override;
  void ReportDwellText(const std::string& url,
                       const std::string& title,
                       const std::string& snippet) override;
  void SuperDragAction(const std::string& kind,
                       const std::string& text,
                       const std::string& url,
                       const std::string& direction) override;
  void MouseGestureAction(const std::string& gesture) override;
  void OpenGlance(const GURL& url) override;
  void SendToLab(const std::string& language,
                 const std::string& code) override;
  void ReportPerfMetrics(double fps,
                         double heap_mb,
                         int32_t long_tasks) override;
  void ReportAgentResult(const std::string& kind,
                         const std::string& data_json) override;
  void SetSitePref(const std::string& pref_json) override;
  void LoadAgentModule(const std::string& module_name,
                       LoadAgentModuleCallback callback) override;

 private:
  explicit MdrTabHelper(content::WebContents* web_contents);
  friend class content::WebContentsUserData<MdrTabHelper>;

  MdrCoreService* GetCoreService() const;
  mojo::AssociatedRemote<mojom::MdrRenderFrame> GetRenderFrameRemote(
      content::RenderFrameHost* rfh);
  void PushHostChannelToFrame(content::RenderFrameHost* rfh);
  void StartPdfWatch(const base::FilePath& file_path);
  void StopPdfWatch();
  void OnCoreEvent(const std::string& channel, const base::Value& payload);
  void TriggerPdfLiveReload();

  double time_dilation_ = 1.0;
  bool god_mode_ = false;
  std::string pdf_watch_id_;
  base::FilePath watched_pdf_path_;
  base::CallbackListSubscription core_event_sub_;
  mojo::ReceiverSet<mojom::MdrRenderFrameHost, content::GlobalRenderFrameHostId>
      host_receivers_;

  base::WeakPtrFactory<MdrTabHelper> weak_ptr_factory_{this};
  WEB_CONTENTS_USER_DATA_KEY_DECL();
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_MDR_TAB_HELPER_H_
