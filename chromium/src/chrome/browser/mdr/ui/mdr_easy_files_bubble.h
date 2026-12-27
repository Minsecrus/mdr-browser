// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_EASY_FILES_BUBBLE_H_
#define CHROME_BROWSER_MDR_UI_MDR_EASY_FILES_BUBBLE_H_

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

#include "base/files/file_path.h"
#include "base/functional/callback.h"
#include "base/memory/weak_ptr.h"
#include "ui/views/bubble/bubble_dialog_delegate_view.h"
#include "ui/views/widget/widget.h"

namespace content {
class WebContents;
}

namespace mdr {

// Material 3 Easy Files Quick-Upload Popover shown on <input type="file">
// before opening the OS file picker. Surfaces:
//   - Clipboard Image (materializes to a temp PNG on click)
//   - Latest MDR Screenshots (recorded by MdrScreenshotController)
//   - Last 5 Recent Files (Windows FOLDERID_Recent + Downloads)
//   - "Browse..." button falling through to Chromium's native SelectFileDialog
class MdrEasyFilesBubble : public views::BubbleDialogDelegate {
 public:
  struct RecentItem {
    std::string label;
    std::string detail;
    base::FilePath path;
  };

  using FileSelectedCallback =
      base::OnceCallback<void(const base::FilePath& path)>;

  // Records a freshly saved MDR screenshot so Easy Files surfaces it at the
  // top of the next upload popover.
  static void RecordRecentScreenshot(const base::FilePath& path);

  // Returns recent MDR screenshot paths (newest first).
  static std::vector<base::FilePath> GetRecentScreenshots();

  // Closes any currently open Easy Files popover.
  static void CloseActive();

  // Shows the Easy Files popover anchored to |web_contents|.
  // Exactly one of |on_file_selected|, |on_browse|, or |on_cancel| is invoked.
  // Returns false if the bubble could not be shown (caller should fall back
  // directly to the OS dialog).
  static bool MaybeShow(content::WebContents* web_contents,
                        FileSelectedCallback on_file_selected,
                        base::OnceClosure on_browse,
                        base::OnceClosure on_cancel);

  MdrEasyFilesBubble(const MdrEasyFilesBubble&) = delete;
  MdrEasyFilesBubble& operator=(const MdrEasyFilesBubble&) = delete;
  ~MdrEasyFilesBubble() override;

 private:
  MdrEasyFilesBubble(gfx::NativeView parent_view,
                     const gfx::Rect& anchor_rect,
                     std::vector<uint8_t> clipboard_png,
                     std::vector<RecentItem> screenshots,
                     std::vector<RecentItem> recent_files,
                     FileSelectedCallback on_file_selected,
                     base::OnceClosure on_browse,
                     base::OnceClosure on_cancel);

  // |recent_files| is the last parameter so PostTaskAndReplyWithResult binds
  // its result cleanly.
  static void ShowWithData(base::WeakPtr<content::WebContents> wc,
                           std::vector<uint8_t> clipboard_png,
                           FileSelectedCallback on_file_selected,
                           base::OnceClosure on_browse,
                           base::OnceClosure on_cancel,
                           std::vector<RecentItem> recent_files);

  void BuildContents();
  void SelectClipboardImage();
  void SelectExistingFile(const base::FilePath& path);
  void TriggerBrowse();
  void CloseSelf();

  std::vector<uint8_t> clipboard_png_;
  std::vector<RecentItem> screenshots_;
  std::vector<RecentItem> recent_files_;
  FileSelectedCallback on_file_selected_;
  base::OnceClosure on_browse_;
  base::OnceClosure on_cancel_;
  bool resolved_ = false;
  std::unique_ptr<views::Widget> widget_;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_EASY_FILES_BUBBLE_H_
