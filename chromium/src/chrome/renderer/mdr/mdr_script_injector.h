// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_RENDERER_MDR_MDR_SCRIPT_INJECTOR_H_
#define CHROME_RENDERER_MDR_MDR_SCRIPT_INJECTOR_H_

#include <string>
#include <string_view>

#include "chrome/common/mdr/mdr_frame.mojom.h"

namespace content {
class RenderFrame;
}

namespace mdr {

// Handles zero-flicker CSS insertion, V8 isolated-world host bridge installation
// (window.__mdrHost + GM_* UserScript APIs), mdr-page-agent.js execution, and
// Browser -> Page command dispatch (window.__mdrDispatch).
class MdrScriptInjector {
 public:
  // Installs window.__mdrHost (send / gmXhr / gmGetValue / gmSetValue) and the
  // GM_* helper prelude into ISOLATED_WORLD_ID_CHROME_INTERNAL for |frame|.
  static void EnsureIsolatedWorldBridge(content::RenderFrame* render_frame);

  // Inserts all enabled Writable Web CSS and Distraction Control hide rules
  // directly via WebDocument::InsertStyleSheet (zero-flicker at document-start).
  static void InjectDocumentStartStyles(
      content::RenderFrame* render_frame,
      const mojom::MdrDomainPayload& payload);

  // Runs matching UserScripts scheduled for |stage| ("document-start",
  // "document-end", or "document-idle").
  static void RunUserScriptsForStage(content::RenderFrame* render_frame,
                                     const mojom::MdrDomainPayload& payload,
                                     std::string_view stage);

  // Injects window.__mdrConfig + micro core stub into the isolated world.
  // |payload| may be null when triggered on demand without a domain payload.
  // If |override_core_js| is non-empty, executes it instead of
  // payload->page_agent_js. Returns true if core JS was executed.
  static bool InjectPageAgent(content::RenderFrame* render_frame,
                              const mojom::MdrDomainPayload* payload,
                              std::string_view override_core_js = {});

  // Injects a named lazy page-agent module bundle into the isolated world.
  // Returns true if non-empty module JS was executed.
  static bool InjectAgentModule(content::RenderFrame* render_frame,
                                std::string_view module_name,
                                std::string_view module_js);

  // Dispatches an action + JSON payload to window.__mdrDispatch in the isolated
  // world.
  static void DispatchAction(content::RenderFrame* render_frame,
                             const std::string& action,
                             const std::string& payload_json);

  // Invokes a pending JS callback registered on window.__mdrHostResolve(id, json)
  // after an async Mojo reply (e.g. GM_xmlhttpRequest or GM_getValue).
  static void ResolveHostCallback(content::RenderFrame* render_frame,
                                  int callback_id,
                                  const std::string& result_json);

  // Extracts clean document title, visible text (capped at 16 KB), and URL.
  static void ExtractPageText(content::RenderFrame* render_frame,
                              std::string* out_title,
                              std::string* out_text,
                              std::string* out_url);
};

}  // namespace mdr

#endif  // CHROME_RENDERER_MDR_MDR_SCRIPT_INJECTOR_H_
