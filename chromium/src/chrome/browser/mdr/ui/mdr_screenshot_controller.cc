// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/ui/mdr_screenshot_controller.h"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <memory>
#include <optional>
#include <utility>

#include "base/base64.h"
#include "base/containers/span.h"
#include "base/files/file_path.h"
#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/memory/scoped_refptr.h"
#include "base/memory/weak_ptr.h"
#include "base/path_service.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/sequenced_task_runner.h"
#include "base/task/thread_pool.h"
#include "base/time/time.h"
#include "base/timer/timer.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/mdr_shell_delegate.h"
#include "chrome/browser/mdr/mdr_tab_helper.h"
#include "chrome/browser/mdr/ui/mdr_easy_files_bubble.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/browser_window/public/profile_browser_collection.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "chrome/common/chrome_paths.h"
#include "components/viz/common/frame_sinks/copy_output_result.h"
#include "content/public/browser/devtools_agent_host.h"
#include "content/public/browser/devtools_agent_host_client.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/render_widget_host_view.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_contents_observer.h"
#include "content/public/common/isolated_world_ids.h"
#include "third_party/skia/include/core/SkBitmap.h"
#include "third_party/skia/include/core/SkCanvas.h"
#include "third_party/skia/include/core/SkClipOp.h"
#include "third_party/skia/include/core/SkImage.h"
#include "third_party/skia/include/core/SkImageInfo.h"
#include "third_party/skia/include/core/SkPath.h"
#include "third_party/skia/include/core/SkPathBuilder.h"
#include "third_party/skia/include/core/SkSamplingOptions.h"
#include "ui/base/clipboard/clipboard_buffer.h"
#include "ui/base/clipboard/scoped_clipboard_writer.h"
#include "ui/base/page_transition_types.h"
#include "ui/gfx/codec/png_codec.h"
#include "url/gurl.h"

namespace mdr {

namespace {

base::FilePath GetCaptureDirBlocking(const std::string& subdir_name) {
  base::FilePath dir;
  if (!base::PathService::Get(chrome::DIR_DEFAULT_DOWNLOADS, &dir) ||
      dir.empty()) {
    base::PathService::Get(base::DIR_TEMP, &dir);
  }
  if (!subdir_name.empty()) {
    dir = dir.Append(base::FilePath::FromUTF8Unsafe(subdir_name));
  }
  base::CreateDirectory(dir);
  return dir;
}

base::FilePath WriteBytesBlocking(std::vector<uint8_t> bytes,
                                  const std::string& subdir,
                                  const std::string& prefix,
                                  const std::string& ext) {
  if (bytes.empty()) {
    return {};
  }
  base::FilePath dir = GetCaptureDirBlocking(subdir);
  const std::string filename =
      prefix + "-" +
      base::NumberToString(base::Time::Now().InMillisecondsSinceUnixEpoch()) +
      "." + ext;
  base::FilePath out = dir.Append(base::FilePath::FromUTF8Unsafe(filename));
  if (!base::WriteFile(out, bytes)) {
    return {};
  }
  return out;
}

void CopyPngBytesToClipboard(const std::vector<uint8_t>& png_bytes) {
  if (png_bytes.empty()) {
    return;
  }
  SkBitmap bitmap = gfx::PNGCodec::Decode(png_bytes);
  if (!bitmap.drawsNothing()) {
    ui::ScopedClipboardWriter writer(ui::ClipboardBuffer::kCopyPaste);
    writer.WriteImage(bitmap);
  }
}

// Matches ISOLATED_WORLD_ID_CHROME_INTERNAL (ISOLATED_WORLD_ID_CONTENT_END + 3)
// and stays within [ISOLATED_WORLD_ID_GLOBAL + 1, ISOLATED_WORLD_ID_MAX].
constexpr int32_t kMdrIsolatedWorldId =
    content::ISOLATED_WORLD_ID_CONTENT_END + 3;

void ShowScreenshotPageToast(content::WebContents* web_contents,
                             const std::string& message) {
  if (!web_contents) {
    return;
  }
  content::RenderFrameHost* rfh = web_contents->GetPrimaryMainFrame();
  if (!rfh || !rfh->IsRenderFrameLive() ||
      rfh->GetLifecycleState() !=
          content::RenderFrameHost::LifecycleState::kActive) {
    return;
  }
  const std::string msg_json =
      base::WriteJson(base::Value(message)).value_or("\"\"");
  const std::string js =
      std::string(R"JS(((msg) => {
  try {
    const id = 'mdr-screenshot-toast';
    let host = document.getElementById(id);
    if (!host) {
      host = document.createElement('div');
      host.id = id;
      host.setAttribute('data-mdr-agent-ui', '1');
      host.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;pointer-events:none;contain:layout style;';
      const shadow = host.attachShadow({ mode: 'open' });
      const style = document.createElement('style');
      style.textContent =
        '.pill{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);' +
        'padding:9px 16px;border-radius:999px;background:rgba(31,32,35,0.94);color:#f2f2f2;' +
        'font:500 12.5px/1.35 Inter,-apple-system,"Segoe UI","Microsoft YaHei UI",sans-serif;' +
        'box-shadow:0 6px 20px rgba(0,0,0,0.32);border:1px solid rgba(255,255,255,0.12);' +
        'max-width:82vw;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;pointer-events:none;}';
      const pill = document.createElement('div');
      pill.className = 'pill';
      shadow.appendChild(style);
      shadow.appendChild(pill);
      (document.documentElement || document.body).appendChild(host);
    }
    const pill = host.shadowRoot && host.shadowRoot.querySelector('.pill');
    if (pill) pill.textContent = String(msg || '');
    if (window.__mdrShotToastTimer) clearTimeout(window.__mdrShotToastTimer);
    window.__mdrShotToastTimer = setTimeout(() => {
      const h = document.getElementById(id);
      if (h) h.remove();
      window.__mdrShotToastTimer = 0;
    }, 2600);
  } catch {}
})()JS") +
      msg_json + ");";
  rfh->ExecuteJavaScriptInIsolatedWorld(base::UTF8ToUTF16(js),
                                        base::NullCallback(),
                                        kMdrIsolatedWorldId);
}

void OnElementSurfaceCopied(base::WeakPtr<content::WebContents> wc,
                            double x,
                            double y,
                            double w,
                            double h,
                            double vw,
                            double vh,
                            const content::CopyFromSurfaceResult& result) {
  if (!result.has_value() || result->bitmap.drawsNothing()) {
    return;
  }
  const SkBitmap& full = result->bitmap;
  if (full.width() <= 0 || full.height() <= 0 || !(vw > 0.0) || !(vh > 0.0)) {
    return;
  }

  // Derive exact physical-pixel scale directly from the captured surface
  // dimensions and CSS viewport dimensions so Windows DPI scaling and browser
  // page zoom are always pixel-exact.
  const double scale_x = static_cast<double>(full.width()) / vw;
  const double scale_y = static_cast<double>(full.height()) / vh;
  const int px =
      std::clamp(static_cast<int>(std::floor(x * scale_x)), 0, full.width() - 1);
  const int py =
      std::clamp(static_cast<int>(std::floor(y * scale_y)), 0, full.height() - 1);
  const int pr = std::clamp(
      static_cast<int>(std::ceil((x + w) * scale_x)), px + 1, full.width());
  const int pb = std::clamp(
      static_cast<int>(std::ceil((y + h) * scale_y)), py + 1, full.height());
  const int pw = pr - px;
  const int ph = pb - py;

  SkBitmap cropped;
  const SkImageInfo cropped_info = full.info().makeWH(pw, ph);
  if (!cropped.tryAllocPixels(cropped_info) ||
      !full.readPixels(cropped.pixmap(), px, py)) {
    return;
  }

  {
    ui::ScopedClipboardWriter writer(ui::ClipboardBuffer::kCopyPaste);
    writer.WriteImage(cropped);
  }

  auto encoded =
      gfx::PNGCodec::EncodeBGRASkBitmap(cropped, /*discard_transparency=*/false);
  if (!encoded.has_value()) {
    return;
  }

  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE,
      {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
       base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
      base::BindOnce(&WriteBytesBlocking, std::move(*encoded),
                     "MDR Screenshots", "mdr-element", "png"),
      base::BindOnce(
          [](base::WeakPtr<content::WebContents> target_wc, int /*width_px*/,
             int /*height_px*/, base::FilePath saved) {
            if (!saved.empty()) {
              MdrEasyFilesBubble::RecordRecentScreenshot(saved);
            }
            if (target_wc) {
              ShowScreenshotPageToast(target_wc.get(), "截图已复制到剪贴板");
            }
          },
          wc, pw, ph));
}

void OnElementRectResolved(base::WeakPtr<content::WebContents> wc,
                           base::Value result) {
  if (!wc) {
    return;
  }
  const base::DictValue* dict = result.GetIfDict();
  if (!dict || !dict->FindBool("ok").value_or(false)) {
    MdrScreenshotController::CaptureVisible(wc.get(), gfx::Rect(),
                                            base::DoNothing());
    return;
  }

  const double x = dict->FindDouble("x").value_or(0.0);
  const double y = dict->FindDouble("y").value_or(0.0);
  const double w = dict->FindDouble("width").value_or(0.0);
  const double h = dict->FindDouble("height").value_or(0.0);
  const double vw = dict->FindDouble("vw").value_or(0.0);
  const double vh = dict->FindDouble("vh").value_or(0.0);
  if (!(w >= 2.0 && h >= 2.0 && vw > 0.0 && vh > 0.0)) {
    MdrScreenshotController::CaptureVisible(wc.get(), gfx::Rect(),
                                            base::DoNothing());
    return;
  }

  content::RenderWidgetHostView* view = wc->GetRenderWidgetHostView();
  if (!view || !view->IsSurfaceAvailableForCopy()) {
    return;
  }
  view->CopyFromSurface(
      gfx::Rect(), gfx::Size(), base::Seconds(10),
      base::BindOnce(&OnElementSurfaceCopied, wc, x, y, w, h, vw, vh));
}

void CaptureElementAfterMenuDismiss(base::WeakPtr<content::WebContents> wc,
                                    int css_x,
                                    int css_y) {
  if (!wc) {
    return;
  }
  content::RenderFrameHost* rfh = wc->GetPrimaryMainFrame();
  if (!rfh || !rfh->IsRenderFrameLive() ||
      rfh->GetLifecycleState() !=
          content::RenderFrameHost::LifecycleState::kActive) {
    MdrScreenshotController::CaptureVisible(wc.get(), gfx::Rect(),
                                            base::DoNothing());
    return;
  }

  const std::string js =
      std::string(R"JS(((cx, cy) => {
  try {
    let cur = document.elementFromPoint(cx, cy);
    let ox = 0;
    let oy = 0;
    for (let depth = 0; depth < 16 && cur; depth++) {
      if (cur.shadowRoot && typeof cur.shadowRoot.elementFromPoint === 'function') {
        const inner = cur.shadowRoot.elementFromPoint(cx - ox, cy - oy);
        if (!inner || inner === cur) break;
        cur = inner;
        continue;
      }
      if (cur.tagName === 'IFRAME') {
        try {
          const doc = cur.contentDocument;
          if (doc && typeof doc.elementFromPoint === 'function') {
            const ir = cur.getBoundingClientRect();
            const inner = doc.elementFromPoint(cx - ox - ir.left, cy - oy - ir.top);
            if (inner && inner !== cur) {
              ox += ir.left;
              oy += ir.top;
              cur = inner;
              continue;
            }
          }
        } catch {}
      }
      break;
    }
    while (cur && cur.ownerDocument && cur !== cur.ownerDocument.documentElement) {
      const rr = cur.getBoundingClientRect();
      if (rr.width >= 2 && rr.height >= 2) break;
      cur = cur.parentElement || (cur.getRootNode && cur.getRootNode().host) || null;
    }
    const vw = window.innerWidth || document.documentElement.clientWidth || 1;
    const vh = window.innerHeight || document.documentElement.clientHeight || 1;
    if (!cur) return { ok: false };
    const r = cur.getBoundingClientRect();
    const x = Math.max(0, Math.min(vw, r.left + ox));
    const y = Math.max(0, Math.min(vh, r.top + oy));
    const right = Math.max(0, Math.min(vw, r.right + ox));
    const bottom = Math.max(0, Math.min(vh, r.bottom + oy));
    const w = right - x;
    const h = bottom - y;
    if (w < 2 || h < 2) return { ok: false };
    return { ok: true, x, y, width: w, height: h, vw, vh };
  } catch {
    return { ok: false };
  }
})()JS") +
      base::NumberToString(css_x) + ", " + base::NumberToString(css_y) + ");";

  rfh->ExecuteJavaScriptInIsolatedWorld(
      base::UTF8ToUTF16(js), base::BindOnce(&OnElementRectResolved, wc),
      kMdrIsolatedWorldId);
}

// Self-owning DevTools protocol client for zero-stitch full-page PNG & PDF.
class OneShotDevToolsCapture : public content::DevToolsAgentHostClient {
 public:
  static void Run(content::WebContents* wc,
                  const std::string& format,
                  const std::string& subdir,
                  const std::string& prefix,
                  bool copy_to_clipboard,
                  MdrScreenshotController::CaptureCallback callback) {
    if (!wc) {
      base::DictValue err;
      err.Set("ok", false);
      if (callback) {
        std::move(callback).Run(std::move(err));
      }
      return;
    }
    auto* job = new OneShotDevToolsCapture(wc, format, subdir, prefix,
                                           copy_to_clipboard,
                                           std::move(callback));
    job->Start();
  }

 private:
  OneShotDevToolsCapture(content::WebContents* wc,
                         std::string format,
                         std::string subdir,
                         std::string prefix,
                         bool copy_to_clipboard,
                         MdrScreenshotController::CaptureCallback callback)
      : wc_(wc->GetWeakPtr()),
        format_(format == "pdf" ? "pdf" : "png"),
        subdir_(std::move(subdir)),
        prefix_(std::move(prefix)),
        copy_to_clipboard_(copy_to_clipboard),
        callback_(std::move(callback)) {}

  ~OneShotDevToolsCapture() override {
    if (host_) {
      host_->DetachClient(this);
      host_.reset();
    }
  }

  void Start() {
    if (!wc_) {
      FinishError();
      return;
    }
    capturer_keepalive_ = wc_->IncrementCapturerCount(
        gfx::Size(), /*stay_hidden=*/true, /*stay_awake=*/true,
        /*is_activity=*/false);
    host_ = content::DevToolsAgentHost::GetOrCreateFor(wc_.get());
    if (!host_ || !host_->AttachClient(this)) {
      FinishError();
      return;
    }

    timeout_timer_.Start(FROM_HERE, base::Seconds(20),
                         base::BindOnce(&OneShotDevToolsCapture::FinishError,
                                        base::Unretained(this)));

    base::DictValue req;
    req.Set("id", 1);
    if (format_ == "pdf") {
      req.Set("method", "Page.printToPDF");
      base::DictValue p;
      p.Set("printBackground", true);
      req.Set("params", std::move(p));
    } else {
      req.Set("method", "Page.captureScreenshot");
      base::DictValue p;
      p.Set("format", "png");
      p.Set("captureBeyondViewport", true);
      p.Set("fromSurface", true);
      req.Set("params", std::move(p));
    }

    if (auto json = base::WriteJson(req)) {
      host_->DispatchProtocolMessage(this, base::as_byte_span(*json));
    } else {
      FinishError();
    }
  }

  void DispatchProtocolMessage(content::DevToolsAgentHost* /*agent_host*/,
                               base::span<const uint8_t> message) override {
    if (finished_) {
      return;
    }
    std::string_view sv(reinterpret_cast<const char*>(message.data()),
                        message.size());
    auto parsed =
        base::JSONReader::ReadDict(sv, base::JSON_PARSE_CHROMIUM_EXTENSIONS);
    if (!parsed || parsed->FindInt("id").value_or(0) != 1) {
      return;
    }
    const base::DictValue* result = parsed->FindDict("result");
    const std::string* b64 = result ? result->FindString("data") : nullptr;
    if (!b64 || b64->empty()) {
      FinishError();
      return;
    }

    std::optional<std::vector<uint8_t>> decoded = base::Base64Decode(*b64);
    if (!decoded.has_value() || decoded->empty()) {
      FinishError();
      return;
    }

    finished_ = true;
    timeout_timer_.Stop();
    capturer_keepalive_.RunAndReset();
    if (host_) {
      host_->DetachClient(this);
      host_.reset();
    }

    if (copy_to_clipboard_ && format_ == "png") {
      CopyPngBytesToClipboard(*decoded);
    }

    std::string data_url;
    if (format_ == "png" && b64->size() <= 4 * 1024 * 1024) {
      data_url = "data:image/png;base64," + *b64;
    }

    auto cb = std::move(callback_);
    const std::string fmt = format_;
    base::ThreadPool::PostTaskAndReplyWithResult(
        FROM_HERE,
        {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
         base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
        base::BindOnce(&WriteBytesBlocking, std::move(*decoded), subdir_,
                       prefix_, fmt),
        base::BindOnce(
            [](MdrScreenshotController::CaptureCallback done, std::string durl,
               std::string ext, base::FilePath saved) {
              if (!saved.empty() && ext == "png") {
                MdrEasyFilesBubble::RecordRecentScreenshot(saved);
              }
              base::DictValue out;
              out.Set("ok", !saved.empty());
              if (!saved.empty()) {
                out.Set("path", saved.AsUTF8Unsafe());
              }
              if (!durl.empty()) {
                out.Set("dataUrl", std::move(durl));
              }
              if (done) {
                std::move(done).Run(std::move(out));
              }
            },
            std::move(cb), std::move(data_url), fmt));

    delete this;
  }

  void AgentHostClosed(content::DevToolsAgentHost* /*agent_host*/) override {
    host_.reset();
    if (!finished_) {
      FinishError();
    }
  }

  void FinishError() {
    if (finished_) {
      return;
    }
    finished_ = true;
    timeout_timer_.Stop();
    capturer_keepalive_.RunAndReset();
    auto cb = std::move(callback_);
    delete this;
    if (cb) {
      base::DictValue out;
      out.Set("ok", false);
      std::move(cb).Run(std::move(out));
    }
  }

  base::WeakPtr<content::WebContents> wc_;
  std::string format_;
  std::string subdir_;
  std::string prefix_;
  bool copy_to_clipboard_ = true;
  MdrScreenshotController::CaptureCallback callback_;
  scoped_refptr<content::DevToolsAgentHost> host_;
  base::ScopedClosureRunner capturer_keepalive_;
  base::OneShotTimer timeout_timer_;
  bool finished_ = false;
};

// Self-owning sequential batch runner for All Tabs or URL List captures.
class BatchCaptureJob : public content::WebContentsObserver {
 public:
  static void RunTabs(std::vector<base::WeakPtr<content::WebContents>> tabs,
                      const std::string& format,
                      MdrScreenshotController::CaptureCallback callback) {
    auto* job = new BatchCaptureJob(nullptr, std::move(tabs), {}, format,
                                    std::move(callback));
    job->RunNext();
  }

  static void RunUrls(Profile* profile,
                      std::vector<std::string> urls,
                      const std::string& format,
                      MdrScreenshotController::CaptureCallback callback) {
    auto* job = new BatchCaptureJob(profile, {}, std::move(urls), format,
                                    std::move(callback));
    job->RunNext();
  }

 private:
  BatchCaptureJob(Profile* profile,
                  std::vector<base::WeakPtr<content::WebContents>> tabs,
                  std::vector<std::string> urls,
                  std::string format,
                  MdrScreenshotController::CaptureCallback callback)
      : profile_(profile),
        tabs_(std::move(tabs)),
        urls_(std::move(urls)),
        format_(format == "pdf" ? "pdf" : "png"),
        subdir_("mdr-batch-" +
                base::NumberToString(
                    base::Time::Now().InMillisecondsSinceUnixEpoch())),
        callback_(std::move(callback)) {}

  ~BatchCaptureJob() override {
    Observe(nullptr);
    offscreen_wc_.reset();
  }

  void RunNext() {
    if (!tabs_.empty()) {
      while (index_ < tabs_.size() && !tabs_[index_]) {
        ++index_;
      }
      if (index_ >= tabs_.size()) {
        Finish();
        return;
      }
      const size_t cur = index_++;
      OneShotDevToolsCapture::Run(
          tabs_[cur].get(), format_, subdir_,
          "tab-" + base::NumberToString(cur + 1), /*copy_to_clipboard=*/false,
          base::BindOnce(&BatchCaptureJob::OnItemCaptured,
                         base::Unretained(this)));
      return;
    }

    if (index_ >= urls_.size() || !profile_) {
      Finish();
      return;
    }
    const GURL target(urls_[index_++]);
    if (!target.is_valid()) {
      RunNext();
      return;
    }

    Observe(nullptr);
    content::WebContents::CreateParams create_params(profile_);
    create_params.initially_hidden = true;
    offscreen_wc_ = content::WebContents::Create(create_params);
    Observe(offscreen_wc_.get());

    content::NavigationController::LoadURLParams params(target);
    params.transition_type = ui::PAGE_TRANSITION_TYPED;
    offscreen_wc_->GetController().LoadURLWithParams(params);

    load_timeout_.Start(FROM_HERE, base::Seconds(12),
                        base::BindOnce(&BatchCaptureJob::CaptureOffscreenNow,
                                       base::Unretained(this)));
  }

  void DidFinishLoad(content::RenderFrameHost* render_frame_host,
                     const GURL& /*validated_url*/) override {
    if (!render_frame_host || !render_frame_host->IsInPrimaryMainFrame()) {
      return;
    }
    load_timeout_.Stop();
    base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(
        FROM_HERE,
        base::BindOnce(&BatchCaptureJob::CaptureOffscreenNow,
                       weak_factory_.GetWeakPtr()),
        base::Milliseconds(300));
  }

  void CaptureOffscreenNow() {
    if (!offscreen_wc_) {
      RunNext();
      return;
    }
    OneShotDevToolsCapture::Run(
        offscreen_wc_.get(), format_, subdir_,
        "url-" + base::NumberToString(index_), /*copy_to_clipboard=*/false,
        base::BindOnce(&BatchCaptureJob::OnItemCaptured,
                       weak_factory_.GetWeakPtr()));
  }

  void OnItemCaptured(base::DictValue item_result) {
    if (const std::string* path = item_result.FindString("path");
        path && !path->empty()) {
      saved_paths_.Append(*path);
    }
    Observe(nullptr);
    offscreen_wc_.reset();
    RunNext();
  }

  void Finish() {
    base::DictValue out;
    out.Set("ok", !saved_paths_.empty());
    out.Set("count", static_cast<int>(saved_paths_.size()));
    if (!saved_paths_.empty() && saved_paths_[0].is_string()) {
      out.Set("path", saved_paths_[0].GetString());
    }
    out.Set("paths", std::move(saved_paths_));
    auto cb = std::move(callback_);
    delete this;
    if (cb) {
      std::move(cb).Run(std::move(out));
    }
  }

  raw_ptr<Profile> profile_;
  std::vector<base::WeakPtr<content::WebContents>> tabs_;
  std::vector<std::string> urls_;
  size_t index_ = 0;
  std::string format_;
  std::string subdir_;
  MdrScreenshotController::CaptureCallback callback_;
  std::unique_ptr<content::WebContents> offscreen_wc_;
  base::OneShotTimer load_timeout_;
  base::ListValue saved_paths_;
  base::WeakPtrFactory<BatchCaptureJob> weak_factory_{this};
};

}  // namespace

// static
void MdrScreenshotController::CaptureFullPage(
    content::WebContents* web_contents,
    const std::string& format,
    CaptureCallback callback) {
  OneShotDevToolsCapture::Run(web_contents, format, /*subdir=*/"", "mdr-full",
                              /*copy_to_clipboard=*/true, std::move(callback));
}

// static
void MdrScreenshotController::CaptureVisible(content::WebContents* web_contents,
                                             const gfx::Rect& crop_rect,
                                             CaptureCallback callback) {
  content::RenderWidgetHostView* view =
      web_contents ? web_contents->GetRenderWidgetHostView() : nullptr;
  if (!view || !view->IsSurfaceAvailableForCopy()) {
    base::DictValue err;
    err.Set("ok", false);
    if (callback) {
      std::move(callback).Run(std::move(err));
    }
    return;
  }

  view->CopyFromSurface(
      crop_rect, gfx::Size(), base::Seconds(10),
      base::BindOnce(
          [](CaptureCallback cb, const content::CopyFromSurfaceResult& result) {
            if (!result.has_value() || result->bitmap.drawsNothing()) {
              base::DictValue out;
              out.Set("ok", false);
              if (cb) {
                std::move(cb).Run(std::move(out));
              }
              return;
            }
            {
              ui::ScopedClipboardWriter writer(ui::ClipboardBuffer::kCopyPaste);
              writer.WriteImage(result->bitmap);
            }
            auto encoded = gfx::PNGCodec::EncodeBGRASkBitmap(
                result->bitmap, /*discard_transparency=*/false);
            if (!encoded.has_value()) {
              base::DictValue out;
              out.Set("ok", false);
              if (cb) {
                std::move(cb).Run(std::move(out));
              }
              return;
            }
            std::string data_url =
                "data:image/png;base64," + base::Base64Encode(*encoded);
            base::ThreadPool::PostTaskAndReplyWithResult(
                FROM_HERE,
                {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
                 base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
                base::BindOnce(&WriteBytesBlocking, std::move(*encoded), "",
                               "mdr-visible", "png"),
                base::BindOnce(
                    [](CaptureCallback done, std::string durl,
                       base::FilePath saved) {
                      if (!saved.empty()) {
                        MdrEasyFilesBubble::RecordRecentScreenshot(saved);
                      }
                      base::DictValue out;
                      out.Set("ok", !saved.empty());
                      if (!saved.empty()) {
                        out.Set("path", saved.AsUTF8Unsafe());
                      }
                      out.Set("dataUrl", std::move(durl));
                      if (done) {
                        std::move(done).Run(std::move(out));
                      }
                    },
                    std::move(cb), std::move(data_url)));
          },
          std::move(callback)));
}

// static
void MdrScreenshotController::CaptureElementAt(
    content::WebContents* web_contents,
    int css_x,
    int css_y,
    const std::string& /*format*/) {
  if (!web_contents) {
    return;
  }
  // Wait 120ms so the native Win32 right-click menu is completely dismissed
  // from the compositor before snapshotting the viewport surface.
  base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(
      FROM_HERE,
      base::BindOnce(&CaptureElementAfterMenuDismiss,
                     web_contents->GetWeakPtr(), css_x, css_y),
      base::Milliseconds(120));
}

void OnRegionSurfaceCopied(
    base::WeakPtr<content::WebContents> wc,
    double x,
    double y,
    double w,
    double h,
    double vw,
    double vh,
    std::vector<std::pair<double, double>> polygon_css,
    MdrScreenshotController::CaptureCallback callback,
    const content::CopyFromSurfaceResult& result) {
  auto fail = [&]() {
    if (callback) {
      base::DictValue err;
      err.Set("ok", false);
      std::move(callback).Run(std::move(err));
    }
  };
  if (!result.has_value() || result->bitmap.drawsNothing()) {
    fail();
    return;
  }
  const SkBitmap& full = result->bitmap;
  if (full.width() <= 0 || full.height() <= 0 || !(vw > 0.0) || !(vh > 0.0)) {
    fail();
    return;
  }

  const double scale_x = static_cast<double>(full.width()) / vw;
  const double scale_y = static_cast<double>(full.height()) / vh;
  const int px =
      std::clamp(static_cast<int>(std::floor(x * scale_x)), 0, full.width() - 1);
  const int py =
      std::clamp(static_cast<int>(std::floor(y * scale_y)), 0, full.height() - 1);
  const int pr = std::clamp(
      static_cast<int>(std::ceil((x + w) * scale_x)), px + 1, full.width());
  const int pb = std::clamp(
      static_cast<int>(std::ceil((y + h) * scale_y)), py + 1, full.height());
  const int pw = pr - px;
  const int ph = pb - py;
  if (pw < 2 || ph < 2) {
    fail();
    return;
  }

  const bool is_lasso = polygon_css.size() >= 3;
  SkBitmap output;
  if (is_lasso) {
    const SkImageInfo cutout_info = SkImageInfo::Make(
        pw, ph, kBGRA_8888_SkColorType, kPremul_SkAlphaType);
    if (!output.tryAllocPixels(cutout_info)) {
      fail();
      return;
    }
    output.eraseColor(SK_ColorTRANSPARENT);
    SkPathBuilder pb_path;
    for (size_t i = 0; i < polygon_css.size(); ++i) {
      const float vx = static_cast<float>(polygon_css[i].first * scale_x - px);
      const float vy = static_cast<float>(polygon_css[i].second * scale_y - py);
      if (i == 0) {
        pb_path.moveTo(vx, vy);
      } else {
        pb_path.lineTo(vx, vy);
      }
    }
    pb_path.close();
    SkCanvas canvas(output);
    canvas.clipPath(pb_path.detach(), SkClipOp::kIntersect,
                    /*doAntiAlias=*/true);
    canvas.drawImage(full.asImage(), -static_cast<SkScalar>(px),
                     -static_cast<SkScalar>(py),
                     SkSamplingOptions(SkFilterMode::kLinear));
  } else {
    const SkImageInfo cropped_info = full.info().makeWH(pw, ph);
    if (!output.tryAllocPixels(cropped_info) ||
        !full.readPixels(output.pixmap(), px, py)) {
      fail();
      return;
    }
  }

  {
    ui::ScopedClipboardWriter writer(ui::ClipboardBuffer::kCopyPaste);
    writer.WriteImage(output);
  }

  auto encoded =
      gfx::PNGCodec::EncodeBGRASkBitmap(output, /*discard_transparency=*/false);
  if (!encoded.has_value()) {
    fail();
    return;
  }

  const std::string prefix = is_lasso ? "mdr-lasso" : "mdr-region";
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE,
      {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
       base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
      base::BindOnce(&WriteBytesBlocking, std::move(*encoded),
                     "MDR Screenshots", prefix, "png"),
      base::BindOnce(
          [](base::WeakPtr<content::WebContents> target_wc, int width_px,
             int height_px, bool lasso,
             MdrScreenshotController::CaptureCallback done,
             base::FilePath saved) {
            if (!saved.empty()) {
              MdrEasyFilesBubble::RecordRecentScreenshot(saved);
            }
            if (target_wc) {
              ShowScreenshotPageToast(target_wc.get(), "截图已复制到剪贴板");
            }
            if (done) {
              base::DictValue out;
              out.Set("ok", !saved.empty());
              out.Set("width", width_px);
              out.Set("height", height_px);
              out.Set("lasso", lasso);
              if (!saved.empty()) {
                out.Set("path", saved.AsUTF8Unsafe());
              }
              std::move(done).Run(std::move(out));
            }
          },
          wc, pw, ph, is_lasso, std::move(callback)));
}

void CopyRegionAfterOverlayHide(
    base::WeakPtr<content::WebContents> wc,
    double x,
    double y,
    double w,
    double h,
    double vw,
    double vh,
    std::vector<std::pair<double, double>> polygon_css,
    MdrScreenshotController::CaptureCallback callback) {
  if (!wc) {
    if (callback) {
      base::DictValue err;
      err.Set("ok", false);
      std::move(callback).Run(std::move(err));
    }
    return;
  }
  content::RenderWidgetHostView* view = wc->GetRenderWidgetHostView();
  if (!view || !view->IsSurfaceAvailableForCopy()) {
    if (callback) {
      base::DictValue err;
      err.Set("ok", false);
      std::move(callback).Run(std::move(err));
    }
    return;
  }
  view->CopyFromSurface(
      gfx::Rect(), gfx::Size(), base::Seconds(10),
      base::BindOnce(&OnRegionSurfaceCopied, wc, x, y, w, h, vw, vh,
                     std::move(polygon_css), std::move(callback)));
}

// static
void MdrScreenshotController::TriggerRegionSelection(
    content::WebContents* web_contents,
    CaptureCallback callback,
    const std::string& intent) {
  if (!web_contents) {
    base::DictValue err;
    err.Set("ok", false);
    if (callback) {
      std::move(callback).Run(std::move(err));
    }
    return;
  }
  base::DictValue payload;
  payload.Set("enabled", true);
  payload.Set("intent", intent.empty() ? "screenshot" : intent);
  const std::string payload_json =
      base::WriteJson(payload).value_or("{\"enabled\":true}");
  if (MdrTabHelper* helper =
          MdrTabHelper::GetOrCreateForWebContents(web_contents)) {
    helper->ExecutePageAction("captureAreaPicker", payload_json);
  }
  if (callback) {
    base::DictValue out;
    out.Set("ok", true);
    out.Set("pending", true);
    std::move(callback).Run(std::move(out));
  }
}

// static
void MdrScreenshotController::CaptureRegion(
    content::WebContents* web_contents,
    const base::DictValue& region_data,
    CaptureCallback callback) {
  if (!web_contents) {
    if (callback) {
      base::DictValue err;
      err.Set("ok", false);
      std::move(callback).Run(std::move(err));
    }
    return;
  }
  const base::DictValue* rect_dict = region_data.FindDict("rect");
  const double x = rect_dict ? rect_dict->FindDouble("x").value_or(0.0) : 0.0;
  const double y = rect_dict ? rect_dict->FindDouble("y").value_or(0.0) : 0.0;
  const double w =
      rect_dict ? rect_dict->FindDouble("width").value_or(0.0) : 0.0;
  const double h =
      rect_dict ? rect_dict->FindDouble("height").value_or(0.0) : 0.0;
  const double vw = region_data.FindDouble("vw").value_or(0.0);
  const double vh = region_data.FindDouble("vh").value_or(0.0);
  if (!(w >= 2.0 && h >= 2.0 && vw > 0.0 && vh > 0.0)) {
    if (callback) {
      base::DictValue err;
      err.Set("ok", false);
      std::move(callback).Run(std::move(err));
    }
    return;
  }

  std::vector<std::pair<double, double>> polygon_css;
  if (const base::ListValue* poly_list = region_data.FindList("polygon")) {
    polygon_css.reserve(poly_list->size());
    for (const auto& entry : *poly_list) {
      if (const base::ListValue* pt = entry.GetIfList();
          pt && pt->size() >= 2) {
        const auto px = (*pt)[0].GetIfDouble();
        const auto py = (*pt)[1].GetIfDouble();
        if (px && py) {
          polygon_css.emplace_back(*px, *py);
        }
      } else if (const base::DictValue* ptd = entry.GetIfDict()) {
        const auto px = ptd->FindDouble("x");
        const auto py = ptd->FindDouble("y");
        if (px && py) {
          polygon_css.emplace_back(*px, *py);
        }
      }
    }
  }

  // Wait 55ms so the hidden picker overlay has cleared the compositor frame.
  base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(
      FROM_HERE,
      base::BindOnce(&CopyRegionAfterOverlayHide, web_contents->GetWeakPtr(), x,
                     y, w, h, vw, vh, std::move(polygon_css),
                     std::move(callback)),
      base::Milliseconds(55));
}

// static
void MdrScreenshotController::CaptureAllTabs(Profile* profile,
                                             const std::string& format,
                                             CaptureCallback callback) {
  std::vector<base::WeakPtr<content::WebContents>> tabs;
  if (ProfileBrowserCollection* col =
          ProfileBrowserCollection::GetForProfile(profile)) {
    col->ForEach(
        [&](BrowserWindowInterface* browser) {
          TabStripModel* model =
              browser ? browser->GetTabStripModel() : nullptr;
          if (!model) {
            return true;
          }
          for (int i = 0; i < model->count(); ++i) {
            if (content::WebContents* wc = model->GetWebContentsAt(i)) {
              tabs.push_back(wc->GetWeakPtr());
            }
          }
          return true;
        },
        BrowserCollection::Order::kActivation);
  }
  if (tabs.empty()) {
    base::DictValue err;
    err.Set("ok", false);
    if (callback) {
      std::move(callback).Run(std::move(err));
    }
    return;
  }
  BatchCaptureJob::RunTabs(std::move(tabs), format, std::move(callback));
}

// static
void MdrScreenshotController::CaptureBatchUrls(
    Profile* profile,
    const std::vector<std::string>& urls,
    const std::string& format,
    CaptureCallback callback) {
  if (!profile || urls.empty()) {
    base::DictValue err;
    err.Set("ok", false);
    if (callback) {
      std::move(callback).Run(std::move(err));
    }
    return;
  }
  BatchCaptureJob::RunUrls(profile, urls, format, std::move(callback));
}

// static
void MdrScreenshotController::Capture(Profile* profile,
                                      content::WebContents* target,
                                      const std::string& mode,
                                      const std::string& format,
                                      const std::vector<std::string>& batch_urls,
                                      CaptureCallback callback) {
  if (!batch_urls.empty() || mode == "batchUrls") {
    CaptureBatchUrls(profile, batch_urls, format, std::move(callback));
    return;
  }
  if (mode == "allTabs" || mode == "batch") {
    CaptureAllTabs(profile, format, std::move(callback));
    return;
  }
  if (mode == "full" || format == "pdf") {
    CaptureFullPage(target, format, std::move(callback));
    return;
  }
  if (mode == "openRecord") {
    if (MdrCoreService* core = MdrCoreServiceFactory::GetForProfile(profile);
        core && core->shell_delegate()) {
      core->shell_delegate()->OpenRecordStudio(profile,
                                               /*reuse_existing=*/true);
    }
    if (callback) {
      base::DictValue out;
      out.Set("ok", true);
      std::move(callback).Run(std::move(out));
    }
    return;
  }
  if (mode == "recordArea") {
    TriggerRegionSelection(target, std::move(callback), "record");
    return;
  }
  if (mode == "timelapseArea") {
    TriggerRegionSelection(target, std::move(callback), "timelapse");
    return;
  }
  if (mode == "area" || mode == "region" || mode == "lasso") {
    TriggerRegionSelection(target, std::move(callback), "screenshot");
    return;
  }
  CaptureVisible(target, gfx::Rect(), std::move(callback));
}

}  // namespace mdr
