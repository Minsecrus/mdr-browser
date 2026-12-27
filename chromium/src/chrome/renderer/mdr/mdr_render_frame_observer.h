// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_RENDERER_MDR_MDR_RENDER_FRAME_OBSERVER_H_
#define CHROME_RENDERER_MDR_MDR_RENDER_FRAME_OBSERVER_H_

#include <cstdint>
#include <string>
#include <string_view>

#include "base/containers/flat_set.h"
#include "base/memory/weak_ptr.h"
#include "chrome/common/mdr/mdr_frame.mojom.h"
#include "content/public/renderer/render_frame_observer.h"
#include "mojo/public/cpp/bindings/associated_receiver_set.h"
#include "mojo/public/cpp/bindings/pending_associated_receiver.h"
#include "mojo/public/cpp/bindings/remote.h"

namespace content {
class RenderFrame;
}

namespace mdr {

// Per-RenderFrame observer managing MDR Browser's renderer-side Mojo channel,
// Blink engine hooks (Time Dilation, God Mode visibility spoof, Unrestricted
// Document PiP), zero-flicker CSS/UserScript injection, tiered lazy page-agent
// module loading, and the page-agent host bridge.
class MdrRenderFrameObserver : public content::RenderFrameObserver,
                               public mojom::MdrRenderFrame {
 public:
  static MdrRenderFrameObserver* FromRenderFrame(
      content::RenderFrame* render_frame);
  static MdrRenderFrameObserver* FromObserverId(int32_t observer_id);

  // Maps an interactive action name to its owning lazy module name
  // ("reading", "uiux", "advanced", "page-tools"), or empty string for
  // core-only actions.
  static std::string_view ModuleForAction(std::string_view action);

  // Returns true if |payload| requires the micro core stub at document-end.
  // When false, zero isolated V8 context is created for ordinary page loads.
  static bool ShouldEagerlyInjectPageAgent(
      const mojom::MdrDomainPayload& payload);

  explicit MdrRenderFrameObserver(content::RenderFrame* render_frame);
  MdrRenderFrameObserver(const MdrRenderFrameObserver&) = delete;
  MdrRenderFrameObserver& operator=(const MdrRenderFrameObserver&) = delete;
  ~MdrRenderFrameObserver() override;

  int32_t observer_id() const { return observer_id_; }

  // Invoked from ChromeContentRendererClient::RunScriptsAtDocumentStart/End/Idle.
  void OnRunScriptsAtDocumentStart();
  void OnRunScriptsAtDocumentEnd();
  void OnRunScriptsAtDocumentIdle();

  // Invoked by V8 isolated-world native callback window.__mdrNativeSend.
  void HandleBridgeMessage(const std::string& type,
                           const std::string& payload_json,
                           int callback_id);

  // content::RenderFrameObserver:
  void OnDestruct() override;
  void DidCommitProvisionalLoad(ui::PageTransition transition) override;

  // mojom::MdrRenderFrame:
  void BindHost(mojo::PendingRemote<mojom::MdrRenderFrameHost> host) override;
  void ApplyDomainPayload(mojom::MdrDomainPayloadPtr payload) override;
  void SetTimeDilation(double factor) override;
  void SetGodModeVisibilitySpoof(bool enabled) override;
  void ExecuteAction(const std::string& action,
                     const std::string& payload_json) override;
  void ExecuteActionWithModule(const std::string& action,
                               const std::string& payload_json,
                               const std::string& module_name,
                               const std::string& module_js) override;
  void TearOffElement(const std::string& selector) override;
  void ExtractPageText(ExtractPageTextCallback callback) override;
  void TriggerPhysicsDestruction() override;

 private:
  void BindMdrRenderFrame(
      mojo::PendingAssociatedReceiver<mojom::MdrRenderFrame> receiver);
  void ResetDocumentAgentState();
  void EnsureModuleAndDispatch(uint64_t generation,
                               const std::string& action,
                               const std::string& payload_json,
                               const std::string& module_name,
                               const std::string& module_js);
  void OnCoreModuleLoadedForBoot(uint64_t generation,
                                 const std::string& core_js);
  void OnCoreModuleLoadedForAction(uint64_t generation,
                                   const std::string& action,
                                   const std::string& payload_json,
                                   const std::string& module_name,
                                   const std::string& module_js,
                                   const std::string& core_js);
  void OnLazyModuleLoadedForAction(uint64_t generation,
                                   const std::string& module_name,
                                   const std::string& action,
                                   const std::string& payload_json,
                                   const std::string& module_js);
  void OnLazyModuleLoadedForBridge(uint64_t generation,
                                   const std::string& module_name,
                                   int callback_id,
                                   const std::string& module_js);

  const int32_t observer_id_;
  mojom::MdrDomainPayloadPtr domain_payload_;
  bool page_agent_injected_ = false;
  uint64_t document_generation_ = 0;
  base::flat_set<std::string> loaded_modules_;
  mojo::AssociatedReceiverSet<mojom::MdrRenderFrame> receivers_;
  mojo::Remote<mojom::MdrRenderFrameHost> host_remote_;
  base::WeakPtrFactory<MdrRenderFrameObserver> weak_ptr_factory_{this};
};

}  // namespace mdr

#endif  // CHROME_RENDERER_MDR_MDR_RENDER_FRAME_OBSERVER_H_
