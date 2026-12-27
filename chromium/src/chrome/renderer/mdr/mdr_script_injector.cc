// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/renderer/mdr/mdr_script_injector.h"

#include <string>
#include <utility>

#include "base/json/json_writer.h"
#include "base/strings/string_number_conversions.h"
#include "base/values.h"
#include "chrome/common/chrome_isolated_world_ids.h"
#include "chrome/renderer/mdr/mdr_render_frame_observer.h"
#include "content/public/renderer/render_frame.h"
#include "third_party/blink/public/platform/scheduler/web_agent_group_scheduler.h"
#include "third_party/blink/public/platform/web_string.h"
#include "third_party/blink/public/web/web_document.h"
#include "third_party/blink/public/web/web_local_frame.h"
#include "third_party/blink/public/web/web_script_source.h"
#include "url/gurl.h"
#include "v8/include/v8-context.h"
#include "v8/include/v8-function-callback.h"
#include "v8/include/v8-function.h"
#include "v8/include/v8-isolate.h"
#include "v8/include/v8-json.h"
#include "v8/include/v8-local-handle.h"
#include "v8/include/v8-object.h"
#include "v8/include/v8-primitive.h"
#include "v8/include/v8-template.h"

namespace mdr {

namespace {

std::string V8ToUtf8(v8::Isolate* isolate, v8::Local<v8::Value> value) {
  if (value.IsEmpty() || value->IsNullOrUndefined()) {
    return {};
  }
  v8::String::Utf8Value utf8(isolate, value);
  return *utf8 ? std::string(*utf8, utf8.length()) : std::string();
}

void NativeHostSendCallback(const v8::FunctionCallbackInfo<v8::Value>& info) {
  v8::Isolate* isolate = info.GetIsolate();
  if (info.Length() < 1 || info.Data().IsEmpty() || !info.Data()->IsValue()) {
    return;
  }
  v8::Local<v8::Value> data_val = info.Data().As<v8::Value>();
  if (!data_val->IsInt32()) {
    return;
  }
  const int32_t observer_id = data_val.As<v8::Int32>()->Value();
  MdrRenderFrameObserver* observer =
      MdrRenderFrameObserver::FromObserverId(observer_id);
  if (!observer) {
    return;
  }

  const std::string type = V8ToUtf8(isolate, info[0]);
  std::string payload_json = "{}";
  if (info.Length() >= 2 && !info[1]->IsNullOrUndefined()) {
    if (info[1]->IsString()) {
      payload_json = V8ToUtf8(isolate, info[1]);
    } else {
      v8::Local<v8::Context> ctx = isolate->GetCurrentContext();
      v8::Local<v8::String> json_str;
      if (v8::JSON::Stringify(ctx, info[1]).ToLocal(&json_str)) {
        payload_json = V8ToUtf8(isolate, json_str);
      }
    }
  }
  int callback_id = 0;
  if (info.Length() >= 3 && info[2]->IsInt32()) {
    callback_id = info[2].As<v8::Int32>()->Value();
  }

  observer->HandleBridgeMessage(type, payload_json, callback_id);
}

// JS helper prelude installed once inside the MDR isolated world. Exposes:
// - window.__mdrHost.send(type, payload)
// - window.__mdrHost.request(type, payload) -> Promise
// - window.__mdrHostResolve(cbId, resultJson)
// - window.__mdrCreateGmApi(scriptId, scriptName) -> { GM_addStyle,
//   GM_xmlhttpRequest, GM_getValue, GM_setValue, GM_registerMenuCommand,
//   GM_info }
constexpr char kMdrIsolatedBridgePrelude[] = R"JS(
(() => {
  if (window.__mdrBridgeReady) return;
  window.__mdrBridgeReady = true;
  const pending = new Map();
  let seq = 1;
  const nativeSend = window.__mdrNativeSend;
  window.__mdrHostResolve = (id, jsonStr) => {
    const fn = pending.get(id);
    if (!fn) return;
    pending.delete(id);
    try { fn(JSON.parse(jsonStr)); } catch { fn(jsonStr); }
  };
  window.__mdrHost = {
    send(type, payload) {
      if (typeof nativeSend === 'function') {
        nativeSend(String(type), payload === undefined ? '{}' : JSON.stringify(payload), 0);
      }
    },
    request(type, payload) {
      return new Promise((resolve) => {
        if (typeof nativeSend !== 'function') {
          resolve(null);
          return;
        }
        const id = seq++;
        pending.set(id, resolve);
        nativeSend(String(type), payload === undefined ? '{}' : JSON.stringify(payload), id);
      });
    },
  };
  window.__mdrMenuCommands = [];
  window.__mdrCreateGmApi = (scriptId, scriptName, initialValuesJson) => {
    const __kv = Object.create(null);
    if (typeof initialValuesJson === 'string' && initialValuesJson.length > 0) {
      try {
        const parsed = JSON.parse(initialValuesJson);
        if (parsed && typeof parsed === 'object') {
          for (const k of Object.keys(parsed)) {
            __kv[k] = parsed[k];
          }
        }
      } catch {}
    }
    const decodeVal = (raw) => {
      if (typeof raw !== 'string') return raw;
      try { return JSON.parse(raw); } catch { return raw; }
    };
    const encodeVal = (value) => {
      if (value === undefined) return 'null';
      return typeof value === 'string' ? value : JSON.stringify(value);
    };
    const GM_addStyle = (css) => {
      const style = document.createElement('style');
      style.setAttribute('data-mdr-gm', scriptId);
      style.textContent = String(css || '');
      (document.head || document.documentElement).appendChild(style);
      return style;
    };
    const GM_getValue = (key, defaultValue) => {
      const k = String(key);
      if (!Object.prototype.hasOwnProperty.call(__kv, k)) {
        return defaultValue;
      }
      return decodeVal(__kv[k]);
    };
    const GM_setValue = (key, value) => {
      const k = String(key);
      const encoded = encodeVal(value);
      __kv[k] = encoded;
      window.__mdrHost.send('gmSetValue', { scriptId, key: k, value: encoded });
    };
    const GM_deleteValue = (key) => {
      const k = String(key);
      delete __kv[k];
      window.__mdrHost.send('gmSetValue', { scriptId, key: k, value: '' });
    };
    const GM_listValues = () => Object.keys(__kv);
    const GM_getValueAsync = async (key, defaultValue) => {
      const k = String(key);
      if (Object.prototype.hasOwnProperty.call(__kv, k)) {
        return decodeVal(__kv[k]);
      }
      const res = await window.__mdrHost.request('gmGetValue', { scriptId, key: k });
      if (!res || res.found === false || res.value === undefined || res.value === null) {
        return defaultValue;
      }
      __kv[k] = res.value;
      return decodeVal(res.value);
    };
    const GM_setValueAsync = async (key, value) => {
      GM_setValue(key, value);
    };
    const GM_xmlhttpRequest = (details) => {
      const req = {
        method: details?.method || 'GET',
        url: details?.url || '',
        headers: details?.headers || {},
        body: details?.data ? String(details.data) : '',
        timeoutMs: details?.timeout || 30000,
      };
      window.__mdrHost.request('gmXhr', req).then((resp) => {
        if (!resp || resp.error) {
          if (typeof details?.onerror === 'function') details.onerror(resp || { error: 'failed' });
          return;
        }
        const evt = {
          status: resp.status || 0,
          statusText: resp.statusText || '',
          responseText: resp.responseText || '',
          response: resp.responseText || '',
          finalUrl: resp.finalUrl || req.url,
          responseHeaders: resp.responseHeaders || '',
        };
        if (typeof details?.onload === 'function') details.onload(evt);
        if (typeof details?.onloadend === 'function') details.onloadend(evt);
      });
      return { abort() {} };
    };
    const GM_registerMenuCommand = (caption, onClick) => {
      window.__mdrMenuCommands.push({ scriptId, scriptName, caption, onClick });
      return window.__mdrMenuCommands.length;
    };
    const GM_info = {
      script: { id: scriptId, name: scriptName },
      scriptHandler: 'MDR Browser',
      version: '1.0.0',
    };
    return {
      GM_addStyle,
      GM_getValue,
      GM_setValue,
      GM_deleteValue,
      GM_listValues,
      GM_xmlhttpRequest,
      GM_registerMenuCommand,
      GM_info,
      GM: {
        addStyle: GM_addStyle,
        getValue: GM_getValueAsync,
        setValue: GM_setValueAsync,
        deleteValue: async (key) => { GM_deleteValue(key); },
        listValues: async () => GM_listValues(),
        xmlHttpRequest: GM_xmlhttpRequest,
        registerMenuCommand: GM_registerMenuCommand,
        info: GM_info,
      },
    };
  };
})();
)JS";

std::string QuoteJsonString(std::string_view str) {
  return base::WriteJson(base::Value(str)).value_or("\"\"");
}

}  // namespace

// static
void MdrScriptInjector::EnsureIsolatedWorldBridge(
    content::RenderFrame* render_frame) {
  if (!render_frame) {
    return;
  }
  blink::WebLocalFrame* web_frame = render_frame->GetWebFrame();
  if (!web_frame || !web_frame->GetAgentGroupScheduler()) {
    return;
  }

  v8::Isolate* isolate = web_frame->GetAgentGroupScheduler()->Isolate();
  if (!isolate) {
    return;
  }
  v8::HandleScope handle_scope(isolate);
  v8::Local<v8::Context> context = web_frame->GetScriptContextFromWorldId(
      isolate, ISOLATED_WORLD_ID_CHROME_INTERNAL);
  if (context.IsEmpty()) {
    return;
  }

  v8::Context::Scope context_scope(context);
  v8::Local<v8::Object> global = context->Global();
  v8::Local<v8::String> key =
      v8::String::NewFromUtf8Literal(isolate, "__mdrNativeSend");

  bool has_native = false;
  MdrRenderFrameObserver* observer =
      MdrRenderFrameObserver::FromRenderFrame(render_frame);
  if (observer && global->HasOwnProperty(context, key).To(&has_native) &&
      !has_native) {
    v8::Local<v8::Function> fn;
    if (v8::FunctionTemplate::New(
            isolate, &NativeHostSendCallback,
            v8::Integer::New(isolate, observer->observer_id()))
            ->GetFunction(context)
            .ToLocal(&fn)) {
      global->Set(context, key, fn).Check();
    }
  }

  web_frame->ExecuteScriptInIsolatedWorld(
      ISOLATED_WORLD_ID_CHROME_INTERNAL,
      blink::WebScriptSource(
          blink::WebString::FromUtf8(kMdrIsolatedBridgePrelude)),
      blink::BackForwardCacheAware::kAllow);
}

// static
void MdrScriptInjector::InjectDocumentStartStyles(
    content::RenderFrame* render_frame,
    const mojom::MdrDomainPayload& payload) {
  if (!render_frame) {
    return;
  }
  blink::WebLocalFrame* web_frame = render_frame->GetWebFrame();
  if (!web_frame) {
    return;
  }

  std::string combined_css;
  for (const auto& patch : payload.patches) {
    if (!patch) {
      continue;
    }
    if (patch->kind == "css" && !patch->payload.empty()) {
      combined_css.append(patch->payload).append("\n");
    } else if (patch->kind == "hide") {
      const std::string& sel =
          !patch->selector.empty() ? patch->selector : patch->payload;
      if (!sel.empty()) {
        combined_css.append(sel)
            .append(" { display: none !important; visibility: hidden !important; }\n");
      }
    }
  }

  if (payload.god_mode) {
    combined_css.append(
        "* { -webkit-user-select: text !important; user-select: text !important; }\n");
  }

  if (!combined_css.empty()) {
    web_frame->GetDocument().InsertStyleSheet(
        blink::WebString::FromUtf8(combined_css));
  }
}

// static
void MdrScriptInjector::RunUserScriptsForStage(
    content::RenderFrame* render_frame,
    const mojom::MdrDomainPayload& payload,
    std::string_view stage) {
  if (!render_frame || payload.scripts.empty()) {
    return;
  }
  blink::WebLocalFrame* web_frame = render_frame->GetWebFrame();
  if (!web_frame) {
    return;
  }

  bool ensured_bridge = false;
  for (const auto& script : payload.scripts) {
    if (!script || script->code.empty()) {
      continue;
    }
    const std::string_view run_at =
        script->run_at.empty() ? std::string_view("document-end")
                               : std::string_view(script->run_at);
    if (run_at != stage) {
      continue;
    }

    if (script->main_world) {
      const std::string wrapped =
          "(function(){\n" + script->code + "\n})();";
      web_frame->ExecuteScript(
          blink::WebScriptSource(blink::WebString::FromUtf8(wrapped)));
    } else {
      if (!ensured_bridge) {
        EnsureIsolatedWorldBridge(render_frame);
        ensured_bridge = true;
      }
      const std::string wrapped =
          "(function(){\n"
          "const __gm = window.__mdrCreateGmApi(" +
          QuoteJsonString(script->id) + "," + QuoteJsonString(script->name) +
          "," +
          QuoteJsonString(script->values_json.empty() ? "{}"
                                                      : script->values_json) +
          ");\n"
          "const { GM_addStyle, GM_getValue, GM_setValue, GM_deleteValue, "
          "GM_listValues, GM_xmlhttpRequest, GM_registerMenuCommand, GM_info, "
          "GM } = __gm;\n"
          "const unsafeWindow = window;\n"
          "try {\n" +
          script->code +
          "\n} catch (e) { console.error('[MDR UserScript]', " +
          QuoteJsonString(script->name) + ", e); }\n"
          "})();";
      web_frame->ExecuteScriptInIsolatedWorld(
          ISOLATED_WORLD_ID_CHROME_INTERNAL,
          blink::WebScriptSource(blink::WebString::FromUtf8(wrapped)),
          blink::BackForwardCacheAware::kAllow);
    }
  }
}

// static
bool MdrScriptInjector::InjectPageAgent(
    content::RenderFrame* render_frame,
    const mojom::MdrDomainPayload* payload,
    std::string_view override_core_js) {
  if (!render_frame) {
    return false;
  }
  const std::string_view core_js =
      !override_core_js.empty()
          ? override_core_js
          : (payload ? std::string_view(payload->page_agent_js)
                     : std::string_view());
  if (core_js.empty()) {
    return false;
  }
  blink::WebLocalFrame* web_frame = render_frame->GetWebFrame();
  if (!web_frame) {
    return false;
  }

  EnsureIsolatedWorldBridge(render_frame);

  // Inject runtime config + DOM patches for the micro core stub.
  base::DictValue cfg;
  if (payload) {
    cfg.Set("timeDilation", payload->time_dilation);
    cfg.Set("godMode", payload->god_mode);
    cfg.Set("autoReader", payload->auto_reader);
    cfg.Set("videoRate", payload->video_rate);
    cfg.Set("blockAutoplay", payload->block_autoplay);
    cfg.Set("vimEnabled", payload->vim_enabled);
    cfg.Set("gesturesEnabled", payload->gestures_enabled);
    cfg.Set("superDragEnabled", payload->super_drag_enabled);
    cfg.Set("miniMenuEnabled", payload->mini_menu_enabled);
    cfg.Set("dwellIndexEnabled", payload->dwell_index_enabled);
    cfg.Set("videoGesturesEnabled", payload->video_gestures_enabled);

    base::ListValue dom_patches;
    for (const auto& p : payload->patches) {
      if (p && p->kind == "dom") {
        base::DictValue pd;
        pd.Set("id", p->id);
        pd.Set("selector", p->selector);
        pd.Set("payload", p->payload);
        dom_patches.Append(std::move(pd));
      }
    }
    cfg.Set("domPatches", std::move(dom_patches));
  } else {
    cfg.Set("timeDilation", 1.0);
    cfg.Set("godMode", false);
    cfg.Set("autoReader", false);
    cfg.Set("videoRate", 1.0);
    cfg.Set("blockAutoplay", false);
    cfg.Set("vimEnabled", false);
    cfg.Set("gesturesEnabled", false);
    cfg.Set("superDragEnabled", false);
    cfg.Set("miniMenuEnabled", false);
    cfg.Set("dwellIndexEnabled", false);
    cfg.Set("videoGesturesEnabled", false);
    cfg.Set("domPatches", base::ListValue());
  }

  const std::string cfg_script =
      "window.__mdrConfig = " + base::WriteJson(cfg).value_or("{}") + ";";
  web_frame->ExecuteScriptInIsolatedWorld(
      ISOLATED_WORLD_ID_CHROME_INTERNAL,
      blink::WebScriptSource(blink::WebString::FromUtf8(cfg_script)),
      blink::BackForwardCacheAware::kAllow);

  web_frame->ExecuteScriptInIsolatedWorld(
      ISOLATED_WORLD_ID_CHROME_INTERNAL,
      blink::WebScriptSource(blink::WebString::FromUtf8(core_js)),
      blink::BackForwardCacheAware::kAllow);
  return true;
}

// static
bool MdrScriptInjector::InjectAgentModule(content::RenderFrame* render_frame,
                                          std::string_view /*module_name*/,
                                          std::string_view module_js) {
  if (!render_frame || module_js.empty()) {
    return false;
  }
  blink::WebLocalFrame* web_frame = render_frame->GetWebFrame();
  if (!web_frame) {
    return false;
  }
  EnsureIsolatedWorldBridge(render_frame);
  web_frame->ExecuteScriptInIsolatedWorld(
      ISOLATED_WORLD_ID_CHROME_INTERNAL,
      blink::WebScriptSource(blink::WebString::FromUtf8(module_js)),
      blink::BackForwardCacheAware::kAllow);
  return true;
}

// static
void MdrScriptInjector::DispatchAction(content::RenderFrame* render_frame,
                                       const std::string& action,
                                       const std::string& payload_json) {
  if (!render_frame) {
    return;
  }
  blink::WebLocalFrame* web_frame = render_frame->GetWebFrame();
  if (!web_frame) {
    return;
  }
  EnsureIsolatedWorldBridge(render_frame);
  const std::string js =
      "(() => { if (typeof window.__mdrDispatch === 'function') { "
      "let payload = {}; try { payload = JSON.parse(" +
      QuoteJsonString(payload_json.empty() ? "{}" : payload_json) +
      "); } catch {} window.__mdrDispatch(" + QuoteJsonString(action) +
      ", payload); } })();";
  web_frame->ExecuteScriptInIsolatedWorld(
      ISOLATED_WORLD_ID_CHROME_INTERNAL,
      blink::WebScriptSource(blink::WebString::FromUtf8(js)),
      blink::BackForwardCacheAware::kAllow);
}

// static
void MdrScriptInjector::ResolveHostCallback(content::RenderFrame* render_frame,
                                            int callback_id,
                                            const std::string& result_json) {
  if (!render_frame || callback_id <= 0) {
    return;
  }
  blink::WebLocalFrame* web_frame = render_frame->GetWebFrame();
  if (!web_frame) {
    return;
  }
  const std::string js =
      "(() => { if (typeof window.__mdrHostResolve === 'function') { "
      "window.__mdrHostResolve(" +
      base::NumberToString(callback_id) + ", " + QuoteJsonString(result_json) +
      "); } })();";
  web_frame->ExecuteScriptInIsolatedWorld(
      ISOLATED_WORLD_ID_CHROME_INTERNAL,
      blink::WebScriptSource(blink::WebString::FromUtf8(js)),
      blink::BackForwardCacheAware::kAllow);
}

// static
void MdrScriptInjector::ExtractPageText(content::RenderFrame* render_frame,
                                        std::string* out_title,
                                        std::string* out_text,
                                        std::string* out_url) {
  if (!render_frame) {
    return;
  }
  blink::WebLocalFrame* web_frame = render_frame->GetWebFrame();
  if (!web_frame) {
    return;
  }
  blink::WebDocument doc = web_frame->GetDocument();
  *out_title = doc.Title().Utf8();
  *out_url = GURL(doc.Url()).spec();

  v8::Isolate* isolate =
      web_frame->GetAgentGroupScheduler()
          ? web_frame->GetAgentGroupScheduler()->Isolate()
          : nullptr;
  if (!isolate) {
    return;
  }
  v8::HandleScope scope(isolate);
  v8::Local<v8::Value> val =
      web_frame->ExecuteScriptInIsolatedWorldAndReturnValue(
          ISOLATED_WORLD_ID_CHROME_INTERNAL,
          blink::WebScriptSource(blink::WebString::FromUtf8(
              "(() => (document.body ? document.body.innerText : "
              "'').replace(/\\s+/g, ' ').trim().slice(0, 16384))()")),
          blink::BackForwardCacheAware::kAllow);
  *out_text = V8ToUtf8(isolate, val);
}

}  // namespace mdr
