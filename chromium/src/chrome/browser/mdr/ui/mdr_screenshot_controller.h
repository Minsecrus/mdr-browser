// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_SCREENSHOT_CONTROLLER_H_
#define CHROME_BROWSER_MDR_UI_MDR_SCREENSHOT_CONTROLLER_H_

#include <string>
#include <vector>

#include "base/functional/callback.h"
#include "base/values.h"
#include "ui/gfx/geometry/rect.h"

class BrowserWindowInterface;
class Profile;

namespace content {
class WebContents;
}

namespace mdr {

// Unified Screenshot Engine supporting:
//   - Full-Page seamless capture (Alt+Shift+1) via DevTools Page.captureScreenshot
//     (captureBeyondViewport: true) or Page.printToPDF
//   - Visible Viewport capture (Alt+Shift+3) via RenderWidgetHostView::CopyFromSurface
//   - Region / DOM selection capture (Alt+Shift+4) via mdr-page-agent picker or rect crop
//   - Batch All Tabs capture (iterates open TabStripModel tabs)
//   - Batch URL List capture (headless offscreen WebContents queue)
// Saves outputs to Downloads, copies PNG bitmaps to Clipboard, and records
// recent captures into MdrEasyFilesBubble.
class MdrScreenshotController {
 public:
  using CaptureCallback = base::OnceCallback<void(base::DictValue result)>;

  static void CaptureFullPage(content::WebContents* web_contents,
                              const std::string& format,
                              CaptureCallback callback);

  static void CaptureVisible(content::WebContents* web_contents,
                             const gfx::Rect& crop_rect,
                             CaptureCallback callback);

  static void CaptureElementAt(content::WebContents* web_contents,
                               int css_x,
                               int css_y,
                               const std::string& format = "png");

  static void TriggerRegionSelection(content::WebContents* web_contents,
                                     CaptureCallback callback,
                                     const std::string& intent = "screenshot");

  // Captures a pixel-exact rectangular crop OR an anti-aliased transparent
  // cutout PNG for a freehand closed polygon lasso selection, copies it to the
  // clipboard, saves to Downloads/MDR Screenshots/, and shows a page toast.
  static void CaptureRegion(content::WebContents* web_contents,
                            const base::DictValue& region_data,
                            CaptureCallback callback);

  static void CaptureAllTabs(Profile* profile,
                             const std::string& format,
                             CaptureCallback callback);

  static void CaptureBatchUrls(Profile* profile,
                               const std::vector<std::string>& urls,
                               const std::string& format,
                               CaptureCallback callback);

  // Unified dispatcher called by hotkeys (Alt+Shift+1/3/4) and MdrKernelBridge.
  static void Capture(Profile* profile,
                      content::WebContents* target,
                      const std::string& mode,
                      const std::string& format,
                      const std::vector<std::string>& batch_urls,
                      CaptureCallback callback);
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_SCREENSHOT_CONTROLLER_H_
