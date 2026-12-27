// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/ui/mdr_easy_files_bubble.h"

#include <algorithm>
#include <memory>
#include <utility>

#include "base/files/file_enumerator.h"
#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/memory/ptr_util.h"
#include "base/no_destructor.h"
#include "base/path_service.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/sequenced_task_runner.h"
#include "base/task/thread_pool.h"
#include "base/time/time.h"
#include "build/build_config.h"
#include "chrome/common/chrome_paths.h"
#include "content/public/browser/web_contents.h"
#include "ui/base/clipboard/clipboard.h"
#include "ui/base/clipboard/clipboard_buffer.h"
#include "ui/base/mojom/dialog_button.mojom.h"
#include "ui/color/color_id.h"
#include "ui/gfx/geometry/insets.h"
#include "ui/gfx/geometry/rect.h"
#include "ui/views/background.h"
#include "ui/views/border.h"
#include "ui/views/controls/button/label_button.h"
#include "ui/views/controls/highlight_path_generator.h"
#include "ui/views/controls/label.h"
#include "ui/views/controls/separator.h"
#include "ui/views/layout/box_layout.h"
#include "ui/views/view.h"
#include "ui/views/widget/widget.h"

#if BUILDFLAG(IS_WIN)
#include <windows.h>
#include <objbase.h>
#include <shlobj.h>
#include <wrl/client.h>
#endif

namespace mdr {

namespace {

constexpr size_t kMaxStoredScreenshots = 6;
constexpr size_t kMaxRecentFiles = 5;

std::vector<base::FilePath>& ScreenshotHistory() {
  static base::NoDestructor<std::vector<base::FilePath>> history;
  return *history;
}

std::unique_ptr<MdrEasyFilesBubble>& ActiveEasyFilesStorage() {
  static base::NoDestructor<std::unique_ptr<MdrEasyFilesBubble>> active;
  return *active;
}

#if BUILDFLAG(IS_WIN)
base::FilePath ResolveWindowsShortcut(const base::FilePath& lnk_path) {
  Microsoft::WRL::ComPtr<IShellLinkW> shell_link;
  if (FAILED(::CoCreateInstance(CLSID_ShellLink, nullptr, CLSCTX_INPROC_SERVER,
                                IID_PPV_ARGS(&shell_link)))) {
    return {};
  }
  Microsoft::WRL::ComPtr<IPersistFile> persist_file;
  if (FAILED(shell_link.As(&persist_file))) {
    return {};
  }
  if (FAILED(persist_file->Load(lnk_path.value().c_str(), STGM_READ))) {
    return {};
  }
  wchar_t target[MAX_PATH] = {};
  if (FAILED(shell_link->GetPath(target, MAX_PATH, nullptr, SLGP_RAWPATH))) {
    return {};
  }
  base::FilePath resolved(target);
  if (resolved.empty() || !base::PathExists(resolved) ||
      base::DirectoryExists(resolved)) {
    return {};
  }
  return resolved;
}
#endif

std::vector<MdrEasyFilesBubble::RecentItem> CollectRecentFilesBlocking() {
  struct TimedFile {
    base::FilePath path;
    base::Time mtime;
  };
  std::vector<TimedFile> candidates;

#if BUILDFLAG(IS_WIN)
  const HRESULT com_hr =
      ::CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
  const bool com_init = SUCCEEDED(com_hr);

  PWSTR recent_dir_raw = nullptr;
  if (SUCCEEDED(::SHGetKnownFolderPath(FOLDERID_Recent, 0, nullptr,
                                       &recent_dir_raw)) &&
      recent_dir_raw) {
    base::FilePath recent_dir(recent_dir_raw);
    ::CoTaskMemFree(recent_dir_raw);

    base::FileEnumerator enumerator(recent_dir, /*recursive=*/false,
                                    base::FileEnumerator::FILES,
                                    FILE_PATH_LITERAL("*.lnk"));
    for (base::FilePath lnk = enumerator.Next(); !lnk.empty();
         lnk = enumerator.Next()) {
      const base::Time mtime = enumerator.GetInfo().GetLastModifiedTime();
      candidates.push_back({lnk, mtime});
    }
    std::sort(candidates.begin(), candidates.end(),
              [](const TimedFile& a, const TimedFile& b) {
                return a.mtime > b.mtime;
              });

    std::vector<MdrEasyFilesBubble::RecentItem> resolved_items;
    for (const auto& c : candidates) {
      if (resolved_items.size() >= kMaxRecentFiles) {
        break;
      }
      base::FilePath target = ResolveWindowsShortcut(c.path);
      if (target.empty()) {
        continue;
      }
      bool dup = false;
      for (const auto& existing : resolved_items) {
        if (existing.path == target) {
          dup = true;
          break;
        }
      }
      if (!dup) {
        resolved_items.push_back(
            {target.BaseName().AsUTF8Unsafe(), "Recent", target});
      }
    }
    if (com_init) {
      ::CoUninitialize();
    }
    if (!resolved_items.empty()) {
      return resolved_items;
    }
  } else if (com_init) {
    ::CoUninitialize();
  }
#endif

  // Fallback: newest files in Downloads directory.
  base::FilePath downloads_dir;
  if (base::PathService::Get(chrome::DIR_DEFAULT_DOWNLOADS, &downloads_dir) &&
      base::DirectoryExists(downloads_dir)) {
    std::vector<TimedFile> dl_files;
    base::FileEnumerator enumerator(downloads_dir, /*recursive=*/false,
                                    base::FileEnumerator::FILES);
    for (base::FilePath item = enumerator.Next(); !item.empty();
         item = enumerator.Next()) {
      dl_files.push_back({item, enumerator.GetInfo().GetLastModifiedTime()});
    }
    std::sort(dl_files.begin(), dl_files.end(),
              [](const TimedFile& a, const TimedFile& b) {
                return a.mtime > b.mtime;
              });
    std::vector<MdrEasyFilesBubble::RecentItem> out;
    for (size_t i = 0; i < std::min(dl_files.size(), kMaxRecentFiles); ++i) {
      out.push_back({dl_files[i].path.BaseName().AsUTF8Unsafe(), "Downloads",
                     dl_files[i].path});
    }
    return out;
  }

  return {};
}

base::FilePath MaterializeClipboardPngBlocking(std::vector<uint8_t> png_bytes) {
  if (png_bytes.empty()) {
    return {};
  }
  base::FilePath temp_dir;
  if (!base::PathService::Get(base::DIR_TEMP, &temp_dir) || temp_dir.empty()) {
    return {};
  }
  const std::string name =
      "mdr-clipboard-" +
      base::NumberToString(base::Time::Now().InMillisecondsSinceUnixEpoch()) +
      ".png";
  const base::FilePath out_path =
      temp_dir.Append(base::FilePath::FromUTF8Unsafe(name));
  if (!base::WriteFile(out_path, png_bytes)) {
    return {};
  }
  return out_path;
}

std::unique_ptr<views::LabelButton> MakeEasyFileRow(
    views::Button::PressedCallback cb,
    const std::u16string& label,
    const std::u16string& tooltip) {
  auto btn = std::make_unique<views::LabelButton>(std::move(cb), label);
  btn->SetTooltipText(tooltip);
  btn->SetHorizontalAlignment(gfx::ALIGN_LEFT);
  btn->SetBorder(views::CreateEmptyBorder(gfx::Insets::VH(7, 10)));
  btn->SetBackground(views::CreateRoundedRectBackground(
      ui::kColorSysSurfaceContainerHigh, 10.0f));
  btn->SetEnabledTextColors(ui::kColorSysOnSurface);
  views::InstallRoundRectHighlightPathGenerator(btn.get(), gfx::Insets(), 10.0f);
  return btn;
}

}  // namespace

// static
void MdrEasyFilesBubble::RecordRecentScreenshot(const base::FilePath& path) {
  if (path.empty()) {
    return;
  }
  auto& history = ScreenshotHistory();
  history.erase(std::remove(history.begin(), history.end(), path),
                history.end());
  history.insert(history.begin(), path);
  if (history.size() > kMaxStoredScreenshots) {
    history.resize(kMaxStoredScreenshots);
  }
}

// static
std::vector<base::FilePath> MdrEasyFilesBubble::GetRecentScreenshots() {
  return ScreenshotHistory();
}

// static
void MdrEasyFilesBubble::CloseActive() {
  ActiveEasyFilesStorage().reset();
}

// static
bool MdrEasyFilesBubble::MaybeShow(content::WebContents* web_contents,
                                   FileSelectedCallback on_file_selected,
                                   base::OnceClosure on_browse,
                                   base::OnceClosure on_cancel) {
  if (!web_contents || !web_contents->GetNativeView()) {
    return false;
  }

  base::WeakPtr<content::WebContents> weak_wc = web_contents->GetWeakPtr();

  auto after_clipboard = base::BindOnce(
      [](base::WeakPtr<content::WebContents> wc,
         FileSelectedCallback on_selected, base::OnceClosure on_brw,
         base::OnceClosure on_can, const std::vector<uint8_t>& png_bytes) {
        if (!wc) {
          if (on_can) {
            std::move(on_can).Run();
          }
          return;
        }
        base::ThreadPool::PostTaskAndReplyWithResult(
            FROM_HERE,
            {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
             base::TaskShutdownBehavior::SKIP_ON_SHUTDOWN},
            base::BindOnce(&CollectRecentFilesBlocking),
            base::BindOnce(&MdrEasyFilesBubble::ShowWithData, wc, png_bytes,
                           std::move(on_selected), std::move(on_brw),
                           std::move(on_can)));
      },
      weak_wc, std::move(on_file_selected), std::move(on_browse),
      std::move(on_cancel));

  if (ui::Clipboard* clipboard = ui::Clipboard::GetForCurrentThread()) {
    clipboard->ReadPng(ui::ClipboardBuffer::kCopyPaste,
                       /*data_dst=*/std::nullopt, std::move(after_clipboard));
  } else {
    std::move(after_clipboard).Run({});
  }
  return true;
}

// static
void MdrEasyFilesBubble::ShowWithData(base::WeakPtr<content::WebContents> wc,
                                      std::vector<uint8_t> clipboard_png,
                                      FileSelectedCallback on_file_selected,
                                      base::OnceClosure on_browse,
                                      base::OnceClosure on_cancel,
                                      std::vector<RecentItem> recent_files) {
  if (!wc || !wc->GetNativeView()) {
    if (on_cancel) {
      std::move(on_cancel).Run();
    }
    return;
  }

  std::vector<RecentItem> screenshots;
  for (const auto& p : GetRecentScreenshots()) {
    if (screenshots.size() >= 3) {
      break;
    }
    screenshots.push_back({p.BaseName().AsUTF8Unsafe(), "Screenshot", p});
  }

  // If nothing quick is available at all, go straight to OS file dialog.
  if (clipboard_png.empty() && screenshots.empty() && recent_files.empty()) {
    if (on_browse) {
      std::move(on_browse).Run();
    }
    return;
  }

  const gfx::Rect wc_bounds = wc->GetContainerBounds();
  const gfx::Rect anchor_rect(wc_bounds.x() + wc_bounds.width() / 2 - 1,
                              wc_bounds.y() + 18, 2, 2);

  CloseActive();
  auto bubble = base::WrapUnique(new MdrEasyFilesBubble(
      wc->GetTopLevelNativeWindow(), anchor_rect, std::move(clipboard_png),
      std::move(screenshots), std::move(recent_files),
      std::move(on_file_selected), std::move(on_browse), std::move(on_cancel)));
  MdrEasyFilesBubble* raw_bubble = bubble.get();
  ActiveEasyFilesStorage() = std::move(bubble);
  raw_bubble->widget_ = views::BubbleDialogDelegate::CreateBubble(
      raw_bubble, base::BindOnce([](views::Widget::ClosedReason) {
        base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
            FROM_HERE, base::BindOnce(&MdrEasyFilesBubble::CloseActive));
      }));
  if (raw_bubble->widget_) {
    raw_bubble->widget_->Show();
  }
}

MdrEasyFilesBubble::MdrEasyFilesBubble(gfx::NativeView parent_view,
                                       const gfx::Rect& anchor_rect,
                                       std::vector<uint8_t> clipboard_png,
                                       std::vector<RecentItem> screenshots,
                                       std::vector<RecentItem> recent_files,
                                       FileSelectedCallback on_file_selected,
                                       base::OnceClosure on_browse,
                                       base::OnceClosure on_cancel)
    : views::BubbleDialogDelegate(views::BubbleAnchor(),
                                  views::BubbleBorder::NONE),
      clipboard_png_(std::move(clipboard_png)),
      screenshots_(std::move(screenshots)),
      recent_files_(std::move(recent_files)),
      on_file_selected_(std::move(on_file_selected)),
      on_browse_(std::move(on_browse)),
      on_cancel_(std::move(on_cancel)) {
  set_parent_window(parent_view);
  SetAnchorRect(anchor_rect);
  SetButtons(static_cast<int>(ui::mojom::DialogButton::kNone));
  SetTitle(u"快捷文件");
  SetShowCloseButton(true);
  set_corner_radius(16);
  set_fixed_width(320);
  set_margins(gfx::Insets(14));
  BuildContents();
}

MdrEasyFilesBubble::~MdrEasyFilesBubble() {
  widget_.reset();
  if (!resolved_ && on_cancel_) {
    std::move(on_cancel_).Run();
  }
}

void MdrEasyFilesBubble::BuildContents() {
  auto container = std::make_unique<views::View>();
  auto* layout = container->SetLayoutManager(std::make_unique<views::BoxLayout>(
      views::BoxLayout::Orientation::kVertical, gfx::Insets(), 6));
  layout->set_cross_axis_alignment(
      views::BoxLayout::CrossAxisAlignment::kStretch);

  if (!clipboard_png_.empty()) {
    auto btn = MakeEasyFileRow(
        base::BindRepeating(&MdrEasyFilesBubble::SelectClipboardImage,
                            base::Unretained(this)),
        u"剪贴板图片", u"");
    btn->SetBackground(views::CreateRoundedRectBackground(
        ui::kColorSysTonalContainer, 10.0f));
    btn->SetEnabledTextColors(ui::kColorSysOnTonalContainer);
    container->AddChildView(std::move(btn));
  }

  for (const auto& shot : screenshots_) {
    container->AddChildView(MakeEasyFileRow(
        base::BindRepeating(&MdrEasyFilesBubble::SelectExistingFile,
                            base::Unretained(this), shot.path),
        base::UTF8ToUTF16(shot.label), u""));
  }

  if (!recent_files_.empty()) {
    for (const auto& item : recent_files_) {
      container->AddChildView(MakeEasyFileRow(
          base::BindRepeating(&MdrEasyFilesBubble::SelectExistingFile,
                              base::Unretained(this), item.path),
          base::UTF8ToUTF16(item.label), u""));
    }
  }

  auto browse_btn = MakeEasyFileRow(
      base::BindRepeating(&MdrEasyFilesBubble::TriggerBrowse,
                          base::Unretained(this)),
      u"浏览文件…", u"");
  browse_btn->SetHorizontalAlignment(gfx::ALIGN_CENTER);
  browse_btn->SetBackground(
      views::CreateRoundedRectBackground(ui::kColorSysPrimary, 12.0f));
  browse_btn->SetEnabledTextColors(ui::kColorSysOnPrimary);
  container->AddChildView(std::move(browse_btn));

  SetContentsView(std::move(container));
}

void MdrEasyFilesBubble::CloseSelf() {
  if (widget_) {
    widget_->Close();
  }
  base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
      FROM_HERE, base::BindOnce(&MdrEasyFilesBubble::CloseActive));
}

void MdrEasyFilesBubble::SelectClipboardImage() {
  if (resolved_) {
    return;
  }
  resolved_ = true;
  auto selected_cb = std::move(on_file_selected_);
  auto cancel_cb = std::move(on_cancel_);
  std::vector<uint8_t> bytes = std::move(clipboard_png_);

  CloseSelf();

  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE,
      {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
       base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
      base::BindOnce(&MaterializeClipboardPngBlocking, std::move(bytes)),
      base::BindOnce(
          [](FileSelectedCallback sel, base::OnceClosure cancel,
             base::FilePath path) {
            if (!path.empty() && sel) {
              std::move(sel).Run(path);
            } else if (cancel) {
              std::move(cancel).Run();
            }
          },
          std::move(selected_cb), std::move(cancel_cb)));
}

void MdrEasyFilesBubble::SelectExistingFile(const base::FilePath& path) {
  if (resolved_) {
    return;
  }
  resolved_ = true;
  auto selected_cb = std::move(on_file_selected_);
  CloseSelf();
  if (selected_cb) {
    std::move(selected_cb).Run(path);
  }
}

void MdrEasyFilesBubble::TriggerBrowse() {
  if (resolved_) {
    return;
  }
  resolved_ = true;
  auto browse_cb = std::move(on_browse_);
  CloseSelf();
  if (browse_cb) {
    std::move(browse_cb).Run();
  }
}

}  // namespace mdr
