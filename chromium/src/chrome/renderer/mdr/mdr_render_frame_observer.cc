// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/renderer/mdr/mdr_render_frame_observer.h"

#include <cmath>
#include <optional>
#include <string_view>
#include <utility>

#include "base/containers/flat_map.h"
#include "base/functional/bind.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/no_destructor.h"
#include "base/values.h"
#include "chrome/renderer/mdr/mdr_script_injector.h"
#include "content/public/renderer/render_frame.h"
#include "third_party/blink/public/common/associated_interfaces/associated_interface_registry.h"
#include "third_party/blink/public/web/web_document.h"
#include "third_party/blink/public/web/web_local_frame.h"
#include "third_party/blink/public/web/web_view.h"
#include "url/gurl.h"

namespace mdr {

namespace {

base::flat_map<int32_t, MdrRenderFrameObserver*>& GetObserverByIdMap() {
  static base::NoDestructor<base::flat_map<int32_t, MdrRenderFrameObserver*>>
      map;
  return *map;
}

base::flat_map<content::RenderFrame*, MdrRenderFrameObserver*>&
GetObserverByFrameMap() {
  static base::NoDestructor<
      base::flat_map<content::RenderFrame*, MdrRenderFrameObserver*>>
      map;
  return *map;
}

int32_t NextObserverId() {
  static int32_t next_id = 1;
  return next_id++;
}

std::string FindStr(const base::DictValue& d,
                    std::string_view key,
                    std::string_view fallback = "") {
  if (const std::string* s = d.FindString(key)) {
    return *s;
  }
  return std::string(fallback);
}

bool IsValidAgentModuleName(std::string_view name) {
  return name == "reading" || name == "uiux" || name == "advanced" ||
         name == "page-tools";
}

}  // namespace

// static
MdrRenderFrameObserver* MdrRenderFrameObserver::FromRenderFrame(
    content::RenderFrame* render_frame) {
  if (!render_frame) {
    return nullptr;
  }
  auto& map = GetObserverByFrameMap();
  auto it = map.find(render_frame);
  return it != map.end() ? it->second : nullptr;
}

// static
MdrRenderFrameObserver* MdrRenderFrameObserver::FromObserverId(
    int32_t observer_id) {
  auto& map = GetObserverByIdMap();
  auto it = map.find(observer_id);
  return it != map.end() ? it->second : nullptr;
}

// static
std::string_view MdrRenderFrameObserver::ModuleForAction(
    std::string_view action) {
  if (action == "readerView" || action == "toggleReaderView" ||
      action == "focusRuler" || action == "toggleFocusRuler" ||
      action == "translateBilingual" || action == "applyTranslations" ||
      action == "extractArticle") {
    return "reading";
  }
  if (action == "eyeDropper" || action == "eyedropper" ||
      action == "extractDesignTokens" || action == "redline" ||
      action == "toggleRedline" || action == "ruler" ||
      action == "a11yAudit" || action == "toggleA11yAudit" ||
      action == "a11y" || action == "tabOrder" || action == "toggleTabOrder" ||
      action == "focusOrder" || action == "easingEditor") {
    return "uiux";
  }
  if (action == "captureAreaPicker" || action == "tearOffPicker" ||
      action == "tearOffElement" || action == "saveSingleFile" ||
      action == "assetExtractor" || action == "physicsDestruction") {
    return "advanced";
  }
  if (action == "godMode" || action == "toggleGodMode" ||
      action == "distractionPicker" || action == "applyPatches" ||
      action == "vimHints" || action == "smartCopy" ||
      action == "smartCopyMarkdownLink" || action == "showSelectionMenu" ||
      action == "replayRecentSelection" || action == "activateCodeRunner" || action == "activateVideoGestures" ||
      action == "startGesture" || action == "startSuperDrag") {
    return "page-tools";
  }
  return {};
}

// static
bool MdrRenderFrameObserver::ShouldEagerlyInjectPageAgent(
    const mojom::MdrDomainPayload& payload) {
  if (payload.vim_enabled || payload.gestures_enabled ||
      payload.super_drag_enabled || payload.mini_menu_enabled ||
      payload.dwell_index_enabled || payload.video_gestures_enabled ||
      payload.auto_reader || payload.god_mode || payload.block_autoplay ||
      std::abs(payload.video_rate - 1.0) > 1e-6) {
    return true;
  }
  for (const auto& patch : payload.patches) {
    if (patch && patch->kind == "dom") {
      return true;
    }
  }
  return false;
}

MdrRenderFrameObserver::MdrRenderFrameObserver(
    content::RenderFrame* render_frame)
    : content::RenderFrameObserver(render_frame),
      observer_id_(NextObserverId()) {
  GetObserverByIdMap()[observer_id_] = this;
  GetObserverByFrameMap()[render_frame] = this;
  render_frame->GetAssociatedInterfaceRegistry()
      ->AddInterface<mojom::MdrRenderFrame>(
          base::BindRepeating(&MdrRenderFrameObserver::BindMdrRenderFrame,
                              base::Unretained(this)));
}

MdrRenderFrameObserver::~MdrRenderFrameObserver() {
  auto& id_map = GetObserverByIdMap();
  auto it = id_map.find(observer_id_);
  if (it != id_map.end() && it->second == this) {
    id_map.erase(it);
  }
  auto& frame_map = GetObserverByFrameMap();
  auto fit = frame_map.find(render_frame());
  if (fit != frame_map.end() && fit->second == this) {
    frame_map.erase(fit);
  }
}

void MdrRenderFrameObserver::OnDestruct() {
  delete this;
}

void MdrRenderFrameObserver::ResetDocumentAgentState() {
  page_agent_injected_ = false;
  loaded_modules_.clear();
  ++document_generation_;
}

void MdrRenderFrameObserver::DidCommitProvisionalLoad(
    ui::PageTransition /*transition*/) {
  ResetDocumentAgentState();
}

void MdrRenderFrameObserver::BindMdrRenderFrame(
    mojo::PendingAssociatedReceiver<mojom::MdrRenderFrame> receiver) {
  receivers_.Add(this, std::move(receiver));
}

void MdrRenderFrameObserver::BindHost(
    mojo::PendingRemote<mojom::MdrRenderFrameHost> host) {
  host_remote_.reset();
  host_remote_.Bind(std::move(host));
}

void MdrRenderFrameObserver::ApplyDomainPayload(
    mojom::MdrDomainPayloadPtr payload) {
  domain_payload_ = std::move(payload);
  ResetDocumentAgentState();
  if (!domain_payload_) {
    return;
  }
  if (blink::WebView* web_view = render_frame()->GetWebView()) {
    web_view->SetMdrTimeDilation(domain_payload_->time_dilation);
    web_view->SetMdrGodModeVisibilitySpoof(domain_payload_->god_mode);
  }
}

void MdrRenderFrameObserver::SetTimeDilation(double factor) {
  if (blink::WebView* web_view = render_frame()->GetWebView()) {
    web_view->SetMdrTimeDilation(factor);
  }
}

void MdrRenderFrameObserver::SetGodModeVisibilitySpoof(bool enabled) {
  if (blink::WebView* web_view = render_frame()->GetWebView()) {
    web_view->SetMdrGodModeVisibilitySpoof(enabled);
  }
}

void MdrRenderFrameObserver::ExecuteAction(const std::string& action,
                                           const std::string& payload_json) {
  ExecuteActionWithModule(action, payload_json,
                          std::string(ModuleForAction(action)), std::string());
}

void MdrRenderFrameObserver::ExecuteActionWithModule(
    const std::string& action,
    const std::string& payload_json,
    const std::string& module_name,
    const std::string& module_js) {
  const std::string effective_module =
      !module_name.empty() ? module_name : std::string(ModuleForAction(action));
  const uint64_t gen = document_generation_;

  if (!page_agent_injected_) {
    if (domain_payload_ && !domain_payload_->page_agent_js.empty()) {
      page_agent_injected_ = MdrScriptInjector::InjectPageAgent(
          render_frame(), domain_payload_.get());
    } else if (host_remote_.is_bound()) {
      host_remote_->LoadAgentModule(
          "core",
          base::BindOnce(&MdrRenderFrameObserver::OnCoreModuleLoadedForAction,
                         weak_ptr_factory_.GetWeakPtr(), gen, action,
                         payload_json, effective_module, module_js));
      return;
    }
  }

  EnsureModuleAndDispatch(gen, action, payload_json, effective_module,
                          module_js);
}

void MdrRenderFrameObserver::EnsureModuleAndDispatch(
    uint64_t generation,
    const std::string& action,
    const std::string& payload_json,
    const std::string& module_name,
    const std::string& module_js) {
  if (generation != document_generation_) {
    return;
  }

  if (!module_name.empty() && IsValidAgentModuleName(module_name) &&
      !loaded_modules_.contains(module_name)) {
    if (!module_js.empty()) {
      if (MdrScriptInjector::InjectAgentModule(render_frame(), module_name,
                                               module_js)) {
        loaded_modules_.insert(module_name);
      }
    } else if (host_remote_.is_bound()) {
      host_remote_->LoadAgentModule(
          module_name,
          base::BindOnce(&MdrRenderFrameObserver::OnLazyModuleLoadedForAction,
                         weak_ptr_factory_.GetWeakPtr(), generation,
                         module_name, action, payload_json));
      return;
    }
  }

  MdrScriptInjector::DispatchAction(render_frame(), action, payload_json);
}

void MdrRenderFrameObserver::OnCoreModuleLoadedForBoot(
    uint64_t generation,
    const std::string& core_js) {
  if (generation != document_generation_ || page_agent_injected_ ||
      core_js.empty()) {
    return;
  }
  page_agent_injected_ = MdrScriptInjector::InjectPageAgent(
      render_frame(), domain_payload_.get(), core_js);
}

void MdrRenderFrameObserver::OnCoreModuleLoadedForAction(
    uint64_t generation,
    const std::string& action,
    const std::string& payload_json,
    const std::string& module_name,
    const std::string& module_js,
    const std::string& core_js) {
  if (generation != document_generation_) {
    return;
  }
  if (!page_agent_injected_ && !core_js.empty()) {
    page_agent_injected_ = MdrScriptInjector::InjectPageAgent(
        render_frame(), domain_payload_.get(), core_js);
  }
  EnsureModuleAndDispatch(generation, action, payload_json, module_name,
                          module_js);
}

void MdrRenderFrameObserver::OnLazyModuleLoadedForAction(
    uint64_t generation,
    const std::string& module_name,
    const std::string& action,
    const std::string& payload_json,
    const std::string& module_js) {
  if (generation != document_generation_) {
    return;
  }
  if (!loaded_modules_.contains(module_name) && !module_js.empty()) {
    if (MdrScriptInjector::InjectAgentModule(render_frame(), module_name,
                                             module_js)) {
      loaded_modules_.insert(module_name);
    }
  }
  MdrScriptInjector::DispatchAction(render_frame(), action, payload_json);
}

void MdrRenderFrameObserver::OnLazyModuleLoadedForBridge(
    uint64_t generation,
    const std::string& module_name,
    int callback_id,
    const std::string& module_js) {
  if (generation != document_generation_) {
    return;
  }
  bool ok = loaded_modules_.contains(module_name);
  if (!ok && !module_js.empty()) {
    ok = MdrScriptInjector::InjectAgentModule(render_frame(), module_name,
                                              module_js);
    if (ok) {
      loaded_modules_.insert(module_name);
    }
  }
  if (callback_id > 0) {
    base::DictValue out;
    out.Set("ok", ok);
    out.Set("module", module_name);
    MdrScriptInjector::ResolveHostCallback(
        render_frame(), callback_id, base::WriteJson(out).value_or("{}"));
  }
}

void MdrRenderFrameObserver::TearOffElement(const std::string& selector) {
  if (blink::WebView* web_view = render_frame()->GetWebView()) {
    web_view->SetMdrAllowUnrestrictedDocumentPip(true);
  }
  base::DictValue payload;
  payload.Set("selector", selector);
  ExecuteAction("tearOffElement", base::WriteJson(payload).value_or("{}"));
}

void MdrRenderFrameObserver::ExtractPageText(ExtractPageTextCallback callback) {
  std::string title, text, url;
  MdrScriptInjector::ExtractPageText(render_frame(), &title, &text, &url);
  std::move(callback).Run(title, text, url);
}

void MdrRenderFrameObserver::TriggerPhysicsDestruction() {
  ExecuteAction("physicsDestruction", "{}");
}

void MdrRenderFrameObserver::OnRunScriptsAtDocumentStart() {
  if (!domain_payload_) {
    return;
  }
  MdrScriptInjector::InjectDocumentStartStyles(render_frame(), *domain_payload_);
  MdrScriptInjector::RunUserScriptsForStage(render_frame(), *domain_payload_,
                                            "document-start");
}

void MdrRenderFrameObserver::OnRunScriptsAtDocumentEnd() {
  if (!domain_payload_) {
    return;
  }
  // ADR-0002 D3: Skip isolated V8 world & page-agent injection completely when
  // all passive features and per-site auto-triggers are disabled.
  if (render_frame()->IsMainFrame() && !page_agent_injected_ &&
      ShouldEagerlyInjectPageAgent(*domain_payload_)) {
    if (!domain_payload_->page_agent_js.empty()) {
      page_agent_injected_ = MdrScriptInjector::InjectPageAgent(
          render_frame(), domain_payload_.get());
    } else if (host_remote_.is_bound()) {
      const uint64_t gen = document_generation_;
      host_remote_->LoadAgentModule(
          "core",
          base::BindOnce(&MdrRenderFrameObserver::OnCoreModuleLoadedForBoot,
                         weak_ptr_factory_.GetWeakPtr(), gen));
    }
  }
  MdrScriptInjector::RunUserScriptsForStage(render_frame(), *domain_payload_,
                                            "document-end");
}

void MdrRenderFrameObserver::OnRunScriptsAtDocumentIdle() {
  if (!domain_payload_) {
    return;
  }
  MdrScriptInjector::RunUserScriptsForStage(render_frame(), *domain_payload_,
                                            "document-idle");
}

void MdrRenderFrameObserver::HandleBridgeMessage(
    const std::string& type,
    const std::string& payload_json,
    int callback_id) {
  if (!host_remote_.is_bound()) {
    if (callback_id > 0) {
      MdrScriptInjector::ResolveHostCallback(render_frame(), callback_id,
                                             "{\"ok\":false}");
    }
    return;
  }

  base::DictValue payload;
  if (!payload_json.empty()) {
    if (auto parsed = base::JSONReader::ReadDict(
            payload_json, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
      payload = std::move(*parsed);
    }
  }

  if (type == "loadAgentModule") {
    std::string mod = FindStr(payload, "module");
    if (mod.empty()) {
      mod = std::string(ModuleForAction(FindStr(payload, "action")));
    }
    if (!IsValidAgentModuleName(mod)) {
      if (callback_id > 0) {
        MdrScriptInjector::ResolveHostCallback(render_frame(), callback_id,
                                               "{\"ok\":false}");
      }
      return;
    }
    if (loaded_modules_.contains(mod)) {
      if (callback_id > 0) {
        base::DictValue out;
        out.Set("ok", true);
        out.Set("cached", true);
        out.Set("module", mod);
        MdrScriptInjector::ResolveHostCallback(
            render_frame(), callback_id, base::WriteJson(out).value_or("{}"));
      }
      return;
    }
    const uint64_t gen = document_generation_;
    host_remote_->LoadAgentModule(
        mod,
        base::BindOnce(&MdrRenderFrameObserver::OnLazyModuleLoadedForBridge,
                       weak_ptr_factory_.GetWeakPtr(), gen, mod, callback_id));
    return;
  }

  if (type == "gmXhr") {
    auto req = mojom::MdrGmHttpRequest::New();
    req->method = FindStr(payload, "method", "GET");
    req->url = FindStr(payload, "url");
    if (const base::DictValue* h = payload.FindDict("headers")) {
      req->headers_json = base::WriteJson(*h).value_or("{}");
    }
    req->body = FindStr(payload, "body");
    req->timeout_ms = payload.FindInt("timeoutMs").value_or(30000);
    host_remote_->GmXmlHttpRequest(
        std::move(req),
        base::BindOnce(
            [](base::WeakPtr<MdrRenderFrameObserver> self, int cb_id,
               mojom::MdrGmHttpResponsePtr resp) {
              if (!self || cb_id <= 0) {
                return;
              }
              base::DictValue out;
              if (resp) {
                out.Set("status", resp->status);
                out.Set("statusText", resp->status_text);
                out.Set("responseHeaders", resp->response_headers_json);
                out.Set("responseText", resp->response_text);
                out.Set("finalUrl", resp->final_url);
                if (!resp->error.empty()) {
                  out.Set("error", resp->error);
                }
              } else {
                out.Set("error", "No response");
              }
              MdrScriptInjector::ResolveHostCallback(
                  self->render_frame(), cb_id,
                  base::WriteJson(out).value_or("{}"));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return;
  }

  if (type == "gmGetValue") {
    host_remote_->GmGetValue(
        FindStr(payload, "scriptId"), FindStr(payload, "key"),
        base::BindOnce(
            [](base::WeakPtr<MdrRenderFrameObserver> self, int cb_id,
               const std::optional<std::string>& val) {
              if (!self || cb_id <= 0) {
                return;
              }
              base::DictValue out;
              out.Set("found", val.has_value());
              if (val.has_value()) {
                out.Set("value", *val);
              }
              MdrScriptInjector::ResolveHostCallback(
                  self->render_frame(), cb_id,
                  base::WriteJson(out).value_or("{}"));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return;
  }

  if (type == "gmSetValue") {
    host_remote_->GmSetValue(FindStr(payload, "scriptId"),
                             FindStr(payload, "key"),
                             FindStr(payload, "value"));
    return;
  }

  if (type == "saveDomPatch" || type == "savePatch") {
    std::string host_pattern = FindStr(payload, "hostPattern");
    if (host_pattern.empty()) {
      host_pattern = FindStr(payload, "host");
    }
    host_remote_->SaveDomPatch(host_pattern,
                               FindStr(payload, "kind", "hide"),
                               FindStr(payload, "selector"),
                               FindStr(payload, "payload"));
    return;
  }

  if (type == "saveAnnotation" || type == "annotate") {
    host_remote_->SaveAnnotation(FindStr(payload, "docUrl"),
                                 FindStr(payload, "docTitle"),
                                 FindStr(payload, "anchor"),
                                 FindStr(payload, "quote"),
                                 FindStr(payload, "note"),
                                 FindStr(payload, "color", "yellow"));
    return;
  }

  if (type == "saveClipping" || type == "clip") {
    host_remote_->SaveClipping(FindStr(payload, "url"),
                               FindStr(payload, "textFragmentUrl"),
                               FindStr(payload, "title"),
                               FindStr(payload, "excerpt"),
                               FindStr(payload, "note"));
    return;
  }

  if (type == "reportDwellText" || type == "dwellText" ||
      type == "indexDwell") {
    host_remote_->ReportDwellText(FindStr(payload, "url"),
                                  FindStr(payload, "title"),
                                  FindStr(payload, "snippet"));
    return;
  }

  if (type == "superDrag") {
    host_remote_->SuperDragAction(FindStr(payload, "kind", "text"),
                                  FindStr(payload, "text"),
                                  FindStr(payload, "url"),
                                  FindStr(payload, "direction", "R"));
    return;
  }

  if (type == "mouseGesture") {
    host_remote_->MouseGestureAction(FindStr(payload, "gesture"));
    return;
  }

  if (type == "openGlance") {
    GURL url(FindStr(payload, "url"));
    if (url.is_valid()) {
      host_remote_->OpenGlance(url);
    }
    return;
  }

  if (type == "sendToLab") {
    host_remote_->SendToLab(FindStr(payload, "language", "javascript"),
                            FindStr(payload, "code"));
    return;
  }

  if (type == "perfMetrics") {
    host_remote_->ReportPerfMetrics(payload.FindDouble("fps").value_or(0.0),
                                    payload.FindDouble("heapMb").value_or(0.0),
                                    payload.FindInt("longTasks").value_or(0));
    return;
  }

  if (type == "agentResult") {
    const std::string kind = FindStr(payload, "kind");
    if (!kind.empty()) {
      std::string data_json = "{}";
      if (const base::Value* data = payload.Find("data")) {
        data_json = base::WriteJson(*data).value_or("{}");
      }
      host_remote_->ReportAgentResult(kind, data_json);
    }
    return;
  }

  if (type == "selectionTranslate") {
    host_remote_->ReportAgentResult(
        "selectionTranslate", base::WriteJson(payload).value_or("{}"));
    return;
  }

  if (type == "translateBatch") {
    if (callback_id <= 0) {
      host_remote_->ReportAgentResult(
          "translateBatch", payload_json.empty() ? "{}" : payload_json);
    } else {
      MdrScriptInjector::ResolveHostCallback(render_frame(), callback_id, "{}");
    }
    return;
  }

  if (type == "setSitePref") {
    host_remote_->SetSitePref(base::WriteJson(payload).value_or("{}"));
    return;
  }
}

}  // namespace mdr
