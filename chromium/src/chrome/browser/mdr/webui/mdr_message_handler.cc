// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/webui/mdr_message_handler.h"

#include <algorithm>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "base/base64.h"
#include "base/containers/flat_map.h"
#include "base/containers/span.h"
#include "base/files/file_enumerator.h"
#include "base/files/file_path.h"
#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/hash/sha1.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/path_service.h"
#include "base/strings/escape.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "base/strings/stringprintf.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/thread_pool.h"
#include "base/time/time.h"
#include "build/build_config.h"
#include "chrome/browser/mdr/mdr_background_pages.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/mdr_prefs.h"
#include "chrome/browser/mdr/mdr_shell_delegate.h"
#include "chrome/browser/mdr/mdr_tab_helper.h"
#include "chrome/browser/mdr/net/mdr_shields_engine.h"
#include "chrome/browser/mdr/net/mdr_xray_telemetry_service.h"
#include "chrome/browser/mdr/services/mdr_file_watcher_service.h"
#include "chrome/browser/mdr/services/mdr_http_gateway.h"
#include "chrome/browser/mdr/services/mdr_local_runner.h"
#include "chrome/browser/mdr/services/mdr_memory_saver_service.h"
#include "chrome/browser/mdr/services/mdr_mihomo_service.h"
#include "chrome/browser/mdr/services/mdr_sync_service.h"
#include "chrome/browser/mdr/storage/mdr_database.h"
#include "chrome/browser/mdr/storage/mdr_secret_store.h"
#include "chrome/browser/mdr/webui/mdr_file_registry.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_tabstrip.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/browser_window/public/profile_browser_collection.h"
#include "chrome/browser/ui/color/chrome_color_id.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "chrome/common/chrome_paths.h"
#include "chrome/common/mdr/mdr_file_extensions.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "components/prefs/pref_service.h"
#include "components/sessions/content/session_tab_helper.h"
#include "components/viz/common/frame_sinks/copy_output_result.h"
#include "content/public/browser/page_navigator.h"
#include "content/public/browser/render_widget_host_view.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_ui.h"
#include "ui/base/clipboard/clipboard.h"
#include "ui/base/clipboard/clipboard_buffer.h"
#include "ui/base/clipboard/scoped_clipboard_writer.h"
#include "ui/base/page_transition_types.h"
#include "ui/base/window_open_disposition.h"
#include "ui/color/color_provider.h"
#include "ui/gfx/codec/jpeg_codec.h"
#include "ui/gfx/codec/png_codec.h"
#include "ui/gfx/geometry/rect.h"
#include "ui/gfx/geometry/size.h"
#include "ui/shell_dialogs/select_file_policy.h"
#include "ui/shell_dialogs/selected_file_info.h"
#include "url/gurl.h"

#if BUILDFLAG(IS_WIN)
#include <windows.h>
#endif

namespace mdr {

void AttachChromeColors(base::DictValue& snapshot, content::WebUI* web_ui) {
  if (!web_ui || !web_ui->GetWebContents()) {
    return;
  }
  const ui::ColorProvider& cp = web_ui->GetWebContents()->GetColorProvider();
  const SkColor toolbar = cp.GetColor(kColorToolbar);
  base::DictValue colors;
  colors.Set("toolbar",
             base::StringPrintf("#%02x%02x%02x", SkColorGetR(toolbar),
                                SkColorGetG(toolbar), SkColorGetB(toolbar)));
  snapshot.Set("chromeColors", std::move(colors));
}

namespace {

constexpr size_t kMaxTextReadBytes = 16 * 1024 * 1024;
constexpr size_t kMaxDirEntries = 500;

std::string FindStr(const base::DictValue& d,
                    std::string_view key,
                    std::string_view fallback = "") {
  if (const std::string* s = d.FindString(key)) {
    return *s;
  }
  return std::string(fallback);
}

int FindInt(const base::DictValue& d, std::string_view key, int fallback = 0) {
  if (auto v = d.FindInt(key)) {
    return *v;
  }
  if (auto v = d.FindDouble(key)) {
    return static_cast<int>(*v);
  }
  return fallback;
}

base::ListValue ListDirectoryBlocking(const base::FilePath& dir_path) {
  base::ListValue entries;
  if (dir_path.empty() || !dir_path.IsAbsolute() ||
      dir_path.ReferencesParent() || !base::DirectoryExists(dir_path)) {
    return entries;
  }

  base::FileEnumerator enumerator(
      dir_path, /*recursive=*/false,
      base::FileEnumerator::FILES | base::FileEnumerator::DIRECTORIES);
  size_t count = 0;
  for (base::FilePath item = enumerator.Next();
       !item.empty() && count < kMaxDirEntries; item = enumerator.Next()) {
    const base::FileEnumerator::FileInfo info = enumerator.GetInfo();
    base::DictValue d;
    d.Set("name", item.BaseName().AsUTF8Unsafe());
    d.Set("path", item.AsUTF8Unsafe());
    d.Set("isDir", info.IsDirectory());
    d.Set("size", static_cast<double>(info.GetSize()));
    d.Set("mtimeMs",
          static_cast<double>(
              info.GetLastModifiedTime().InMillisecondsSinceUnixEpoch()));
    d.Set("ext", info.IsDirectory() ? std::string()
                                    : ExtractNormalizedExtension(item));
    entries.Append(std::move(d));
    ++count;
  }
  return entries;
}

base::ListValue BuildRecentFileEntriesBlocking(
    std::vector<base::FilePath> paths) {
  base::ListValue entries;
  for (const auto& path : paths) {
    base::File::Info info;
    if (!base::GetFileInfo(path, &info) || info.is_directory) {
      continue;
    }
    base::DictValue d;
    d.Set("name", path.BaseName().AsUTF8Unsafe());
    d.Set("path", path.AsUTF8Unsafe());
    d.Set("isDir", false);
    d.Set("size", static_cast<double>(info.size));
    d.Set("mtimeMs",
          static_cast<double>(
              info.last_modified.InMillisecondsSinceUnixEpoch()));
    d.Set("ext", ExtractNormalizedExtension(path));
    entries.Append(std::move(d));
  }
  return entries;
}

base::DictValue ReadTextWithEncodingBlocking(const base::FilePath& file_path,
                                             const std::string& requested_enc) {
  base::DictValue out;
  std::string raw;
  if (file_path.empty() || !file_path.IsAbsolute() ||
      file_path.ReferencesParent() ||
      !base::ReadFileToStringWithMaxSize(file_path, &raw, kMaxTextReadBytes)) {
    out.Set("text", "");
    out.Set("detectedEncoding", "error");
    return out;
  }

  // UTF-8 BOM.
  if (raw.size() >= 3 && static_cast<uint8_t>(raw[0]) == 0xEF &&
      static_cast<uint8_t>(raw[1]) == 0xBB &&
      static_cast<uint8_t>(raw[2]) == 0xBF) {
    out.Set("text", raw.substr(3));
    out.Set("detectedEncoding", "utf-8");
    return out;
  }

  // UTF-16 LE BOM.
  if (raw.size() >= 2 && static_cast<uint8_t>(raw[0]) == 0xFF &&
      static_cast<uint8_t>(raw[1]) == 0xFE) {
    std::u16string u16;
    u16.reserve((raw.size() - 2) / 2);
    for (size_t i = 2; i + 1 < raw.size(); i += 2) {
      u16.push_back(static_cast<char16_t>(
          static_cast<uint8_t>(raw[i]) |
          (static_cast<uint16_t>(static_cast<uint8_t>(raw[i + 1])) << 8)));
    }
    out.Set("text", base::UTF16ToUTF8(u16));
    out.Set("detectedEncoding", "utf-16le");
    return out;
  }

  // UTF-16 BE BOM.
  if (raw.size() >= 2 && static_cast<uint8_t>(raw[0]) == 0xFE &&
      static_cast<uint8_t>(raw[1]) == 0xFF) {
    std::u16string u16;
    u16.reserve((raw.size() - 2) / 2);
    for (size_t i = 2; i + 1 < raw.size(); i += 2) {
      u16.push_back(static_cast<char16_t>(
          (static_cast<uint16_t>(static_cast<uint8_t>(raw[i])) << 8) |
          static_cast<uint8_t>(raw[i + 1])));
    }
    out.Set("text", base::UTF16ToUTF8(u16));
    out.Set("detectedEncoding", "utf-16be");
    return out;
  }

  const std::string lower_enc = base::ToLowerASCII(requested_enc);
  if ((lower_enc.empty() || lower_enc == "utf-8" || lower_enc == "utf8") &&
      base::IsStringUTF8(raw)) {
    out.Set("text", std::move(raw));
    out.Set("detectedEncoding", "utf-8");
    return out;
  }

#if BUILDFLAG(IS_WIN)
  // Decode GB18030 / GBK (codepage 54936 / 936) cleanly on Windows.
  auto decode_cp = [&](UINT cp) -> std::optional<std::string> {
    if (raw.empty()) {
      return std::string();
    }
    int wide_len = ::MultiByteToWideChar(
        cp, MB_ERR_INVALID_CHARS, raw.data(), static_cast<int>(raw.size()),
        nullptr, 0);
    if (wide_len <= 0) {
      return std::nullopt;
    }
    std::wstring wide(static_cast<size_t>(wide_len), L'\0');
    ::MultiByteToWideChar(cp, MB_ERR_INVALID_CHARS, raw.data(),
                          static_cast<int>(raw.size()), wide.data(), wide_len);
    return base::WideToUTF8(wide);
  };

  if (lower_enc == "gbk" || lower_enc == "gb18030" || lower_enc.empty()) {
    if (auto decoded = decode_cp(54936)) {
      out.Set("text", std::move(*decoded));
      out.Set("detectedEncoding", "gb18030");
      return out;
    }
    if (auto decoded = decode_cp(936)) {
      out.Set("text", std::move(*decoded));
      out.Set("detectedEncoding", "gbk");
      return out;
    }
  }
  if (auto decoded = decode_cp(1252)) {
    out.Set("text", std::move(*decoded));
    out.Set("detectedEncoding", "windows-1252");
    return out;
  }
#endif

  out.Set("text", std::move(raw));
  out.Set("detectedEncoding", "utf-8");
  return out;
}

std::string SavePngToDownloadsBlocking(std::vector<uint8_t> png_bytes) {
  base::FilePath dir;
  if (!base::PathService::Get(chrome::DIR_DEFAULT_DOWNLOADS, &dir) ||
      dir.empty()) {
    base::PathService::Get(base::DIR_TEMP, &dir);
  }
  base::CreateDirectory(dir);
  const std::string filename =
      "mdr-capture-" +
      base::NumberToString(base::Time::Now().InMillisecondsSinceUnixEpoch()) +
      ".png";
  const base::FilePath out_path =
      dir.Append(base::FilePath::FromUTF8Unsafe(filename));
  if (!base::WriteFile(out_path, png_bytes)) {
    return {};
  }
  return out_path.AsUTF8Unsafe();
}

int ResolveShaderPresetId(const base::DictValue& params) {
  if (auto v = params.FindInt("presetId")) {
    return std::clamp(*v, 0, 10);
  }
  if (auto v = params.FindDouble("presetId")) {
    return std::clamp(static_cast<int>(*v), 0, 10);
  }
  const std::string name = base::ToLowerASCII(FindStr(params, "preset"));
  if (name.empty() || name == "none" || name == "off" || name == "0") {
    return 0;
  }
  if (name == "eink" || name == "e-ink") {
    return 1;
  }
  if (name == "warm" || name == "night" || name == "bluelight" ||
      name == "blue_light" || name == "reading") {
    return 1;
  }
  if (name == "crt" || name == "scanline" || name == "retro") {
    return 2;
  }
  if (name == "frosted" || name == "glass" || name == "acrylic" ||
      name == "frosted_white_key" || name == "whitekey") {
    return 3;
  }
  if (name == "protanopia") {
    return 4;
  }
  if (name == "deuteranopia" || name == "cinema" || name == "vibrance" ||
      name == "hdr") {
    return 5;
  }
  if (name == "tritanopia" || name == "sharpen" || name == "crisp") {
    return 6;
  }
  if (name == "daltonize-protan" || name == "colorblind") {
    return 7;
  }
  if (name == "daltonize-deutan" || name == "sepia" || name == "vintage") {
    return 8;
  }
  if (name == "daltonize-tritan" || name == "grayscale" || name == "mono") {
    return 9;
  }
  if (name == "warm-paper" || name == "paper" || name == "invert" ||
      name == "dark_invert") {
    return 10;
  }
  int parsed = 0;
  if (base::StringToInt(name, &parsed)) {
    return std::clamp(parsed, 0, 10);
  }
  return 0;
}

std::string NormalizePageActionName(const std::string& raw) {
  if (raw == "ruler") {
    return "redline";
  }
  if (raw == "a11y") {
    return "a11yAudit";
  }
  if (raw == "focusOrder") {
    return "tabOrder";
  }
  if (raw == "eyedropper") {
    return "eyeDropper";
  }
  return raw;
}

std::string TrimTrailingSlash(std::string url) {
  while (!url.empty() && url.back() == '/') {
    url.pop_back();
  }
  return url;
}

int OpenWorkspaceEntries(Profile* profile,
                         content::WebContents* fallback_wc,
                         const base::ListValue* tabs_list,
                         const base::ListValue* books_list) {
  std::vector<GURL> targets;
  if (tabs_list) {
    for (const auto& entry : *tabs_list) {
      std::string raw_url;
      if (entry.is_string()) {
        raw_url = entry.GetString();
      } else if (const base::DictValue* d = entry.GetIfDict()) {
        raw_url = FindStr(*d, "url");
      }
      GURL gurl(raw_url);
      if (gurl.is_valid()) {
        targets.push_back(std::move(gurl));
      }
    }
  }
  if (books_list) {
    for (const auto& entry : *books_list) {
      std::string raw_path;
      if (entry.is_string()) {
        raw_path = entry.GetString();
      } else if (const base::DictValue* d = entry.GetIfDict()) {
        raw_path = FindStr(*d, "path");
      }
      if (raw_path.empty()) {
        continue;
      }
      GURL gurl(raw_path);
      if (!gurl.is_valid() || !gurl.has_scheme()) {
        gurl = GURL("mdr://reader/?path=" +
                    base::EscapeQueryParamValue(raw_path, /*use_plus=*/false));
      }
      if (gurl.is_valid()) {
        targets.push_back(std::move(gurl));
      }
    }
  }

  if (targets.empty()) {
    return 0;
  }

  ProfileBrowserCollection* collection =
      profile ? ProfileBrowserCollection::GetForProfile(profile) : nullptr;
  BrowserWindowInterface* browser =
      collection ? collection->FindTabbedBrowser(true) : nullptr;
  TabStripModel* model = browser ? browser->GetTabStripModel() : nullptr;

  int opened = 0;
  if (browser && model) {
    base::flat_map<std::string, int> open_urls;
    for (int i = 0; i < model->count(); ++i) {
      if (content::WebContents* wc = model->GetWebContentsAt(i)) {
        const GURL& existing = wc->GetLastCommittedURL();
        if (existing.is_valid()) {
          open_urls.emplace(existing.spec(), i);
        }
      }
    }

    int first_index = -1;
    for (const GURL& url : targets) {
      auto existing_it = open_urls.find(url.spec());
      if (existing_it != open_urls.end()) {
        if (first_index < 0) {
          first_index = existing_it->second;
        }
        continue;
      }
      content::WebContents* created = chrome::AddAndReturnTabAt(
          browser, url, /*index=*/-1, /*foreground=*/false);
      if (created) {
        const int idx = model->GetIndexOfWebContents(created);
        if (idx != TabStripModel::kNoTab) {
          open_urls.emplace(url.spec(), idx);
          if (first_index < 0) {
            first_index = idx;
          }
        }
        ++opened;
      }
    }
    if (first_index >= 0 && first_index < model->count()) {
      model->ActivateTabAt(first_index);
    }
    return opened;
  }

  if (fallback_wc) {
    for (size_t i = 0; i < targets.size(); ++i) {
      fallback_wc->OpenURL(
          content::OpenURLParams(
              targets[i], content::Referrer(),
              i == 0 ? WindowOpenDisposition::kNewForegroundTab
                     : WindowOpenDisposition::kNewBackgroundTab,
              ui::PAGE_TRANSITION_LINK, false),
          /*navigation_handle_callback=*/{});
      ++opened;
    }
  }
  return opened;
}

std::string SanitizeRecordExt(std::string ext) {
  ext = base::ToLowerASCII(ext);
  if (ext == "mp4" || ext == "webm" || ext == "gif") {
    return ext;
  }
  return "webm";
}

std::string SanitizeRecordPrefix(std::string prefix) {
  std::string out;
  for (char ch : prefix) {
    if ((ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
        (ch >= '0' && ch <= '9') || ch == '-' || ch == '_') {
      out.push_back(ch);
    }
  }
  return out.empty() ? "mdr-record" : out.substr(0, 48);
}

base::FilePath GetRecordingsDirBlocking() {
  base::FilePath dir;
  if (!base::PathService::Get(chrome::DIR_DEFAULT_DOWNLOADS, &dir) ||
      dir.empty()) {
    base::PathService::Get(base::DIR_TEMP, &dir);
  }
  dir = dir.Append(FILE_PATH_LITERAL("MDR Recordings"));
  base::CreateDirectory(dir);
  return dir;
}

std::pair<base::FilePath, base::FilePath> BeginRecordSaveBlocking(
    const std::string& prefix,
    const std::string& ext) {
  base::FilePath dir = GetRecordingsDirBlocking();
  const std::string stem =
      SanitizeRecordPrefix(prefix) + "-" +
      base::NumberToString(base::Time::Now().InMillisecondsSinceUnixEpoch());
  base::FilePath final_path =
      dir.Append(base::FilePath::FromUTF8Unsafe(stem + "." + ext));
  base::FilePath temp_path =
      dir.Append(base::FilePath::FromUTF8Unsafe(stem + "." + ext + ".part"));
  base::WriteFile(temp_path, base::span<const uint8_t>());
  return {temp_path, final_path};
}

int64_t AppendRecordChunkBlocking(const base::FilePath& temp_path,
                                  const std::string& base64_chunk) {
  if (temp_path.empty() || base64_chunk.empty()) {
    return -1;
  }
  std::optional<std::vector<uint8_t>> bytes = base::Base64Decode(base64_chunk);
  if (!bytes.has_value()) {
    return -1;
  }
  if (!base::AppendToFile(temp_path, *bytes)) {
    return -1;
  }
  return static_cast<int64_t>(bytes->size());
}

base::FilePath FinishRecordSaveBlocking(const base::FilePath& temp_path,
                                        const base::FilePath& final_path) {
  if (temp_path.empty() || final_path.empty() || !base::PathExists(temp_path)) {
    return {};
  }
  if (!base::Move(temp_path, final_path)) {
    base::DeleteFile(temp_path);
    return {};
  }
  return final_path;
}

base::FilePath WriteRecordFileBlocking(const std::string& prefix,
                                       const std::string& ext,
                                       const std::string& base64_data) {
  std::optional<std::vector<uint8_t>> bytes = base::Base64Decode(base64_data);
  if (!bytes.has_value() || bytes->empty()) {
    return {};
  }
  base::FilePath dir = GetRecordingsDirBlocking();
  const std::string filename =
      SanitizeRecordPrefix(prefix) + "-" +
      base::NumberToString(base::Time::Now().InMillisecondsSinceUnixEpoch()) +
      "." + SanitizeRecordExt(ext);
  base::FilePath out = dir.Append(base::FilePath::FromUTF8Unsafe(filename));
  if (!base::WriteFile(out, *bytes)) {
    return {};
  }
  return out;
}

}  // namespace

MdrMessageHandler::MdrMessageHandler() = default;

MdrMessageHandler::~MdrMessageHandler() {
  if (file_dialog_) {
    file_dialog_->ListenerDestroyed();
    file_dialog_.reset();
  }
  for (const auto& [id, sess] : record_save_sessions_) {
    if (!sess.temp_path.empty()) {
      base::ThreadPool::PostTask(
          FROM_HERE, {base::MayBlock(), base::TaskPriority::BEST_EFFORT},
          base::BindOnce([](base::FilePath p) { base::DeleteFile(p); },
                         sess.temp_path));
    }
  }
  record_save_sessions_.clear();
}

void MdrMessageHandler::RegisterMessages() {
  web_ui()->RegisterMessageCallback(
      "mdr.rpc", base::BindRepeating(&MdrMessageHandler::HandleRpcMessage,
                                     base::Unretained(this)));
  web_ui()->RegisterMessageCallback(
      "mdrRpc", base::BindRepeating(&MdrMessageHandler::HandleRpcMessage,
                                    base::Unretained(this)));
}

void MdrMessageHandler::OnJavascriptAllowed() {
  if (MdrCoreService* core = GetCoreService()) {
    event_sub_ = core->AddEventListener(base::BindRepeating(
        &MdrMessageHandler::OnCoreEvent, weak_ptr_factory_.GetWeakPtr()));
    if (core->xray_telemetry() && web_ui() && web_ui()->GetWebContents()) {
      const GURL& url = web_ui()->GetWebContents()->GetLastCommittedURL();
      const GURL& visible_url = web_ui()->GetWebContents()->GetVisibleURL();
      const bool is_xray =
          (url.SchemeIs(kMdrScheme) && url.host() == kMdrXrayHost) ||
          (visible_url.SchemeIs(kMdrScheme) &&
           visible_url.host() == kMdrXrayHost);
      if (is_xray) {
        xray_sub_ = core->xray_telemetry()->Subscribe();
      }
    }
  }
}

void MdrMessageHandler::OnJavascriptDisallowed() {
  xray_sub_.Reset();
  event_sub_ = {};
  weak_ptr_factory_.InvalidateWeakPtrs();
}

void MdrMessageHandler::OnCoreEvent(const std::string& channel,
                                    const base::Value& payload) {
  if (!IsJavascriptAllowed()) {
    return;
  }
  base::DictValue evt;
  evt.Set("channel", channel);
  evt.Set("payload", payload.Clone());
  FireWebUIListener("mdr.event", evt);
}

void MdrMessageHandler::Resolve(const std::string& callback_id,
                                base::Value result) {
  if (!IsJavascriptAllowed() || callback_id.empty()) {
    return;
  }
  ResolveJavascriptCallback(base::Value(callback_id), result);
}

void MdrMessageHandler::Reject(const std::string& callback_id,
                               const std::string& error) {
  if (!IsJavascriptAllowed() || callback_id.empty()) {
    return;
  }
  RejectJavascriptCallback(base::Value(callback_id), base::Value(error));
}

Profile* MdrMessageHandler::GetProfile() {
  return web_ui() ? Profile::FromWebUI(web_ui()) : nullptr;
}

MdrCoreService* MdrMessageHandler::GetCoreService() {
  return MdrCoreServiceFactory::GetForProfile(GetProfile());
}

content::WebContents* MdrMessageHandler::FindTargetWebContents(int tab_id) {
  Profile* profile = GetProfile();
  if (!profile) {
    return nullptr;
  }
  ProfileBrowserCollection* collection =
      ProfileBrowserCollection::GetForProfile(profile);
  if (!collection) {
    return web_ui() ? web_ui()->GetWebContents() : nullptr;
  }

  content::WebContents* matched = nullptr;
  content::WebContents* fallback_active = nullptr;
  collection->ForEach(
      [&](BrowserWindowInterface* browser) {
        TabStripModel* model = browser ? browser->GetTabStripModel() : nullptr;
        if (!model) {
          return true;
        }
        if (!fallback_active) {
          fallback_active = model->GetActiveWebContents();
        }
        if (tab_id > 0) {
          for (int i = 0; i < model->count(); ++i) {
            content::WebContents* wc = model->GetWebContentsAt(i);
            if (wc && sessions::SessionTabHelper::IdForTab(wc).id() == tab_id) {
              matched = wc;
              return false;
            }
          }
        }
        return true;
      },
      BrowserCollection::Order::kActivation);

  if (matched) {
    return matched;
  }
  if (fallback_active) {
    return fallback_active;
  }
  return web_ui() ? web_ui()->GetWebContents() : nullptr;
}

void MdrMessageHandler::HandleRpcMessage(const base::ListValue& args) {
  AllowJavascript();
  if (args.size() < 2 || !args[0].is_string()) {
    return;
  }
  const std::string callback_id = args[0].GetString();
  std::string method;
  base::DictValue params;

  // Format A: [callbackId, method, paramsDict]  (mdr.rpc)
  if (args[1].is_string()) {
    method = args[1].GetString();
    if (args.size() >= 3 && args[2].is_dict()) {
      params = args[2].GetDict().Clone();
    }
  } else if (args[1].is_dict()) {
    // Format B: [callbackId, { method, params }] (mdrRpc)
    const base::DictValue& envelope = args[1].GetDict();
    if (const std::string* m = envelope.FindString("method")) {
      method = *m;
    }
    if (const base::DictValue* p = envelope.FindDict("params")) {
      params = p->Clone();
    }
  }

  if (method.empty()) {
    Reject(callback_id, "Missing RPC method");
    return;
  }
  DispatchRpc(callback_id, method, std::move(params));
}

void MdrMessageHandler::DispatchRpc(const std::string& callback_id,
                                    const std::string& method,
                                    base::DictValue params) {
  if (method.starts_with("settings.")) {
    if (HandleSettingsRpc(callback_id, method, std::move(params))) {
      return;
    }
  } else if (method.starts_with("db.")) {
    if (HandleDbRpc(callback_id, method, std::move(params))) {
      return;
    }
  } else if (method.starts_with("ai.")) {
    if (HandleAiRpc(callback_id, method, std::move(params))) {
      return;
    }
  } else if (method.starts_with("fs.")) {
    if (HandleFsRpc(callback_id, method, std::move(params))) {
      return;
    }
  } else if (method.starts_with("shields.") ||
             method.starts_with("net.shields.")) {
    if (HandleShieldsRpc(callback_id, method, std::move(params))) {
      return;
    }
  } else if (method.starts_with("shell.")) {
    if (HandleShellRpc(callback_id, method, std::move(params))) {
      return;
    }
  } else if (method.starts_with("memory.")) {
    if (HandleMemoryRpc(callback_id, method, std::move(params))) {
      return;
    }
  } else if (method.starts_with("sync.")) {
    if (HandleSyncRpc(callback_id, method, std::move(params))) {
      return;
    }
  } else if (method.starts_with("record.")) {
    if (HandleRecordRpc(callback_id, method, std::move(params))) {
      return;
    }
  } else if (method.starts_with("net.") || method.starts_with("proxy.") ||
             method.starts_with("rss.") || method.starts_with("hitokoto.") ||
             method.starts_with("browser.proxy.")) {
    if (HandleNetAndProxyRpc(callback_id, method, std::move(params))) {
      return;
    }
  } else if (method.starts_with("browser.")) {
    if (HandleBrowserRpc(callback_id, method, std::move(params))) {
      return;
    }
  } else if (method.starts_with("kernel.")) {
    std::string mapped;
    if (method == "kernel.setShader") {
      mapped = "browser.setShader";
    } else if (method == "kernel.setTimeDilation" ||
               method == "kernel.setDilation") {
      mapped = "browser.setDilation";
    } else if (method == "kernel.setGodMode" ||
               method == "kernel.toggleGodMode") {
      mapped = "browser.toggleGodMode";
    } else if (method == "kernel.setHud") {
      mapped = "browser.setHud";
    } else if (method == "kernel.setAudioGain" ||
               method == "kernel.setVoiceEnhance" ||
               method == "kernel.setAudio") {
      if (method == "kernel.setVoiceEnhance" && !params.Find("voiceBoost") &&
          !params.Find("voiceEnhance")) {
        if (auto en = params.FindBool("enabled")) {
          params.Set("voiceBoost", *en);
        }
      }
      mapped = "browser.setAudio";
    } else if (method == "kernel.getState") {
      mapped = "browser.kernelState";
    }
    if (!mapped.empty() &&
        HandleBrowserRpc(callback_id, mapped, std::move(params))) {
      return;
    }
  } else if (method == "overlay.close") {
    if (MdrCoreService* core = GetCoreService();
        core && core->shell_delegate()) {
      core->shell_delegate()->CloseCommandPalette(GetProfile());
    }
    Resolve(callback_id, base::Value());
    return;
  } else if (method == "page.executeAction") {
    const std::string action =
        NormalizePageActionName(FindStr(params, "action"));
    if (action == "eyeDropper") {
      if (MdrCoreService* core = GetCoreService();
          core && core->shell_delegate()) {
        core->shell_delegate()->StartNativeEyeDropper(GetProfile());
      }
      Resolve(callback_id, base::Value());
      return;
    }
    std::string payload_json = FindStr(params, "payloadJson");
    if (payload_json.empty()) {
      if (const base::Value* p = params.Find("payload")) {
        payload_json = p->is_string() ? p->GetString()
                                      : base::WriteJson(*p).value_or("{}");
      } else {
        payload_json = "{}";
      }
    }
    if (content::WebContents* wc =
            FindTargetWebContents(FindInt(params, "tabId", 0))) {
      MdrTabHelper::GetOrCreateForWebContents(wc)->ExecutePageAction(
          action, payload_json);
    }
    Resolve(callback_id, base::Value());
    return;
  }

  Reject(callback_id, "Unknown RPC method: " + method);
}

// ── 1. settings.* ───────────────────────────────────────────────────────────

bool MdrMessageHandler::HandleSettingsRpc(const std::string& callback_id,
                                          const std::string& method,
                                          base::DictValue params) {
  Profile* profile = GetProfile();
  MdrCoreService* core = GetCoreService();
  PrefService* pref_service = profile ? profile->GetPrefs() : nullptr;
  if (!core || !pref_service) {
    Reject(callback_id, "Profile service unavailable");
    return true;
  }

  if (method == "settings.getAll") {
    base::DictValue snap = prefs::GetSettingsSnapshot(pref_service);
    AttachChromeColors(snap, web_ui());
    Resolve(callback_id, base::Value(std::move(snap)));
    return true;
  }
  if (method == "settings.update") {
    base::DictValue patch;
    if (const base::DictValue* p = params.FindDict("patch")) {
      patch = p->Clone();
    } else {
      patch = std::move(params);
    }
    base::DictValue next = prefs::UpdateSettingsSnapshot(pref_service, patch);
    if (patch.FindDict("shields")) {
      core->SyncShieldsFromPrefs();
    }
    if (patch.FindDict("memorySaver") && core->memory_saver_service()) {
      core->memory_saver_service()->SyncFromSettingsSnapshot(next);
    }
    if (core->shell_delegate()) {
      core->shell_delegate()->OnSettingsChanged(profile, next);
      if (const base::ListValue* layout = next.FindList("toolbarLayout")) {
        core->shell_delegate()->OnToolbarLayoutChanged(profile, *layout);
      }
    }
    AttachChromeColors(next, web_ui());
    core->BroadcastEvent("settings:changed", base::Value(next.Clone()));
    Resolve(callback_id, base::Value(std::move(next)));
    return true;
  }
  if (method == "settings.getTheme") {
    base::DictValue snap = prefs::GetSettingsSnapshot(pref_service);
    if (base::DictValue* theme = snap.FindDict("theme")) {
      Resolve(callback_id, base::Value(std::move(*theme)));
    } else {
      Resolve(callback_id, base::Value(base::DictValue()));
    }
    return true;
  }
  if (method == "settings.setTheme") {
    base::DictValue patch;
    if (const base::DictValue* t = params.FindDict("theme")) {
      patch.Set("theme", t->Clone());
    }
    base::DictValue next = prefs::UpdateSettingsSnapshot(pref_service, patch);
    if (core->shell_delegate()) {
      core->shell_delegate()->OnSettingsChanged(profile, next);
    }
    AttachChromeColors(next, web_ui());
    core->BroadcastEvent("settings:changed", base::Value(next.Clone()));
    if (base::DictValue* theme = next.FindDict("theme")) {
      Resolve(callback_id, base::Value(std::move(*theme)));
    } else {
      Resolve(callback_id, base::Value(base::DictValue()));
    }
    return true;
  }
  if (method == "settings.getFonts") {
    base::DictValue snap = prefs::GetSettingsSnapshot(pref_service);
    if (base::DictValue* fonts = snap.FindDict("fonts")) {
      Resolve(callback_id, base::Value(std::move(*fonts)));
    } else {
      Resolve(callback_id, base::Value(base::DictValue()));
    }
    return true;
  }
  if (method == "settings.setFonts") {
    base::DictValue patch;
    if (const base::DictValue* f = params.FindDict("fonts")) {
      patch.Set("fonts", f->Clone());
    }
    base::DictValue next = prefs::UpdateSettingsSnapshot(pref_service, patch);
    if (core->shell_delegate()) {
      core->shell_delegate()->OnSettingsChanged(profile, next);
    }
    AttachChromeColors(next, web_ui());
    core->BroadcastEvent("settings:changed", base::Value(next.Clone()));
    if (base::DictValue* fonts = next.FindDict("fonts")) {
      Resolve(callback_id, base::Value(std::move(*fonts)));
    } else {
      Resolve(callback_id, base::Value(base::DictValue()));
    }
    return true;
  }
  if (method == "settings.setToolbarLayout") {
    base::ListValue layout;
    if (const base::ListValue* l = params.FindList("layout")) {
      layout = l->Clone();
    } else if (const base::ListValue* items = params.FindList("items")) {
      layout = items->Clone();
    }
    base::DictValue patch;
    patch.Set("toolbarLayout", layout.Clone());
    base::DictValue next = prefs::UpdateSettingsSnapshot(pref_service, patch);
    if (core->shell_delegate()) {
      core->shell_delegate()->OnToolbarLayoutChanged(profile, layout);
    }
    core->BroadcastEvent("settings:changed", base::Value(std::move(next)));
    Resolve(callback_id, base::Value(std::move(layout)));
    return true;
  }
  if (method == "settings.setPageAgentPrefs") {
    base::DictValue patch;
    if (const base::DictValue* inner = params.FindDict("prefs")) {
      patch.Set("pageAgent", inner->Clone());
    } else {
      patch.Set("pageAgent", std::move(params));
    }
    base::DictValue next = prefs::UpdateSettingsSnapshot(pref_service, patch);
    core->BroadcastEvent("settings:changed", base::Value(next.Clone()));
    Resolve(callback_id, base::Value(std::move(next)));
    return true;
  }
  if (method == "settings.importCustomFont") {
    base::ListValue filters;
    filters.Append("ttf");
    filters.Append("otf");
    filters.Append("woff2");
    OpenNativeFileDialog(callback_id, &filters, PendingDialogKind::kCustomFont);
    return true;
  }
  if (method == "settings.getSitePrefs") {
    core->db()
        .AsyncCall(&MdrDatabase::GetSitePref)
        .WithArgs(FindStr(params, "host"))
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::DictValue result) {
              if (self) {
                self->Resolve(cb_id, base::Value(std::move(result)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }
  if (method == "settings.setSitePrefs") {
    base::DictValue pref = params.FindDict("pref")
                               ? params.FindDict("pref")->Clone()
                               : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::SetSitePref)
        .WithArgs(std::move(pref))
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::DictValue result) {
              if (self) {
                if (MdrCoreService* c = self->GetCoreService()) {
                  c->RefreshRuntimeRules();
                }
                self->Resolve(cb_id, base::Value(std::move(result)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }
  if (method == "settings.deleteSitePrefs") {
    core->db()
        .AsyncCall(&MdrDatabase::DeleteSitePref)
        .WithArgs(FindStr(params, "host"))
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               bool ok) {
              if (self) {
                if (MdrCoreService* c = self->GetCoreService()) {
                  c->RefreshRuntimeRules();
                }
                self->Resolve(cb_id, base::Value(ok));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }
  return false;
}

// ── 2. db.* ─────────────────────────────────────────────────────────────────

bool MdrMessageHandler::HandleDbRpc(const std::string& callback_id,
                                    const std::string& method,
                                    base::DictValue params) {
  MdrCoreService* core = GetCoreService();
  if (!core) {
    Reject(callback_id, "Database unavailable");
    return true;
  }

  auto reply_list = base::BindOnce(
      [](base::WeakPtr<MdrMessageHandler> weak, std::string cb_id,
         base::ListValue v) {
        if (weak) {
          weak->Resolve(cb_id, base::Value(std::move(v)));
        }
      },
      weak_ptr_factory_.GetWeakPtr(), callback_id);
  auto reply_dict = base::BindOnce(
      [](base::WeakPtr<MdrMessageHandler> weak, std::string cb_id,
         base::DictValue v) {
        if (weak) {
          weak->Resolve(cb_id, base::Value(std::move(v)));
        }
      },
      weak_ptr_factory_.GetWeakPtr(), callback_id);
  auto reply_bool_null = base::BindOnce(
      [](base::WeakPtr<MdrMessageHandler> weak, std::string cb_id,
         bool /*ok*/) {
        if (weak) {
          weak->Resolve(cb_id, base::Value());
        }
      },
      weak_ptr_factory_.GetWeakPtr(), callback_id);
  auto reply_dict_refresh = base::BindOnce(
      [](base::WeakPtr<MdrMessageHandler> weak, std::string cb_id,
         base::DictValue v) {
        if (weak) {
          if (MdrCoreService* c = weak->GetCoreService()) {
            c->RefreshRuntimeRules();
          }
          weak->Resolve(cb_id, base::Value(std::move(v)));
        }
      },
      weak_ptr_factory_.GetWeakPtr(), callback_id);
  auto reply_bool_refresh = base::BindOnce(
      [](base::WeakPtr<MdrMessageHandler> weak, std::string cb_id,
         bool /*ok*/) {
        if (weak) {
          if (MdrCoreService* c = weak->GetCoreService()) {
            c->RefreshRuntimeRules();
          }
          weak->Resolve(cb_id, base::Value());
        }
      },
      weak_ptr_factory_.GetWeakPtr(), callback_id);

  // Annotations
  if (method == "db.annotations.list") {
    core->db()
        .AsyncCall(&MdrDatabase::ListAnnotations)
        .WithArgs(FindStr(params, "docHash"))
        .Then(std::move(reply_list));
    return true;
  }
  if (method == "db.annotations.upsert") {
    base::DictValue item = params.FindDict("item")
                               ? params.FindDict("item")->Clone()
                               : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::UpsertAnnotation)
        .WithArgs(std::move(item))
        .Then(std::move(reply_dict));
    return true;
  }
  if (method == "db.annotations.remove") {
    core->db()
        .AsyncCall(&MdrDatabase::RemoveAnnotation)
        .WithArgs(FindStr(params, "id"))
        .Then(std::move(reply_bool_null));
    return true;
  }
  if (method == "db.annotations.exportMarkdown") {
    core->db()
        .AsyncCall(&MdrDatabase::ExportAnnotationsMarkdown)
        .WithArgs(FindStr(params, "docHash"))
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               std::string md) {
              if (self) {
                self->Resolve(cb_id, base::Value(std::move(md)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  // History FTS5
  if (method == "db.history.searchFts") {
    core->db()
        .AsyncCall(&MdrDatabase::SearchHistoryFts)
        .WithArgs(FindStr(params, "query"), FindInt(params, "limit", 30))
        .Then(std::move(reply_list));
    return true;
  }
  if (method == "db.history.indexPage") {
    base::DictValue entry = params.FindDict("entry")
                                ? params.FindDict("entry")->Clone()
                                : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::IndexHistoryPage)
        .WithArgs(std::move(entry))
        .Then(std::move(reply_bool_null));
    return true;
  }

  // Patches
  if (method == "db.patches.list") {
    core->db()
        .AsyncCall(&MdrDatabase::ListPatches)
        .WithArgs(FindStr(params, "host"))
        .Then(std::move(reply_list));
    return true;
  }
  if (method == "db.patches.upsert") {
    base::DictValue patch = params.FindDict("patch")
                                ? params.FindDict("patch")->Clone()
                                : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::UpsertPatch)
        .WithArgs(std::move(patch))
        .Then(std::move(reply_dict_refresh));
    return true;
  }
  if (method == "db.patches.remove") {
    core->db()
        .AsyncCall(&MdrDatabase::RemovePatch)
        .WithArgs(FindStr(params, "id"))
        .Then(std::move(reply_bool_refresh));
    return true;
  }

  // UserScripts & GM KV
  if (method == "db.scripts.list") {
    core->db()
        .AsyncCall(&MdrDatabase::ListScripts)
        .Then(std::move(reply_list));
    return true;
  }
  if (method == "db.scripts.upsert") {
    base::DictValue script = params.FindDict("script")
                                 ? params.FindDict("script")->Clone()
                                 : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::UpsertScript)
        .WithArgs(std::move(script))
        .Then(std::move(reply_dict_refresh));
    return true;
  }
  if (method == "db.scripts.remove") {
    core->db()
        .AsyncCall(&MdrDatabase::RemoveScript)
        .WithArgs(FindStr(params, "id"))
        .Then(std::move(reply_bool_refresh));
    return true;
  }
  if (method == "db.scripts.toggle") {
    core->db()
        .AsyncCall(&MdrDatabase::ToggleScript)
        .WithArgs(FindStr(params, "id"), params.FindBool("enabled").value_or(true))
        .Then(std::move(reply_bool_refresh));
    return true;
  }
  if (method == "db.scripts.getValue") {
    core->db()
        .AsyncCall(&MdrDatabase::GetScriptValue)
        .WithArgs(FindStr(params, "scriptId"), FindStr(params, "key"))
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               std::optional<std::string> v) {
              if (self) {
                self->Resolve(cb_id,
                              v.has_value() ? base::Value(std::move(*v))
                                            : base::Value());
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }
  if (method == "db.scripts.getValues") {
    core->db()
        .AsyncCall(&MdrDatabase::ListScriptValues)
        .WithArgs(FindStr(params, "scriptId"))
        .Then(std::move(reply_dict));
    return true;
  }
  if (method == "db.scripts.setValue") {
    const std::string script_id = FindStr(params, "scriptId");
    const std::string key = FindStr(params, "key");
    const std::string val = FindStr(params, "value");
    core->UpdateCachedScriptValue(script_id, key, val);
    core->db()
        .AsyncCall(&MdrDatabase::SetScriptValue)
        .WithArgs(script_id, key, val)
        .Then(std::move(reply_bool_null));
    return true;
  }

  // Site Prefs
  if (method == "db.sitePrefs.get") {
    core->db()
        .AsyncCall(&MdrDatabase::GetSitePref)
        .WithArgs(FindStr(params, "host"))
        .Then(std::move(reply_dict));
    return true;
  }
  if (method == "db.sitePrefs.set") {
    base::DictValue pref = params.FindDict("pref")
                               ? params.FindDict("pref")->Clone()
                               : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::SetSitePref)
        .WithArgs(std::move(pref))
        .Then(std::move(reply_dict_refresh));
    return true;
  }
  if (method == "db.sitePrefs.delete") {
    core->db()
        .AsyncCall(&MdrDatabase::DeleteSitePref)
        .WithArgs(FindStr(params, "host"))
        .Then(std::move(reply_bool_refresh));
    return true;
  }

  // Multi-Account Containers (db.* aliases)
  if (method == "db.containers.list") {
    core->db()
        .AsyncCall(&MdrDatabase::ListContainers)
        .Then(std::move(reply_list));
    return true;
  }
  if (method == "db.containers.upsert") {
    base::DictValue prof = params.FindDict("profile")
                               ? params.FindDict("profile")->Clone()
                               : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::UpsertContainer)
        .WithArgs(std::move(prof))
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::ListValue list) {
              if (self) {
                if (MdrCoreService* c = self->GetCoreService();
                    c && c->shell_delegate()) {
                  c->shell_delegate()->RefreshContainers(self->GetProfile());
                }
                self->Resolve(cb_id, base::Value(std::move(list)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }
  if (method == "db.containers.delete") {
    core->db()
        .AsyncCall(&MdrDatabase::DeleteContainer)
        .WithArgs(FindStr(params, "id"))
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::ListValue list) {
              if (self) {
                if (MdrCoreService* c = self->GetCoreService();
                    c && c->shell_delegate()) {
                  c->shell_delegate()->RefreshContainers(self->GetProfile());
                }
                self->Resolve(cb_id, base::Value(std::move(list)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  // Clippings
  if (method == "db.clippings.list") {
    core->db()
        .AsyncCall(&MdrDatabase::ListClippings)
        .Then(std::move(reply_list));
    return true;
  }
  if (method == "db.clippings.add") {
    base::DictValue clip = params.FindDict("clip")
                               ? params.FindDict("clip")->Clone()
                               : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::AddClipping)
        .WithArgs(std::move(clip))
        .Then(std::move(reply_dict));
    return true;
  }
  if (method == "db.clippings.remove") {
    core->db()
        .AsyncCall(&MdrDatabase::RemoveClipping)
        .WithArgs(FindStr(params, "id"))
        .Then(std::move(reply_bool_null));
    return true;
  }

  // Anki
  if (method == "db.anki.listDue") {
    core->db()
        .AsyncCall(&MdrDatabase::ListDueAnki)
        .WithArgs(FindInt(params, "limit", 20))
        .Then(std::move(reply_list));
    return true;
  }
  if (method == "db.anki.listAll") {
    core->db()
        .AsyncCall(&MdrDatabase::ListAllAnki)
        .Then(std::move(reply_list));
    return true;
  }
  if (method == "db.anki.upsert") {
    base::DictValue card = params.FindDict("card")
                               ? params.FindDict("card")->Clone()
                               : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::UpsertAnki)
        .WithArgs(std::move(card))
        .Then(std::move(reply_dict));
    return true;
  }
  if (method == "db.anki.review") {
    core->db()
        .AsyncCall(&MdrDatabase::ReviewAnki)
        .WithArgs(FindStr(params, "id"), FindInt(params, "grade", 3))
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               std::optional<base::DictValue> card) {
              if (self) {
                self->Resolve(cb_id,
                              card.has_value() ? base::Value(std::move(*card))
                                               : base::Value());
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  // Feeds
  if (method == "db.feeds.listFeeds") {
    core->db()
        .AsyncCall(&MdrDatabase::ListFeeds)
        .Then(std::move(reply_list));
    return true;
  }
  if (method == "db.feeds.addFeed") {
    base::DictValue feed = params.FindDict("feed")
                               ? params.FindDict("feed")->Clone()
                               : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::AddFeed)
        .WithArgs(std::move(feed))
        .Then(std::move(reply_dict));
    return true;
  }
  if (method == "db.feeds.removeFeed") {
    core->db()
        .AsyncCall(&MdrDatabase::RemoveFeed)
        .WithArgs(FindStr(params, "id"))
        .Then(std::move(reply_bool_null));
    return true;
  }
  if (method == "db.feeds.listItems") {
    core->db()
        .AsyncCall(&MdrDatabase::ListFeedItems)
        .WithArgs(FindStr(params, "feedId"))
        .Then(std::move(reply_list));
    return true;
  }
  if (method == "db.feeds.markRead") {
    core->db()
        .AsyncCall(&MdrDatabase::MarkFeedItemRead)
        .WithArgs(FindStr(params, "id"), params.FindBool("read").value_or(true))
        .Then(std::move(reply_bool_null));
    return true;
  }

  // Bench
  if (method == "db.bench.record") {
    base::DictValue entry = params.FindDict("entry")
                                ? params.FindDict("entry")->Clone()
                                : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::RecordBench)
        .WithArgs(std::move(entry))
        .Then(std::move(reply_dict));
    return true;
  }
  if (method == "db.bench.history") {
    core->db()
        .AsyncCall(&MdrDatabase::ListBenchHistory)
        .WithArgs(FindStr(params, "test"))
        .Then(std::move(reply_list));
    return true;
  }

  // Workspaces
  if (method == "db.workspaces.list") {
    core->db()
        .AsyncCall(&MdrDatabase::ListWorkspaces)
        .Then(std::move(reply_list));
    return true;
  }
  if (method == "db.workspaces.save") {
    base::DictValue ws =
        params.FindDict("ws") ? params.FindDict("ws")->Clone() : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::SaveWorkspace)
        .WithArgs(std::move(ws))
        .Then(std::move(reply_dict));
    return true;
  }
  if (method == "db.workspaces.remove") {
    core->db()
        .AsyncCall(&MdrDatabase::RemoveWorkspace)
        .WithArgs(FindStr(params, "id"))
        .Then(std::move(reply_bool_null));
    return true;
  }

  // Roadmap
  if (method == "db.roadmap.getGraph") {
    core->db()
        .AsyncCall(&MdrDatabase::GetRoadmapGraph)
        .Then(std::move(reply_list));
    return true;
  }
  if (method == "db.roadmap.setNodeStatus") {
    core->db()
        .AsyncCall(&MdrDatabase::SetRoadmapNodeStatus)
        .WithArgs(FindStr(params, "id"), FindStr(params, "status", "todo"))
        .Then(std::move(reply_list));
    return true;
  }
  if (method == "db.roadmap.upsertNode") {
    base::DictValue node = params.FindDict("node")
                               ? params.FindDict("node")->Clone()
                               : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::UpsertRoadmapNode)
        .WithArgs(std::move(node))
        .Then(std::move(reply_list));
    return true;
  }

  // Books
  if (method == "db.books.list") {
    core->db()
        .AsyncCall(&MdrDatabase::ListBooks)
        .Then(std::move(reply_list));
    return true;
  }
  if (method == "db.books.upsert") {
    base::DictValue book = params.FindDict("book")
                               ? params.FindDict("book")->Clone()
                               : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::UpsertBook)
        .WithArgs(std::move(book))
        .Then(std::move(reply_dict));
    return true;
  }
  if (method == "db.books.remove") {
    core->db()
        .AsyncCall(&MdrDatabase::RemoveBook)
        .WithArgs(FindStr(params, "path"))
        .Then(std::move(reply_bool_null));
    return true;
  }

  // Quotes
  if (method == "db.quotes.list") {
    core->db()
        .AsyncCall(&MdrDatabase::ListQuotes)
        .Then(std::move(reply_list));
    return true;
  }
  if (method == "db.quotes.add") {
    base::DictValue quote = params.FindDict("quote")
                                ? params.FindDict("quote")->Clone()
                                : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::AddQuote)
        .WithArgs(std::move(quote))
        .Then(std::move(reply_dict));
    return true;
  }
  if (method == "db.quotes.random") {
    core->db()
        .AsyncCall(&MdrDatabase::RandomQuote)
        .WithArgs(FindStr(params, "category"))
        .Then(std::move(reply_dict));
    return true;
  }

  // Pad notes
  if (method == "db.pad.list") {
    core->db()
        .AsyncCall(&MdrDatabase::ListPadNotes)
        .Then(std::move(reply_list));
    return true;
  }
  if (method == "db.pad.upsert") {
    base::DictValue note = params.FindDict("note")
                               ? params.FindDict("note")->Clone()
                               : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::UpsertPadNote)
        .WithArgs(std::move(note))
        .Then(std::move(reply_dict));
    return true;
  }
  if (method == "db.pad.remove") {
    core->db()
        .AsyncCall(&MdrDatabase::RemovePadNote)
        .WithArgs(FindStr(params, "id"))
        .Then(std::move(reply_bool_null));
    return true;
  }

  // Glossary
  if (method == "db.glossary.list") {
    core->db()
        .AsyncCall(&MdrDatabase::ListGlossary)
        .Then(std::move(reply_list));
    return true;
  }
  if (method == "db.glossary.upsert") {
    base::DictValue entry = params.FindDict("entry")
                                ? params.FindDict("entry")->Clone()
                                : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::UpsertGlossary)
        .WithArgs(std::move(entry))
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::DictValue saved) {
              if (!self) {
                return;
              }
              if (MdrCoreService* c = self->GetCoreService()) {
                c->BroadcastEvent("glossary:changed",
                                  base::Value(base::DictValue()));
              }
              self->Resolve(cb_id, base::Value(std::move(saved)));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }
  if (method == "db.glossary.remove") {
    core->db()
        .AsyncCall(&MdrDatabase::RemoveGlossary)
        .WithArgs(FindStr(params, "term"))
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               bool /*ok*/) {
              if (!self) {
                return;
              }
              if (MdrCoreService* c = self->GetCoreService()) {
                c->BroadcastEvent("glossary:changed",
                                  base::Value(base::DictValue()));
              }
              self->Resolve(cb_id, base::Value());
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  // Generic preferences KV
  if (method == "db.preferences.get") {
    core->db()
        .AsyncCall(&MdrDatabase::GetPreference)
        .WithArgs(FindStr(params, "key"))
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::Value val) {
              if (self) {
                self->Resolve(cb_id, std::move(val));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }
  if (method == "db.preferences.set") {
    const std::string key = FindStr(params, "key");
    base::Value val;
    if (const base::Value* found = params.Find("value")) {
      val = found->Clone();
    }
    core->db()
        .AsyncCall(&MdrDatabase::SetPreference)
        .WithArgs(key, std::move(val))
        .Then(std::move(reply_bool_null));
    return true;
  }

  return false;
}

// ── 3. ai.* ─────────────────────────────────────────────────────────────────

bool MdrMessageHandler::HandleAiRpc(const std::string& callback_id,
                                    const std::string& method,
                                    base::DictValue params) {
  Profile* profile = GetProfile();
  MdrCoreService* core = GetCoreService();
  PrefService* pref_service = profile ? profile->GetPrefs() : nullptr;
  if (!core || !pref_service) {
    Reject(callback_id, "AI service unavailable");
    return true;
  }

  if (method == "ai.listProviders") {
    core->db()
        .AsyncCall(&MdrDatabase::ListAiProvidersPublic)
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::ListValue list) {
              if (self) {
                self->Resolve(cb_id, base::Value(std::move(list)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "ai.saveProvider") {
    base::DictValue provider = params.FindDict("provider")
                                   ? params.FindDict("provider")->Clone()
                                   : base::DictValue();
    std::string raw_key = FindStr(params, "apiKey");
    core->secret_store()->EnsureReady(base::BindOnce(
        [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
           base::DictValue prov, std::string key) {
          if (!self) {
            return;
          }
          MdrCoreService* c = self->GetCoreService();
          if (!c) {
            self->Reject(cb_id, "Core service unavailable");
            return;
          }
          std::optional<std::vector<uint8_t>> encrypted;
          std::string masked;
          if (!key.empty()) {
            encrypted = c->secret_store()->EncryptString(key);
            masked = MdrSecretStore::MaskSecret(key);
          }
          c->db()
              .AsyncCall(&MdrDatabase::SaveAiProvider)
              .WithArgs(std::move(prov), std::move(encrypted),
                        std::move(masked))
              .Then(base::BindOnce(
                  [](base::WeakPtr<MdrMessageHandler> h, std::string id,
                     base::DictValue saved) {
                    if (h) {
                      h->Resolve(id, base::Value(std::move(saved)));
                    }
                  },
                  self, std::move(cb_id)));
        },
        weak_ptr_factory_.GetWeakPtr(), callback_id, std::move(provider),
        std::move(raw_key)));
    return true;
  }

  if (method == "ai.removeProvider") {
    core->db()
        .AsyncCall(&MdrDatabase::RemoveAiProvider)
        .WithArgs(FindStr(params, "id"))
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               bool /*ok*/) {
              if (self) {
                self->Resolve(cb_id, base::Value());
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "ai.getRouting") {
    Resolve(callback_id, base::Value(prefs::GetAiRoutingConfig(pref_service)));
    return true;
  }

  if (method == "ai.setRouting") {
    base::DictValue routing = params.FindDict("routing")
                                  ? params.FindDict("routing")->Clone()
                                  : std::move(params);
    Resolve(callback_id,
            base::Value(prefs::SetAiRoutingConfig(pref_service, routing)));
    return true;
  }

  if (method == "ai.getUsage") {
    core->db()
        .AsyncCall(&MdrDatabase::GetAiUsageSummary)
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::DictValue usage) {
              if (self) {
                self->Resolve(cb_id, base::Value(std::move(usage)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "ai.consumePendingSelection") {
    if (auto pending = core->ConsumePendingSelectionTranslate()) {
      Resolve(callback_id, base::Value(std::move(*pending)));
    } else {
      Resolve(callback_id, base::Value());
    }
    return true;
  }

  if (method == "ai.chat" || method == "ai.translate") {
    const bool is_translate = (method == "ai.translate");
    const std::string text_to_translate = FindStr(params, "text");
    const std::string target_lang = FindStr(params, "targetLang", "zh-CN");
    const std::string stream_id = FindStr(params, "streamId");
    const std::string explicit_provider_id = FindStr(params, "providerId");
    const std::string task =
        FindStr(params, "task", is_translate ? "translate" : "reasoning");

    std::string translate_cache_key;
    std::vector<MdrAiChatMessage> messages;
    if (is_translate) {
      std::string sys =
          "You are a precise technical translator. Translate the user text "
          "into " +
          target_lang +
          " preserving technical terms, code identifiers, and math notation. "
          "Return ONLY the translated text.";
      std::string glossary_sig;
      if (const base::DictValue* glossary = params.FindDict("glossary")) {
        if (!glossary->empty()) {
          sys.append("\nPreferred terminology:\n");
          for (const auto [k, v] : *glossary) {
            if (v.is_string()) {
              sys.append("- ").append(k).append(" => ").append(v.GetString()).append("\n");
              glossary_sig.append(k).append("=").append(v.GetString()).append(";");
            }
          }
        }
      }
      if (!text_to_translate.empty()) {
        std::string raw_key = target_lang + "|";
        if (!glossary_sig.empty()) {
          raw_key.append("g:").append(glossary_sig).append("|");
        }
        raw_key.append(text_to_translate);
        translate_cache_key =
            base::HexEncodeLower(base::SHA1Hash(base::as_byte_span(raw_key)));
      }
      messages.push_back({"system", std::move(sys)});
      messages.push_back({"user", text_to_translate});
    } else if (const base::ListValue* list = params.FindList("messages")) {
      for (const auto& item : *list) {
        if (const base::DictValue* d = item.GetIfDict()) {
          messages.push_back(
              {FindStr(*d, "role", "user"), FindStr(*d, "content")});
        }
      }
    }

    auto start_chat = base::BindOnce(
        [](base::WeakPtr<MdrMessageHandler> weak, std::string cb_id,
           bool translate_flag, std::string text_orig, std::string tgt_lang,
           std::string cache_key_str, std::string sid_str,
           std::string explicit_pid, std::string task_name,
           std::vector<MdrAiChatMessage> chat_messages,
           std::optional<std::string> cached_translation) {
          if (!weak) {
            return;
          }
          if (translate_flag && cached_translation.has_value()) {
            base::DictValue res;
            res.Set("translated", std::move(*cached_translation));
            res.Set("cached", true);
            weak->Resolve(cb_id, base::Value(std::move(res)));
            return;
          }

          MdrCoreService* c = weak->GetCoreService();
          PrefService* ps =
              weak->GetProfile() ? weak->GetProfile()->GetPrefs() : nullptr;
          if (!c || !ps || !c->http_gateway()) {
            weak->Reject(cb_id, "AI gateway unavailable");
            return;
          }

          base::DictValue routing = prefs::GetAiRoutingConfig(ps);
          std::vector<std::string> order;
          if (!explicit_pid.empty()) {
            order.push_back(explicit_pid);
          } else if (const std::string* primary = routing.FindString(task_name)) {
            if (!primary->empty()) {
              order.push_back(*primary);
            }
          }
          if (const base::ListValue* fb = routing.FindList("fallback")) {
            for (const auto& v : *fb) {
              if (v.is_string() && !v.GetString().empty()) {
                order.push_back(v.GetString());
              }
            }
          }

          c->secret_store()->EnsureReady(base::BindOnce(
              [](base::WeakPtr<MdrMessageHandler> self, std::string cb_inner,
                 bool translate_mode, std::string orig_text, std::string lang,
                 std::string cache_k, std::string sid,
                 std::vector<std::string> provider_order,
                 std::vector<MdrAiChatMessage> msgs) {
                if (!self) {
                  return;
                }
                MdrCoreService* core_svc = self->GetCoreService();
                if (!core_svc) {
                  return;
                }
                core_svc->db()
                    .AsyncCall(&MdrDatabase::ListAiProvidersWithSecrets)
                    .Then(base::BindOnce(
                        [](base::WeakPtr<MdrMessageHandler> h, std::string id,
                           bool translate, std::string src_text,
                           std::string tgt_lang_inner, std::string cache_key_in,
                           std::string stream_key,
                           std::vector<std::string> order_ids,
                           std::vector<MdrAiChatMessage> chat_msgs,
                           std::vector<MdrAiProviderSecretRow> rows) {
                          if (!h) {
                            return;
                          }
                          MdrCoreService* svc = h->GetCoreService();
                          if (!svc || !svc->http_gateway()) {
                            h->Reject(id, "AI gateway unavailable");
                            return;
                          }

                          auto make_target = [&](const MdrAiProviderSecretRow& r) {
                            MdrAiTarget t;
                            t.id = r.id;
                            t.kind = r.kind;
                            t.base_url = r.base_url;
                            t.model = r.model;
                            if (!r.encrypted_key.empty()) {
                              if (auto dec = svc->secret_store()->DecryptData(
                                      r.encrypted_key)) {
                                t.api_key = std::move(*dec);
                              }
                            }
                            return t;
                          };

                          std::vector<MdrAiTarget> targets;
                          auto add_by_id = [&](const std::string& pid) {
                            for (const auto& r : rows) {
                              if (r.id == pid && r.enabled) {
                                bool dup = false;
                                for (const auto& existing : targets) {
                                  if (existing.id == r.id) {
                                    dup = true;
                                    break;
                                  }
                                }
                                if (!dup) {
                                  targets.push_back(make_target(r));
                                }
                              }
                            }
                          };

                          for (const auto& pid : order_ids) {
                            add_by_id(pid);
                          }
                          for (const auto& r : rows) {
                            if (r.enabled) {
                              add_by_id(r.id);
                            }
                          }

                          auto chunk_cb = base::BindRepeating(
                              [](base::WeakPtr<MdrMessageHandler> handler,
                                 std::string s_id, const std::string& delta) {
                                if (!handler || s_id.empty()) {
                                  return;
                                }
                                if (MdrCoreService* cs = handler->GetCoreService()) {
                                  base::DictValue payload;
                                  payload.Set("streamId", s_id);
                                  payload.Set("delta", delta);
                                  payload.Set("done", false);
                                  cs->BroadcastEvent(
                                      "ai:chunk",
                                      base::Value(std::move(payload)));
                                }
                              },
                              h, stream_key);

                          svc->http_gateway()->StreamAiChat(
                              std::move(targets), std::move(chat_msgs),
                              std::move(chunk_cb),
                              base::BindOnce(
                                  [](base::WeakPtr<MdrMessageHandler> handler,
                                     std::string cb, bool is_trans,
                                     std::string orig, std::string lang_code,
                                     std::string put_cache_key,
                                     std::string s_id, MdrAiChatResult result) {
                                    if (!handler) {
                                      return;
                                    }
                                    MdrCoreService* cs = handler->GetCoreService();
                                    if (!s_id.empty() && cs) {
                                      base::DictValue done_evt;
                                      done_evt.Set("streamId", s_id);
                                      done_evt.Set("delta", "");
                                      done_evt.Set("done", true);
                                      done_evt.Set("promptTokens",
                                                   result.prompt_tokens);
                                      done_evt.Set("completionTokens",
                                                   result.completion_tokens);
                                      if (!result.error.empty()) {
                                        done_evt.Set("error", result.error);
                                      }
                                      cs->BroadcastEvent(
                                          "ai:chunk",
                                          base::Value(std::move(done_evt)));
                                    }
                                    if (!result.error.empty() &&
                                        result.text.empty()) {
                                      handler->Reject(cb, result.error);
                                      return;
                                    }
                                    if (cs && (result.prompt_tokens > 0 ||
                                               result.completion_tokens > 0)) {
                                      cs->db()
                                          .AsyncCall(base::IgnoreResult(
                                              &MdrDatabase::RecordAiUsage))
                                          .WithArgs(result.provider_id,
                                                    result.prompt_tokens,
                                                    result.completion_tokens);
                                    }
                                    if (is_trans) {
                                      if (cs && !orig.empty() &&
                                          !result.text.empty() &&
                                          !put_cache_key.empty()) {
                                        cs->db()
                                            .AsyncCall(base::IgnoreResult(
                                                &MdrDatabase::PutCachedTranslation))
                                            .WithArgs(put_cache_key, lang_code,
                                                      result.text);
                                      }
                                      base::DictValue out;
                                      out.Set("translated",
                                              std::move(result.text));
                                      out.Set("cached", false);
                                      handler->Resolve(
                                          cb, base::Value(std::move(out)));
                                    } else {
                                      base::DictValue out;
                                      out.Set("text", std::move(result.text));
                                      out.Set("promptTokens",
                                              result.prompt_tokens);
                                      out.Set("completionTokens",
                                              result.completion_tokens);
                                      handler->Resolve(
                                          cb, base::Value(std::move(out)));
                                    }
                                  },
                                  h, id, translate, std::move(src_text),
                                  std::move(tgt_lang_inner),
                                  std::move(cache_key_in),
                                  std::move(stream_key)));
                        },
                        self, std::move(cb_inner), translate_mode,
                        std::move(orig_text), std::move(lang),
                        std::move(cache_k), std::move(sid),
                        std::move(provider_order), std::move(msgs)));
              },
              weak, std::move(cb_id), translate_flag, std::move(text_orig),
              std::move(tgt_lang), std::move(cache_key_str), std::move(sid_str),
              std::move(order), std::move(chat_messages)));
        },
        weak_ptr_factory_.GetWeakPtr(), callback_id, is_translate,
        text_to_translate, target_lang, translate_cache_key, stream_id,
        explicit_provider_id, task, std::move(messages));

    if (is_translate && !translate_cache_key.empty()) {
      core->db()
          .AsyncCall(&MdrDatabase::GetCachedTranslation)
          .WithArgs(translate_cache_key)
          .Then(std::move(start_chat));
    } else {
      std::move(start_chat).Run(std::nullopt);
    }
    return true;
  }

  return false;
}

// ── 4. fs.* ─────────────────────────────────────────────────────────────────

bool MdrMessageHandler::HandleFsRpc(const std::string& callback_id,
                                    const std::string& method,
                                    base::DictValue params) {
  MdrCoreService* core = GetCoreService();
  if (!core) {
    Reject(callback_id, "FS service unavailable");
    return true;
  }

  if (method == "fs.listDir") {
    const base::FilePath dir =
        base::FilePath::FromUTF8Unsafe(FindStr(params, "dirPath"));
    base::ThreadPool::PostTaskAndReplyWithResult(
        FROM_HERE,
        {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
         base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
        base::BindOnce(&ListDirectoryBlocking, dir),
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::ListValue list) {
              if (self) {
                self->Resolve(cb_id, base::Value(std::move(list)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "fs.watchFile") {
    const base::FilePath fp =
        base::FilePath::FromUTF8Unsafe(FindStr(params, "filePath"));
    const std::string watch_id = core->file_watcher()->WatchFile(fp);
    base::DictValue out;
    out.Set("watchId", watch_id);
    Resolve(callback_id, base::Value(std::move(out)));
    return true;
  }

  if (method == "fs.unwatchFile") {
    core->file_watcher()->UnwatchFile(FindStr(params, "watchId"));
    Resolve(callback_id, base::Value());
    return true;
  }

  if (method == "fs.readFileUrl") {
    const base::FilePath fp =
        base::FilePath::FromUTF8Unsafe(FindStr(params, "filePath"));
    const std::string url = core->file_registry()->RegisterFileAndGetUrl(fp);
    if (url.empty()) {
      Reject(callback_id, "Invalid local file path");
    } else {
      Resolve(callback_id, base::Value(url));
    }
    return true;
  }

  if (method == "fs.readText") {
    const base::FilePath fp =
        base::FilePath::FromUTF8Unsafe(FindStr(params, "filePath"));
    const std::string enc = FindStr(params, "encoding");
    base::ThreadPool::PostTaskAndReplyWithResult(
        FROM_HERE,
        {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
         base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
        base::BindOnce(&ReadTextWithEncodingBlocking, fp, enc),
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::DictValue result) {
              if (self) {
                self->Resolve(cb_id, base::Value(std::move(result)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "fs.openFileDialog") {
    OpenNativeFileDialog(callback_id, params.FindList("filters"),
                         PendingDialogKind::kFile);
    return true;
  }

  if (method == "fs.runCode") {
    MdrCodeRunRequest req;
    req.language = FindStr(params, "language");
    req.code = FindStr(params, "code");
    req.stdin_data = FindStr(params, "stdin");
    req.timeout_ms = FindInt(params, "timeoutMs", 10000);
    core->local_runner()->RunCode(
        std::move(req),
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               MdrCodeRunResult res) {
              if (!self) {
                return;
              }
              base::DictValue out;
              out.Set("stdout", std::move(res.stdout_text));
              out.Set("stderr", std::move(res.stderr_text));
              out.Set("exitCode", res.exit_code);
              out.Set("durationMs", res.duration_ms);
              out.Set("engine", std::move(res.engine));
              self->Resolve(cb_id, base::Value(std::move(out)));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "fs.recentFiles") {
    const int limit = std::clamp(FindInt(params, "limit", 5), 1, 50);
    std::vector<base::FilePath> paths =
        core->file_registry()->GetRecentFiles(static_cast<size_t>(limit));
    base::ThreadPool::PostTaskAndReplyWithResult(
        FROM_HERE,
        {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
         base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
        base::BindOnce(&BuildRecentFileEntriesBlocking, std::move(paths)),
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::ListValue list) {
              if (self) {
                self->Resolve(cb_id, base::Value(std::move(list)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "fs.clipboard") {
    ui::Clipboard* clipboard = ui::Clipboard::GetForCurrentThread();
    if (!clipboard) {
      Resolve(callback_id, base::Value(base::DictValue()));
      return true;
    }
    clipboard->ReadText(
        ui::ClipboardBuffer::kCopyPaste, /*data_dst=*/std::nullopt,
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               std::u16string text) {
              if (!self) {
                return;
              }
              ui::Clipboard* cb = ui::Clipboard::GetForCurrentThread();
              if (!cb) {
                base::DictValue out;
                if (!text.empty()) {
                  out.Set("text", base::UTF16ToUTF8(text));
                }
                self->Resolve(cb_id, base::Value(std::move(out)));
                return;
              }
              cb->ReadPng(
                  ui::ClipboardBuffer::kCopyPaste, /*data_dst=*/std::nullopt,
                  base::BindOnce(
                      [](base::WeakPtr<MdrMessageHandler> h, std::string id,
                         std::u16string txt,
                         const std::vector<uint8_t>& png_bytes) {
                        if (!h) {
                          return;
                        }
                        base::DictValue out;
                        if (!txt.empty()) {
                          out.Set("text", base::UTF16ToUTF8(txt));
                        }
                        if (!png_bytes.empty()) {
                          out.Set("imageDataUrl",
                                  "data:image/png;base64," +
                                      base::Base64Encode(png_bytes));
                        }
                        h->Resolve(id, base::Value(std::move(out)));
                      },
                      self, std::move(cb_id), std::move(text)));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "fs.copyText") {
    ui::ScopedClipboardWriter writer(ui::ClipboardBuffer::kCopyPaste);
    writer.WriteText(base::UTF8ToUTF16(FindStr(params, "text")));
    Resolve(callback_id, base::Value());
    return true;
  }

  if (method == "fs.fetchRemote") {
    const std::string raw_url = FindStr(params, "url");
    const GURL target(raw_url);
    if (!target.is_valid() || !target.SchemeIsHTTPOrHTTPS()) {
      base::DictValue err;
      err.Set("ok", false);
      err.Set("status", 0);
      err.Set("contentType", "");
      err.Set("headers", base::DictValue());
      err.Set("base64", "");
      err.Set("size", 0);
      err.Set("error", "Invalid HTTP/HTTPS URL");
      Resolve(callback_id, base::Value(std::move(err)));
      return true;
    }
    if (!core->http_gateway()) {
      base::DictValue err;
      err.Set("ok", false);
      err.Set("status", 0);
      err.Set("contentType", "");
      err.Set("headers", base::DictValue());
      err.Set("base64", "");
      err.Set("size", 0);
      err.Set("error", "HTTP gateway unavailable");
      Resolve(callback_id, base::Value(std::move(err)));
      return true;
    }
    MdrHttpRequest req;
    req.method = "GET";
    req.url = target.spec();
    req.timeout_ms = FindInt(params, "timeoutMs", 30000);
    if (const base::DictValue* hdrs = params.FindDict("headers")) {
      for (const auto [k, v] : *hdrs) {
        if (v.is_string() && !k.empty()) {
          req.headers.emplace_back(k, v.GetString());
        }
      }
    }
    const std::string user_agent = FindStr(params, "userAgent");
    if (!user_agent.empty()) {
      req.headers.emplace_back("User-Agent", user_agent);
    }
    core->http_gateway()->SendRequest(
        std::move(req),
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               MdrHttpResponse resp) {
              if (!self) {
                return;
              }
              const bool ok = resp.status >= 200 && resp.status < 300 &&
                              resp.error.empty();
              base::DictValue out;
              out.Set("ok", ok);
              out.Set("status", resp.status);
              out.Set("contentType", FindStr(resp.headers, "content-type"));
              out.Set("headers", std::move(resp.headers));
              out.Set("base64",
                      ok ? base::Base64Encode(resp.body) : std::string());
              out.Set("size", static_cast<double>(resp.body.size()));
              if (!resp.error.empty()) {
                out.Set("error", resp.error);
              } else if (!ok) {
                out.Set("error", "HTTP " + base::NumberToString(resp.status));
              }
              self->Resolve(cb_id, base::Value(std::move(out)));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  return false;
}

// ── 5. net.* / proxy.* / rss.* / hitokoto.* ─────────────────────────────────

bool MdrMessageHandler::HandleNetAndProxyRpc(const std::string& callback_id,
                                             const std::string& method,
                                             base::DictValue params) {
  Profile* profile = GetProfile();
  MdrCoreService* core = GetCoreService();
  PrefService* pref_service = profile ? profile->GetPrefs() : nullptr;
  if (!core) {
    Reject(callback_id, "Network service unavailable");
    return true;
  }

  // X-Ray
  if (method == "net.xray.snapshot") {
    Resolve(callback_id, base::Value(core->xray_telemetry()->GetSnapshot(
                             FindInt(params, "tabId", 0))));
    return true;
  }
  if (method == "net.xray.list") {
    Resolve(callback_id,
            base::Value(core->xray_telemetry()->ListEvents(
                FindInt(params, "tabId", 0),
                static_cast<size_t>(FindInt(params, "limit", 100)))));
    return true;
  }
  if (method == "net.xray.clear") {
    core->xray_telemetry()->Clear(FindInt(params, "tabId", 0));
    Resolve(callback_id, base::Value());
    return true;
  }
  if (method == "net.xray.setRecording") {
    const bool enabled = params.FindBool("enabled").value_or(true);
    core->xray_telemetry()->SetRecordingEnabled(enabled);
    base::DictValue out;
    out.Set("enabled", enabled);
    out.Set("active", core->xray_telemetry()->IsActive());
    Resolve(callback_id, base::Value(std::move(out)));
    return true;
  }

  // Mock rules
  if (method == "net.mock.list") {
    core->db()
        .AsyncCall(&MdrDatabase::ListMockRules)
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::ListValue list) {
              if (self) {
                self->Resolve(cb_id, base::Value(std::move(list)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }
  if (method == "net.mock.upsert") {
    base::DictValue rule = params.FindDict("rule")
                               ? params.FindDict("rule")->Clone()
                               : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::UpsertMockRule)
        .WithArgs(std::move(rule))
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::DictValue saved) {
              if (self) {
                if (MdrCoreService* c = self->GetCoreService()) {
                  c->RefreshRuntimeRules();
                }
                self->Resolve(cb_id, base::Value(std::move(saved)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }
  if (method == "net.mock.remove") {
    core->db()
        .AsyncCall(&MdrDatabase::RemoveMockRule)
        .WithArgs(FindStr(params, "id"))
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               bool /*ok*/) {
              if (self) {
                if (MdrCoreService* c = self->GetCoreService()) {
                  c->RefreshRuntimeRules();
                }
                self->Resolve(cb_id, base::Value());
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }
  if (method == "net.setMockRules") {
    base::ListValue rules;
    if (const base::ListValue* list = params.FindList("rules")) {
      rules = list->Clone();
    }
    core->db()
        .AsyncCall(&MdrDatabase::ReplaceMockRules)
        .WithArgs(std::move(rules))
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::ListValue saved) {
              if (self) {
                if (MdrCoreService* c = self->GetCoreService()) {
                  c->RefreshRuntimeRules();
                }
                self->Resolve(cb_id, base::Value(std::move(saved)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  // CORS / CSP bypass hosts
  if (method == "net.corsBypass.set") {
    const std::string host = FindStr(params, "host");
    const bool enabled = params.FindBool("enabled").value_or(true);
    core->SetCorsBypassHost(host, enabled);
    base::DictValue out;
    out.Set("host", host);
    out.Set("enabled", enabled);
    Resolve(callback_id, base::Value(std::move(out)));
    return true;
  }
  if (method == "net.corsBypass.list") {
    Resolve(callback_id, base::Value(core->ListCorsBypassHosts()));
    return true;
  }

  // Built-in Mihomo Core Management RPCs
  if (method == "proxy.core.status") {
    if (MdrMihomoService* mihomo = core->mihomo_service()) {
      Resolve(callback_id, base::Value(mihomo->BuildStatusDict()));
    } else {
      Reject(callback_id, "Mihomo service unavailable");
    }
    return true;
  }

  if (method == "proxy.core.start") {
    MdrMihomoService* mihomo = core->mihomo_service();
    if (!mihomo) {
      Reject(callback_id, "Mihomo service unavailable");
      return true;
    }
    std::optional<std::string> yaml_override;
    if (const std::string* y = params.FindString("yaml"); y && !y->empty()) {
      yaml_override = *y;
    }
    std::optional<bool> tun_override = params.FindBool("tun");
    mihomo->Start(
        std::move(yaml_override), tun_override,
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::DictValue status) {
              if (self) {
                self->Resolve(cb_id, base::Value(std::move(status)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "proxy.core.stop") {
    MdrMihomoService* mihomo = core->mihomo_service();
    if (!mihomo) {
      Reject(callback_id, "Mihomo service unavailable");
      return true;
    }
    mihomo->Stop(base::BindOnce(
        [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
           base::DictValue status) {
          if (self) {
            self->Resolve(cb_id, base::Value(std::move(status)));
          }
        },
        weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "proxy.core.restart") {
    MdrMihomoService* mihomo = core->mihomo_service();
    if (!mihomo) {
      Reject(callback_id, "Mihomo service unavailable");
      return true;
    }
    mihomo->Restart(base::BindOnce(
        [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
           base::DictValue status) {
          if (self) {
            self->Resolve(cb_id, base::Value(std::move(status)));
          }
        },
        weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "proxy.core.applyYaml") {
    MdrMihomoService* mihomo = core->mihomo_service();
    if (!mihomo) {
      Reject(callback_id, "Mihomo service unavailable");
      return true;
    }
    const std::string yaml = FindStr(params, "yaml");
    const bool start_if_stopped =
        params.FindBool("startIfStopped").value_or(true);
    mihomo->ApplyProfileYaml(
        yaml, start_if_stopped,
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::DictValue res) {
              if (self) {
                self->Resolve(cb_id, base::Value(std::move(res)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "proxy.core.updateSettings") {
    MdrMihomoService* mihomo = core->mihomo_service();
    if (!mihomo) {
      Reject(callback_id, "Mihomo service unavailable");
      return true;
    }
    mihomo->UpdateSettings(
        params,
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::DictValue status) {
              if (self) {
                self->Resolve(cb_id, base::Value(std::move(status)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "proxy.core.logs") {
    MdrMihomoService* mihomo = core->mihomo_service();
    if (!mihomo) {
      Reject(callback_id, "Mihomo service unavailable");
      return true;
    }
    mihomo->ReadRecentLogs(base::BindOnce(
        [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
           std::string logs) {
          if (self) {
            base::DictValue out;
            out.Set("logs", std::move(logs));
            self->Resolve(cb_id, base::Value(std::move(out)));
          }
        },
        weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "proxy.core.copyEnv") {
    MdrMihomoService* mihomo = core->mihomo_service();
    if (!mihomo) {
      Reject(callback_id, "Mihomo service unavailable");
      return true;
    }
    const std::string shell = FindStr(params, "shell", "powershell");
    const std::string cmd = mihomo->CopyTerminalProxyCommand(shell);
    base::DictValue out;
    out.Set("command", cmd);
    Resolve(callback_id, base::Value(std::move(out)));
    return true;
  }

  if (method == "proxy.mihomoConfig") {
    if (pref_service) {
      if (const std::string* ep = params.FindString("endpoint");
          ep && !ep->empty()) {
        pref_service->SetString(prefs::kMdrProxyEndpoint,
                                TrimTrailingSlash(*ep));
      }
      if (const std::string* sec = params.FindString("secret")) {
        // Explicit empty string clears any previously saved external secret.
        pref_service->SetString(prefs::kMdrProxySecret, *sec);
      }
    }
    if (MdrMihomoService* mihomo = core->mihomo_service()) {
      mihomo->PollNow();
      Resolve(callback_id, base::Value(mihomo->BuildStatusDict()));
    } else {
      Resolve(callback_id, base::Value());
    }
    return true;
  }

  // Mihomo REST Proxy API
  auto get_proxy_endpoint = [&]() -> std::string {
    if (MdrMihomoService* mihomo = core->mihomo_service();
        mihomo && mihomo->IsBuiltinMode()) {
      return mihomo->GetEffectiveEndpoint();
    }
    std::string ep = FindStr(params, "endpoint");
    if (ep.empty() && pref_service) {
      ep = pref_service->GetString(prefs::kMdrProxyEndpoint);
    }
    if (ep.empty()) {
      ep = "http://127.0.0.1:9090";
    }
    if (pref_service && params.FindString("endpoint") && !ep.empty()) {
      pref_service->SetString(prefs::kMdrProxyEndpoint, TrimTrailingSlash(ep));
    }
    return TrimTrailingSlash(ep);
  };
  auto get_proxy_secret = [&]() -> std::string {
    if (MdrMihomoService* mihomo = core->mihomo_service();
        mihomo && mihomo->IsBuiltinMode()) {
      return mihomo->GetEffectiveSecret();
    }
    if (const std::string* explicit_sec = params.FindString("secret")) {
      if (pref_service) {
        pref_service->SetString(prefs::kMdrProxySecret, *explicit_sec);
      }
      return *explicit_sec;
    }
    return pref_service ? pref_service->GetString(prefs::kMdrProxySecret) : "";
  };

  if (method == "proxy.status" || method == "browser.proxy.status") {
    const std::string endpoint = get_proxy_endpoint();
    const std::string secret = get_proxy_secret();
    MdrHttpRequest req;
    req.method = "GET";
    req.url = endpoint + "/proxies";
    req.timeout_ms = 3000;
    if (!secret.empty()) {
      req.headers.emplace_back("Authorization", "Bearer " + secret);
    }
    core->http_gateway()->SendRequest(
        std::move(req),
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               std::string ep, MdrHttpResponse resp) {
              if (!self) {
                return;
              }
              base::DictValue status;
              status.Set("endpoint", ep);
              status.Set("uploadBps", 0);
              status.Set("downloadBps", 0);
              base::ListValue nodes;
              std::string active_group = "Proxy";
              std::string active_node = "DIRECT";

              const bool ok = resp.status >= 200 && resp.status < 300;
              status.Set("running", ok);
              if (ok) {
                if (auto parsed = base::JSONReader::ReadDict(
                        resp.body, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
                  if (const base::DictValue* proxies =
                          parsed->FindDict("proxies")) {
                    std::string current_mode = "rule";
                    if (MdrCoreService* c = self->GetCoreService();
                        c && c->mihomo_service()) {
                      current_mode = c->mihomo_service()->snapshot().mode;
                    }
                    const MdrMihomoPrimarySelection sel =
                        MdrMihomoService::ResolvePrimarySelection(
                            *proxies, current_mode);
                    if (!sel.group.empty()) {
                      active_group = sel.group;
                      active_node = !sel.resolved_node.empty()
                                        ? sel.resolved_node
                                        : sel.selected_node;
                    }
                    for (const auto [name, val] : *proxies) {
                      const base::DictValue* p = val.GetIfDict();
                      if (!p) {
                        continue;
                      }
                      const std::string type = FindStr(*p, "type");
                      int delay_ms = 0;
                      if (const base::ListValue* hist = p->FindList("history")) {
                        if (!hist->empty() && hist->back().is_dict()) {
                          delay_ms = FindInt(hist->back().GetDict(), "delay", 0);
                        }
                      }
                      base::DictValue n;
                      n.Set("name", name);
                      n.Set("type", type);
                      n.Set("delayMs", delay_ms);
                      nodes.Append(std::move(n));
                    }
                  }
                }
              }
              if (ok && nodes.empty()) {
                base::DictValue direct;
                direct.Set("name", "DIRECT");
                direct.Set("type", "Direct");
                direct.Set("delayMs", 0);
                nodes.Append(std::move(direct));
              }
              status.Set("activeGroup", active_group);
              status.Set("activeNode", active_node);
              status.Set("nodes", std::move(nodes));
              self->Resolve(cb_id, base::Value(std::move(status)));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id, endpoint));
    return true;
  }

  if (method == "proxy.selectNode" || method == "browser.proxy.selectNode") {
    const std::string endpoint = get_proxy_endpoint();
    const std::string secret = get_proxy_secret();
    const std::string group = FindStr(params, "group", "Proxy");
    const std::string node = FindStr(params, "node");
    MdrHttpRequest req;
    req.method = "PUT";
    req.url = endpoint + "/proxies/" +
              base::EscapeQueryParamValue(group, /*use_plus=*/false);
    req.timeout_ms = 5000;
    if (!secret.empty()) {
      req.headers.emplace_back("Authorization", "Bearer " + secret);
    }
    base::DictValue body;
    body.Set("name", node);
    req.body = base::WriteJson(body).value_or("{}");
    core->http_gateway()->SendRequest(
        std::move(req),
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               std::string grp, std::string nd, MdrHttpResponse resp) {
              if (!self) {
                return;
              }
              if (resp.status >= 200 && resp.status < 300) {
                if (MdrCoreService* c = self->GetCoreService();
                    c && c->mihomo_service()) {
                  c->mihomo_service()->RecordExternalNodeSelection(grp, nd);
                }
                self->Resolve(cb_id, base::Value());
              } else {
                self->Reject(cb_id, !resp.error.empty()
                                        ? resp.error
                                        : "Mihomo selectNode HTTP " +
                                              base::NumberToString(resp.status));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id, group, node));
    return true;
  }

  if (method == "proxy.testDelay" || method == "browser.proxy.testDelay") {
    const std::string endpoint = get_proxy_endpoint();
    const std::string secret = get_proxy_secret();
    const std::string node = FindStr(params, "node");
    const std::string test_url =
        FindStr(params, "testUrl", "http://www.gstatic.com/generate_204");
    const int timeout_ms = FindInt(params, "timeoutMs", 5000);
    MdrHttpRequest req;
    req.method = "GET";
    req.url = endpoint + "/proxies/" + base::EscapePath(node) +
              "/delay?timeout=" + base::NumberToString(timeout_ms) + "&url=" +
              base::EscapeQueryParamValue(test_url, /*use_plus=*/false);
    req.timeout_ms = timeout_ms + 2000;
    if (!secret.empty()) {
      req.headers.emplace_back("Authorization", "Bearer " + secret);
    }
    core->http_gateway()->SendRequest(
        std::move(req),
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               MdrHttpResponse resp) {
              if (!self) {
                return;
              }
              int delay_ms = -1;
              if (resp.status >= 200 && resp.status < 300) {
                if (auto parsed = base::JSONReader::ReadDict(
                        resp.body, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
                  delay_ms = FindInt(*parsed, "delay", -1);
                }
              }
              base::DictValue out;
              out.Set("delayMs", delay_ms);
              self->Resolve(cb_id, base::Value(std::move(out)));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "proxy.request") {
    const std::string endpoint = get_proxy_endpoint();
    const std::string secret = get_proxy_secret();
    std::string path = FindStr(params, "path", "/configs");
    if (!path.empty() && path.front() != '/') {
      path.insert(path.begin(), '/');
    }
    MdrHttpRequest req;
    req.method = base::ToUpperASCII(FindStr(params, "method", "GET"));
    req.url = endpoint + path;
    const int default_timeout_ms =
        (req.method == "PUT" || req.method == "POST") ? 15000 : 5000;
    req.timeout_ms = FindInt(params, "timeoutMs", default_timeout_ms);
    if (!secret.empty()) {
      req.headers.emplace_back("Authorization", "Bearer " + secret);
    }
    if (const std::string content_type = FindStr(params, "contentType");
        !content_type.empty()) {
      req.content_type = content_type;
    }
    if (const base::Value* body_val = params.Find("body")) {
      if (body_val->is_string()) {
        req.body = body_val->GetString();
      } else {
        req.body = base::WriteJson(*body_val).value_or("");
      }
    }
    const std::string req_method = req.method;
    const std::string req_path = path;
    const std::string req_body = req.body;
    core->http_gateway()->SendRequest(
        std::move(req),
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               std::string mth, std::string pth, std::string bdy,
               MdrHttpResponse resp) {
              if (!self) {
                return;
              }
              const bool ok = resp.status >= 200 && resp.status < 300 &&
                              resp.error.empty();
              if (ok) {
                if (MdrCoreService* c = self->GetCoreService();
                    c && c->mihomo_service()) {
                  if (mth == "PUT" && pth.starts_with("/proxies/")) {
                    std::string encoded_grp = pth.substr(9);
                    if (const size_t q = encoded_grp.find('?');
                        q != std::string::npos) {
                      encoded_grp.resize(q);
                    }
                    if (!encoded_grp.empty() &&
                        encoded_grp.find('/') == std::string::npos) {
                      const std::string decoded_grp =
                          base::UnescapeBinaryURLComponent(encoded_grp);
                      if (auto parsed_body = base::JSONReader::ReadDict(
                              bdy, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
                        if (const std::string* nd =
                                parsed_body->FindString("name");
                            nd && !nd->empty()) {
                          c->mihomo_service()->RecordExternalNodeSelection(
                              decoded_grp, *nd);
                        }
                      }
                    }
                  } else if (mth == "PATCH" &&
                             (pth == "/configs" ||
                              pth.starts_with("/configs?"))) {
                    if (auto parsed_body = base::JSONReader::ReadDict(
                            bdy, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
                      if (const std::string* mode =
                              parsed_body->FindString("mode");
                          mode && !mode->empty()) {
                        c->mihomo_service()->RecordExternalModeChange(*mode);
                      }
                    }
                  }
                }
              }
              base::DictValue out;
              out.Set("ok", ok);
              out.Set("status", resp.status);
              if (!resp.error.empty()) {
                out.Set("error", resp.error);
              }
              if (auto parsed = base::JSONReader::Read(
                      resp.body, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
                out.Set("data", std::move(*parsed));
              } else {
                out.Set("text", std::move(resp.body));
              }
              self->Resolve(cb_id, base::Value(std::move(out)));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id, req_method, req_path,
            req_body));
    return true;
  }

  // RSS fetch & refresh
  if (method == "rss.fetchFeed") {
    const std::string url = FindStr(params, "url");
    const std::string feed_id = FindStr(params, "feedId", url);
    MdrHttpRequest req;
    req.method = "GET";
    req.url = url;
    req.timeout_ms = 15000;
    core->http_gateway()->SendRequest(
        std::move(req),
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               std::string fid, MdrHttpResponse resp) {
              if (!self) {
                return;
              }
              if (resp.status < 200 || resp.status >= 300) {
                self->Reject(cb_id, !resp.error.empty()
                                        ? resp.error
                                        : "RSS fetch HTTP " +
                                              base::NumberToString(resp.status));
                return;
              }
              base::ListValue items =
                  MdrHttpGateway::ParseRssOrAtomXml(resp.body, fid);
              if (MdrCoreService* c = self->GetCoreService(); c && !fid.empty()) {
                c->db()
                    .AsyncCall(base::IgnoreResult(&MdrDatabase::UpsertFeedItems))
                    .WithArgs(
                        fid, items.Clone(),
                        base::Time::Now().InMillisecondsSinceUnixEpoch());
              }
              base::DictValue out;
              out.Set("xml", std::move(resp.body));
              out.Set("items", std::move(items));
              self->Resolve(cb_id, base::Value(std::move(out)));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id, feed_id));
    return true;
  }

  if (method == "rss.refresh") {
    const std::string target_feed_id = FindStr(params, "feedId");
    core->db()
        .AsyncCall(&MdrDatabase::ListFeeds)
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               std::string filter_id, base::ListValue feeds) {
              if (!self) {
                return;
              }
              MdrCoreService* c = self->GetCoreService();
              if (!c || !c->http_gateway()) {
                self->Reject(cb_id, "HTTP gateway unavailable");
                return;
              }
              int triggered = 0;
              for (const auto& fval : feeds) {
                const base::DictValue* fd = fval.GetIfDict();
                if (!fd) {
                  continue;
                }
                const std::string fid = FindStr(*fd, "id");
                const std::string furl = FindStr(*fd, "url");
                if (!filter_id.empty() && fid != filter_id) {
                  continue;
                }
                if (furl.empty()) {
                  continue;
                }
                ++triggered;
                MdrHttpRequest req;
                req.url = furl;
                req.timeout_ms = 15000;
                c->http_gateway()->SendRequest(
                    std::move(req),
                    base::BindOnce(
                        [](base::WeakPtr<MdrMessageHandler> h, std::string id,
                           MdrHttpResponse resp) {
                          if (!h || resp.status < 200 || resp.status >= 300) {
                            return;
                          }
                          if (MdrCoreService* cs = h->GetCoreService()) {
                            base::ListValue items =
                                MdrHttpGateway::ParseRssOrAtomXml(resp.body,
                                                                  id);
                            cs->db()
                                .AsyncCall(base::IgnoreResult(
                                    &MdrDatabase::UpsertFeedItems))
                                .WithArgs(id, std::move(items),
                                          base::Time::Now()
                                              .InMillisecondsSinceUnixEpoch());
                          }
                        },
                        self, fid));
              }
              base::DictValue out;
              out.Set("fetchedFeeds", triggered);
              out.Set("addedItems", 0);
              self->Resolve(cb_id, base::Value(std::move(out)));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id, target_feed_id));
    return true;
  }

  // Hitokoto
  if (method == "hitokoto.fetch" || method == "hitokoto.fetchOnline") {
    const std::string source = FindStr(
        params, "source", method == "hitokoto.fetchOnline" ? "online" : "builtin");
    const std::string category = FindStr(params, "category");
    if (source == "online" && core->http_gateway()) {
      MdrHttpRequest req;
      req.url = "https://v1.hitokoto.cn/?encode=json";
      if (!category.empty()) {
        req.url.append("&c=").append(
            base::EscapeQueryParamValue(category, /*use_plus=*/false));
      }
      req.timeout_ms = 4000;
      core->http_gateway()->SendRequest(
          std::move(req),
          base::BindOnce(
              [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
                 std::string cat, MdrHttpResponse resp) {
                if (!self) {
                  return;
                }
                if (resp.status >= 200 && resp.status < 300) {
                  if (auto parsed = base::JSONReader::ReadDict(
                          resp.body, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
                    const std::string text = FindStr(*parsed, "hitokoto");
                    if (!text.empty()) {
                      base::DictValue quote;
                      quote.Set("id", "online_" + base::NumberToString(
                                                      FindInt(*parsed, "id", 0)));
                      quote.Set("text", text);
                      quote.Set("from", FindStr(*parsed, "from", "Hitokoto"));
                      quote.Set("category", FindStr(*parsed, "type", cat));
                      quote.Set("source", "online");
                      self->Resolve(cb_id, base::Value(std::move(quote)));
                      return;
                    }
                  }
                }
                // Offline fallback to local DB quote.
                if (MdrCoreService* c = self->GetCoreService()) {
                  c->db()
                      .AsyncCall(&MdrDatabase::RandomQuote)
                      .WithArgs(cat)
                      .Then(base::BindOnce(
                          [](base::WeakPtr<MdrMessageHandler> h, std::string id,
                             base::DictValue q) {
                            if (h) {
                              h->Resolve(id, base::Value(std::move(q)));
                            }
                          },
                          self, std::move(cb_id)));
                }
              },
              weak_ptr_factory_.GetWeakPtr(), callback_id, category));
      return true;
    }

    core->db()
        .AsyncCall(&MdrDatabase::RandomQuote)
        .WithArgs(category)
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::DictValue q) {
              if (self) {
                self->Resolve(cb_id, base::Value(std::move(q)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  return false;
}

// ── 5b. shields.* (ADR-0002 D4 Built-in Shields) ────────────────────────────

bool MdrMessageHandler::HandleShieldsRpc(const std::string& callback_id,
                                         const std::string& method,
                                         base::DictValue params) {
  Profile* profile = GetProfile();
  MdrCoreService* core = GetCoreService();
  PrefService* pref_service = profile ? profile->GetPrefs() : nullptr;
  MdrShieldsEngine* engine = core ? core->shields_engine() : nullptr;
  if (!core || !engine) {
    Reject(callback_id, "Shields service unavailable");
    return true;
  }

  std::string_view sub = method;
  if (sub.starts_with("net.shields.")) {
    sub.remove_prefix(12);
  } else if (sub.starts_with("shields.")) {
    sub.remove_prefix(8);
  }

  auto build_enriched_status = [&](int tab_id, std::string_view host) {
    base::DictValue st = engine->GetStatusDict(tab_id, host);
    const int net_rules = st.FindInt("networkRuleCount").value_or(0);
    const int cos_rules = st.FindInt("cosmeticRuleCount").value_or(0);
    st.Set("ruleCount", net_rules + cos_rules);
    st.Set("customRules", engine->GetCustomRules());
    st.Set("recentBlocked", engine->GetRecentBlocked(tab_id, 50));
    return st;
  };

  auto broadcast_shields = [&](const base::DictValue& st) {
    core->BroadcastEvent("shields:changed", base::Value(st.Clone()));
    core->BroadcastEvent("shields:updated", base::Value(st.Clone()));
  };

  const int tab_id = FindInt(params, "tabId", 0);
  const std::string host = FindStr(params, "host");

  if (sub == "getStatus" || sub == "status") {
    Resolve(callback_id, base::Value(build_enriched_status(tab_id, host)));
    return true;
  }

  if (sub == "setEnabled") {
    const bool enabled = params.FindBool("enabled").value_or(true);
    engine->SetGlobalEnabled(enabled);
    if (pref_service) {
      pref_service->SetBoolean(prefs::kMdrShieldsEnabled, enabled);
    }
    base::DictValue st = build_enriched_status(tab_id, host);
    broadcast_shields(st);
    Resolve(callback_id, base::Value(std::move(st)));
    return true;
  }

  if (sub == "setCosmeticEnabled") {
    const bool enabled = params.FindBool("enabled").value_or(true);
    engine->SetCosmeticEnabled(enabled);
    if (pref_service) {
      pref_service->SetBoolean(prefs::kMdrShieldsCosmeticEnabled, enabled);
    }
    base::DictValue st = build_enriched_status(tab_id, host);
    broadcast_shields(st);
    Resolve(callback_id, base::Value(std::move(st)));
    return true;
  }

  if (sub == "setHostPaused") {
    const bool paused = params.FindBool("paused").value_or(true);
    engine->SetHostPaused(host, paused);
    if (pref_service) {
      pref_service->SetList(prefs::kMdrShieldsPausedHosts,
                            engine->ListPausedHosts());
    }
    base::DictValue st = build_enriched_status(tab_id, host);
    broadcast_shields(st);
    Resolve(callback_id, base::Value(std::move(st)));
    return true;
  }

  if (sub == "setCustomRules") {
    const std::string rules = FindStr(params, "rules");
    engine->SetCustomRules(rules);
    if (pref_service) {
      pref_service->SetString(prefs::kMdrShieldsCustomRules, rules);
    }
    base::DictValue st = build_enriched_status(tab_id, host);
    broadcast_shields(st);
    Resolve(callback_id, base::Value(std::move(st)));
    return true;
  }

  if (sub == "getCustomRules") {
    Resolve(callback_id, base::Value(engine->GetCustomRules()));
    return true;
  }

  if (sub == "getLog" || sub == "recentBlocked") {
    const int limit = std::clamp(FindInt(params, "limit", 100), 1, 200);
    Resolve(callback_id, base::Value(engine->GetRecentBlocked(
                             tab_id, static_cast<size_t>(limit))));
    return true;
  }

  if (sub == "clearStats") {
    engine->ClearStats();
    base::DictValue st = build_enriched_status(tab_id, host);
    broadcast_shields(st);
    Resolve(callback_id, base::Value());
    return true;
  }

  return false;
}

// ── 5c. shell.* (ADR-0002 D5 Windows 11 Modern Shell) ───────────────────────

bool MdrMessageHandler::HandleShellRpc(const std::string& callback_id,
                                       const std::string& method,
                                       base::DictValue params) {
  Profile* profile = GetProfile();
  MdrCoreService* core = GetCoreService();
  PrefService* pref_service = profile ? profile->GetPrefs() : nullptr;
  if (!profile || !core || !pref_service) {
    Reject(callback_id, "Shell service unavailable");
    return true;
  }

  if (method == "shell.getState") {
    base::DictValue snap = prefs::GetSettingsSnapshot(pref_service);
    if (base::DictValue* shell = snap.FindDict("shell")) {
      Resolve(callback_id, base::Value(std::move(*shell)));
    } else {
      Resolve(callback_id, base::Value(base::DictValue()));
    }
    return true;
  }

  if (method == "shell.update") {
    base::DictValue shell_patch = params.FindDict("shell")
                                      ? params.FindDict("shell")->Clone()
                                      : std::move(params);
    base::DictValue root_patch;
    root_patch.Set("shell", shell_patch.Clone());
    base::DictValue next =
        prefs::UpdateSettingsSnapshot(pref_service, root_patch);
    if (core->shell_delegate()) {
      if (auto sb = shell_patch.FindBool("overlayScrollbar")) {
        core->shell_delegate()->ApplyOverlayScrollbar(*sb);
      }
      core->shell_delegate()->OnSettingsChanged(profile, next);
    }
    core->BroadcastEvent("settings:changed", base::Value(next.Clone()));
    if (base::DictValue* shell = next.FindDict("shell")) {
      Resolve(callback_id, base::Value(std::move(*shell)));
    } else {
      Resolve(callback_id, base::Value(base::DictValue()));
    }
    return true;
  }

  if (method == "shell.toggleCompactMode") {
    const std::optional<bool> force_enabled = params.FindBool("enabled");
    bool compact = false;
    if (core->shell_delegate()) {
      compact = core->shell_delegate()->ToggleCompactMode(profile, force_enabled);
    } else {
      compact = force_enabled.value_or(
          !pref_service->GetBoolean(prefs::kMdrShellCompactMode));
      pref_service->SetBoolean(prefs::kMdrShellCompactMode, compact);
    }
    base::DictValue out;
    out.Set("compactMode", compact);
    Resolve(callback_id, base::Value(std::move(out)));
    return true;
  }

  if (method == "shell.toggleVerticalTabs") {
    const std::optional<bool> force_enabled = params.FindBool("enabled");
    bool vtabs = true;
    if (core->shell_delegate()) {
      vtabs = core->shell_delegate()->ToggleVerticalTabs(profile, force_enabled);
    } else {
      vtabs = force_enabled.value_or(
          !pref_service->GetBoolean(prefs::kMdrShellVerticalTabs));
      pref_service->SetBoolean(prefs::kMdrShellVerticalTabs, vtabs);
    }
    base::DictValue out;
    out.Set("verticalTabs", vtabs);
    Resolve(callback_id, base::Value(std::move(out)));
    return true;
  }

  return false;
}

// ── 5d. memory.* (ADR-0002 D6 Sleeping Tabs / Memory Saver) ─────────────────

bool MdrMessageHandler::HandleMemoryRpc(const std::string& callback_id,
                                        const std::string& method,
                                        base::DictValue params) {
  MdrCoreService* core = GetCoreService();
  MdrMemorySaverService* ms = core ? core->memory_saver_service() : nullptr;
  if (!core || !ms) {
    Reject(callback_id, "Memory saver service unavailable");
    return true;
  }

  if (method == "memory.getDashboard") {
    Resolve(callback_id, base::Value(ms->GetDashboardSnapshot()));
    return true;
  }

  if (method == "memory.getPolicy") {
    Resolve(callback_id, base::Value(ms->GetPolicyDict()));
    return true;
  }

  if (method == "memory.setPolicy" || method == "memory.updatePolicy") {
    base::DictValue patch = params.FindDict("policy")
                                ? params.FindDict("policy")->Clone()
                                : std::move(params);
    Resolve(callback_id, base::Value(ms->UpdatePolicy(patch)));
    return true;
  }

  if (method == "memory.getTabStats") {
    base::DictValue dash = ms->GetDashboardSnapshot();
    base::DictValue out;
    if (const base::DictValue* summary = dash.FindDict("summary")) {
      out.Set("totalMemoryMb", summary->FindDouble("totalMemoryMb").value_or(0));
      out.Set("sleepingCount", summary->FindInt("sleepingTabs").value_or(0));
      out.Set("activeCount", summary->FindInt("activeTabs").value_or(0));
      out.Set("estimatedSavedMb",
              summary->FindDouble("estimatedSavedMb").value_or(0));
      out.Set("summary", summary->Clone());
    }
    if (base::ListValue* tabs = dash.FindList("tabs")) {
      out.Set("tabs", std::move(*tabs));
    } else {
      out.Set("tabs", base::ListValue());
    }
    Resolve(callback_id, base::Value(std::move(out)));
    return true;
  }

  if (method == "memory.sleepInactiveNow" || method == "memory.sleepNow") {
    Resolve(callback_id, base::Value(ms->SleepInactiveTabsNow()));
    return true;
  }

  if (method == "memory.sleepTab") {
    const bool ok = ms->SleepTabById(FindInt(params, "tabId", 0));
    base::DictValue out;
    out.Set("ok", ok);
    Resolve(callback_id, base::Value(std::move(out)));
    return true;
  }

  if (method == "memory.wakeTab") {
    const bool ok = ms->WakeTabById(FindInt(params, "tabId", 0));
    base::DictValue out;
    out.Set("ok", ok);
    Resolve(callback_id, base::Value(std::move(out)));
    return true;
  }

  if (method == "memory.refresh") {
    ms->RequestMemoryRefresh();
    Resolve(callback_id, base::Value());
    return true;
  }

  if (method == "memory.addAllowlist") {
    const bool ok = ms->AddAllowlistHost(FindStr(params, "host"));
    base::DictValue out;
    out.Set("ok", ok);
    out.Set("policy", ms->GetPolicyDict());
    Resolve(callback_id, base::Value(std::move(out)));
    return true;
  }

  if (method == "memory.removeAllowlist") {
    const bool ok = ms->RemoveAllowlistHost(FindStr(params, "host"));
    base::DictValue out;
    out.Set("ok", ok);
    out.Set("policy", ms->GetPolicyDict());
    Resolve(callback_id, base::Value(std::move(out)));
    return true;
  }

  return false;
}

// ── 5e. sync.* (ADR-0002 D7 Decentralized BYOS Sync & LAN QR Handoff) ───────

bool MdrMessageHandler::HandleSyncRpc(const std::string& callback_id,
                                      const std::string& method,
                                      base::DictValue params) {
  MdrCoreService* core = GetCoreService();
  MdrSyncService* sync = core ? core->sync_service() : nullptr;
  if (!core || !sync) {
    Reject(callback_id, "Sync service unavailable");
    return true;
  }

  if (method == "sync.pickFolder") {
    OpenNativeFileDialog(callback_id, nullptr, PendingDialogKind::kFolder);
    return true;
  }

  auto reply_dict = base::BindOnce(
      [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
         base::DictValue res) {
        if (self) {
          self->Resolve(cb_id, base::Value(std::move(res)));
        }
      },
      weak_ptr_factory_.GetWeakPtr(), callback_id);

  if (method == "sync.getStatus") {
    sync->GetStatus(std::move(reply_dict));
    return true;
  }
  if (method == "sync.saveConfig") {
    base::DictValue cfg = params.FindDict("config")
                              ? params.FindDict("config")->Clone()
                              : std::move(params);
    sync->SaveConfig(std::move(cfg), std::move(reply_dict));
    return true;
  }
  if (method == "sync.setPassphrase") {
    sync->SetPassphrase(std::move(params), std::move(reply_dict));
    return true;
  }
  if (method == "sync.lockPassphrase") {
    sync->LockPassphrase(std::move(reply_dict));
    return true;
  }
  if (method == "sync.testConnection") {
    base::DictValue cfg = params.FindDict("config")
                              ? params.FindDict("config")->Clone()
                              : base::DictValue();
    sync->TestConnection(std::move(cfg), std::move(reply_dict));
    return true;
  }
  if (method == "sync.runNow") {
    sync->SyncNow(std::move(params), std::move(reply_dict));
    return true;
  }
  if (method == "sync.exportBackup") {
    sync->ExportBackup(std::move(params), std::move(reply_dict));
    return true;
  }
  if (method == "sync.importBackup") {
    sync->ImportBackup(std::move(params), std::move(reply_dict));
    return true;
  }
  if (method == "sync.vault.sync") {
    sync->SyncMarkdownVault(std::move(params), std::move(reply_dict));
    return true;
  }
  if (method == "sync.handoff.start") {
    sync->StartLanHandoff(std::move(params), std::move(reply_dict));
    return true;
  }
  if (method == "sync.handoff.stop") {
    sync->StopLanHandoff(std::move(reply_dict));
    return true;
  }
  if (method == "sync.handoff.status") {
    sync->GetLanHandoffStatus(std::move(reply_dict));
    return true;
  }
  if (method == "sync.clearHistory") {
    sync->ClearHistory(std::move(reply_dict));
    return true;
  }

  return false;
}

// ── 6. browser.* ────────────────────────────────────────────────────────────

bool MdrMessageHandler::HandleBrowserRpc(const std::string& callback_id,
                                         const std::string& method,
                                         base::DictValue params) {
  Profile* profile = GetProfile();
  MdrCoreService* core = GetCoreService();
  PrefService* pref_service = profile ? profile->GetPrefs() : nullptr;
  if (!profile || !core) {
    Reject(callback_id, "Browser service unavailable");
    return true;
  }

  if (method == "browser.tabs") {
    base::ListValue tabs;
    if (ProfileBrowserCollection* collection =
            ProfileBrowserCollection::GetForProfile(profile)) {
      collection->ForEach(
          [&](BrowserWindowInterface* browser) {
            TabStripModel* model =
                browser ? browser->GetTabStripModel() : nullptr;
            if (!model) {
              return true;
            }
            const int active_idx = model->active_index();
            for (int i = 0; i < model->count(); ++i) {
              content::WebContents* wc = model->GetWebContentsAt(i);
              if (!wc) {
                continue;
              }
              base::DictValue t;
              t.Set("id", sessions::SessionTabHelper::IdForTab(wc).id());
              t.Set("title", base::UTF16ToUTF8(wc->GetTitle()));
              t.Set("url", wc->GetLastCommittedURL().spec());
              t.Set("active", i == active_idx);
              t.Set("pinned", model->IsTabPinned(i));
              t.Set("audible", wc->IsCurrentlyAudible());
              t.Set("lastActiveAt",
                    static_cast<double>(
                        wc->GetLastActiveTimeTicks().since_origin().InMilliseconds()));
              if (core->shell_delegate()) {
                core->shell_delegate()->EnrichTabInfo(wc, t);
              }
              tabs.Append(std::move(t));
            }
            return true;
          },
          BrowserCollection::Order::kActivation);
    }
    Resolve(callback_id, base::Value(std::move(tabs)));
    return true;
  }

  if (method == "browser.shareToMatrix") {
    if (!profile->IsRegularProfile() || profile->IsOffTheRecord() ||
        !core->shell_delegate()) {
      Reject(callback_id, "Matrix requires a regular profile");
      return true;
    }
    std::string draft = FindStr(params, "text");
    if (draft.empty()) {
      auto* source = FindTargetWebContents(0);
      if (!source || source->GetBrowserContext() != profile) {
        Reject(callback_id, "No active page to share");
        return true;
      }
      const GURL& url = source->GetLastCommittedURL();
      if (!url.SchemeIsHTTPOrHTTPS() || url.has_username() ||
          url.has_password()) {
        Reject(callback_id, "Only HTTP(S) links without credentials can be shared");
        return true;
      }
      draft = base::UTF16ToUTF8(source->GetTitle());
      if (!draft.empty()) {
        draft += "\n";
      }
      draft += url.spec();
    }
    if (draft.size() > 16 * 1024 ||
        !core->shell_delegate()->ShowMatrix(profile, std::move(draft))) {
      Reject(callback_id, "Unable to prepare Matrix draft");
      return true;
    }
    Resolve(callback_id, base::Value());
    return true;
  }

  if (method == "browser.openUrl" || method == "browser.webPanels.open") {
    const GURL target(FindStr(params, "url"));
    if (!target.is_valid()) {
      Reject(callback_id, "Invalid URL");
      return true;
    }
    if (target.SchemeIs(kMdrScheme) && target.host() == kMdrMatrixHost) {
      if (core->shell_delegate() &&
          core->shell_delegate()->ShowMatrix(profile, {})) {
        Resolve(callback_id, base::Value());
      } else {
        Reject(callback_id, "Matrix requires a regular profile");
      }
      return true;
    }
    if (method == "browser.webPanels.open") {
      if (core->shell_delegate()) {
        core->shell_delegate()->OpenWebPanel(
            profile, FindStr(params, "id", "custom"), target,
            params.FindBool("mobileUa").value_or(true));
      }
      Resolve(callback_id, base::Value());
      return true;
    }
    const bool background = params.FindBool("background").value_or(false);
    const bool glance = params.FindBool("glance").value_or(false);
    const bool split = params.FindBool("split").value_or(false);
    const bool mobile_sync = params.FindBool("mobileSync").value_or(false);
    const std::string container_id = FindStr(params, "containerId");

    if (glance && core->shell_delegate()) {
      core->shell_delegate()->OpenGlance(
          profile, web_ui() ? web_ui()->GetWebContents() : nullptr, target);
      Resolve(callback_id, base::Value());
      return true;
    }
    if (split && core->shell_delegate()) {
      core->shell_delegate()->OpenInSplitView(profile, target, mobile_sync);
      Resolve(callback_id, base::Value());
      return true;
    }
    if (!container_id.empty() && core->shell_delegate()) {
      core->shell_delegate()->OpenUrlInContainer(profile, target, container_id,
                                                 /*replace_contents=*/nullptr);
      Resolve(callback_id, base::Value());
      return true;
    }

    if (core->shell_delegate() &&
        core->shell_delegate()->OpenUrlSmart(profile, target, !background)) {
      Resolve(callback_id, base::Value());
      return true;
    }

    ProfileBrowserCollection* collection =
        ProfileBrowserCollection::GetForProfile(profile);
    BrowserWindowInterface* browser =
        collection ? collection->FindTabbedBrowser(true) : nullptr;
    if (browser) {
      chrome::AddTabAt(browser, target, /*index=*/-1,
                       /*foreground=*/!background);
    } else if (web_ui() && web_ui()->GetWebContents()) {
      web_ui()->GetWebContents()->OpenURL(
          content::OpenURLParams(
              target, content::Referrer(),
              background ? WindowOpenDisposition::kNewBackgroundTab
                         : WindowOpenDisposition::kNewForegroundTab,
              ui::PAGE_TRANSITION_LINK, false),
          /*navigation_handle_callback=*/{});
    }
    Resolve(callback_id, base::Value());
    return true;
  }

  if (method == "browser.openSideSheet") {
    if (core->shell_delegate()) {
      core->shell_delegate()->OpenSideSheet(profile, FindStr(params, "tab"));
    }
    Resolve(callback_id, base::Value());
    return true;
  }

  if (method == "browser.branchHistory" ||
      method == "browser.history.branchTree") {
    content::WebContents* wc =
        FindTargetWebContents(FindInt(params, "tabId", 0));
    base::ListValue tree = core->shell_delegate()
                               ? core->shell_delegate()->GetBranchHistory(wc)
                               : base::ListValue();
    Resolve(callback_id, base::Value(std::move(tree)));
    return true;
  }

  if (method == "browser.bookmarks") {
    base::ListValue items =
        core->shell_delegate()
            ? core->shell_delegate()->SearchBookmarks(
                  profile, FindStr(params, "query"), FindInt(params, "limit", 25))
            : base::ListValue();
    Resolve(callback_id, base::Value(std::move(items)));
    return true;
  }

  if (method == "browser.commands") {
    struct CmdDef {
      const char* id;
      const char* label;
      const char* shortcut;
      const char* category;
    };
    static constexpr CmdDef kCommands[] = {
        {"open.home", "Open Home", "", "Navigation"},
        {"open.reader", "Open Reader", "Ctrl+O", "Navigation"},
        {"open.lab", "Open CS Lab", "", "Study"},
        {"open.roadmap", "Open CS Roadmap", "", "Study"},
        {"open.xray", "Open Network X-Ray", "", "DevTools"},
        {"open.proxy", "Open Mihomo Proxy", "", "DevTools"},
        {"open.scripts", "Open UserScripts Hub", "", "DevTools"},
        {"open.ai", "Open AI Gateway", "", "AI"},
        {"open.feeds", "Open RSS Feeds", "", "Study"},
        {"open.bench", "Open Human Benchmark", "", "Utilities"},
        {"open.tools", "Open Swiss Army Tools", "", "Utilities"},
        {"open.hw", "Open Hardware Test Lab", "", "Utilities"},
        {"open.focus", "Open Focus & White Noise", "", "Utilities"},
        {"open.pad", "Open Scratchpad", "", "Utilities"},
        {"open.arcade", "Open Offline Arcade", "", "Utilities"},
        {"open.settings", "Open MDR Settings", "", "Navigation"},
        {"open.sync", "Open BYOS Multi-Device Sync", "", "Sync"},
        {"toggle.shields", "Toggle Built-in Shields (Adblock)", "", "Shields"},
        {"toggle.compactMode", "Toggle Compact Immersive Mode", "Alt+Shift+C", "Window"},
        {"toggle.verticalTabs", "Toggle Native Vertical Tabs", "Alt+Shift+V", "Window"},
        {"memory.sleepInactive", "Sleep Inactive Background Tabs", "", "Performance"},
        {"toggle.readerMode", "Toggle In-Place Reader View", "Alt+R", "Page"},
        {"toggle.focusRuler", "Toggle Reading Focus Ruler", "", "Page"},
        {"toggle.godMode", "Toggle God Mode", "Alt+G", "Page"},
        {"toggle.redline", "Toggle Redline Inspector", "", "Design"},
        {"toggle.a11y", "Toggle A11y & Tab Order Audit", "", "Design"},
        {"action.translateBilingual", "Toggle Bilingual Translation", "", "AI"},
        {"action.tearOffDom", "Tear Off DOM Element (PiP)", "", "Page"},
        {"action.physics", "DOM Physics Destruction", "", "Fun"},
        {"capture.full", "Capture Full Page", "Alt+Shift+1", "Capture"},
        {"capture.visible", "Capture Visible Area", "Alt+Shift+3", "Capture"},
        {"capture.area", "Capture Area / DOM", "Alt+Shift+4", "Capture"},
        {"capture.pdf", "Export Full Page PDF", "", "Capture"},
        {"capture.allTabs", "Capture All Open Tabs", "", "Capture"},
        {"toggle.splitView", "Toggle Split View", "", "Window"},
        {"toggle.multiViewport", "Toggle Desktop + Mobile Sync", "", "Window"},
        {"toggle.hud", "Toggle Gaming Performance HUD", "", "Kernel"},
        {"open.sidepanel", "Open Unified Side Sheet", "", "Window"},
        {"music.toggle", "Play / Pause Background Media", "", "Media"},
        {"music.next", "Next Track", "", "Media"},
        {"music.prev", "Previous Track", "", "Media"},
        {"tab.archive", "Archive & Close Active Tab (Done)", "", "Tabs"},
    };
    base::ListValue list;
    for (const auto& c : kCommands) {
      base::DictValue d;
      d.Set("id", c.id);
      d.Set("label", c.label);
      if (c.shortcut[0] != '\0') {
        d.Set("shortcut", c.shortcut);
      }
      d.Set("category", c.category);
      list.Append(std::move(d));
    }
    Resolve(callback_id, base::Value(std::move(list)));
    return true;
  }

  if (method == "browser.runCommand") {
    const std::string cmd_id = FindStr(params, "commandId");
    const base::DictValue* cmd_args = params.FindDict("args");
    const std::string args_json =
        cmd_args ? base::WriteJson(*cmd_args).value_or("{}") : "{}";
    const int tab_id = FindInt(params, "tabId",
                               cmd_args ? FindInt(*cmd_args, "tabId", 0) : 0);

    if ((cmd_id == "open.sidepanel" || cmd_id == "sidepanel.open" ||
         cmd_id == "toggle.sidepanel") &&
        core->shell_delegate()) {
      core->shell_delegate()->OpenSideSheet(
          profile, cmd_args ? FindStr(*cmd_args, "tab") : "");
    } else if ((cmd_id == "palette.open" || cmd_id == "open.palette") &&
               core->shell_delegate()) {
      core->shell_delegate()->ShowCommandPalette(profile);
    } else if (cmd_id == "tab.new" || cmd_id == "open.newtab") {
      if (ProfileBrowserCollection* col =
              ProfileBrowserCollection::GetForProfile(profile)) {
        if (BrowserWindowInterface* b = col->FindTabbedBrowser(true)) {
          chrome::AddTabAt(b, GURL(kMdrHomeUrl), -1, true);
        }
      }
    } else if (cmd_id == "open.glance" && core->shell_delegate()) {
      const GURL target(cmd_args ? FindStr(*cmd_args, "url") : "");
      if (target.is_valid()) {
        core->shell_delegate()->OpenGlance(profile, FindTargetWebContents(tab_id),
                                           target);
      }
    } else if (cmd_id.starts_with("open.")) {
      const std::string host = cmd_id.substr(5);
      GURL target("mdr://" + host + "/");
      if (core->shell_delegate() &&
          core->shell_delegate()->OpenUrlSmart(profile, target,
                                               /*foreground=*/true)) {
        // Routed via Split-View-aware MDR tab deduplication.
      } else if (ProfileBrowserCollection* col =
                     ProfileBrowserCollection::GetForProfile(profile)) {
        if (BrowserWindowInterface* b = col->FindTabbedBrowser(true)) {
          chrome::AddTabAt(b, target, -1, true);
        }
      }
    } else if ((cmd_id == "toggle.splitView" || cmd_id == "view.split") &&
               core->shell_delegate()) {
      core->shell_delegate()->ToggleSplitView(profile);
    } else if ((cmd_id == "toggle.multiViewport" ||
                cmd_id == "view.splitSync") &&
               core->shell_delegate()) {
      std::optional<bool> force_enabled;
      if (cmd_args) {
        force_enabled = cmd_args->FindBool("enabled");
      }
      core->shell_delegate()->ToggleMultiViewportSync(profile, force_enabled);
    } else if (cmd_id == "toggle.compactMode" && core->shell_delegate()) {
      std::optional<bool> force_enabled;
      if (cmd_args) {
        force_enabled = cmd_args->FindBool("enabled");
      }
      core->shell_delegate()->ToggleCompactMode(profile, force_enabled);
    } else if (cmd_id == "toggle.verticalTabs" && core->shell_delegate()) {
      std::optional<bool> force_enabled;
      if (cmd_args) {
        force_enabled = cmd_args->FindBool("enabled");
      }
      core->shell_delegate()->ToggleVerticalTabs(profile, force_enabled);
    } else if (cmd_id == "toggle.shields" && core->shields_engine()) {
      const bool next_sh =
          cmd_args && cmd_args->FindBool("enabled").has_value()
              ? *cmd_args->FindBool("enabled")
              : !core->shields_engine()->IsGlobalEnabled();
      core->shields_engine()->SetGlobalEnabled(next_sh);
      if (pref_service) {
        pref_service->SetBoolean(prefs::kMdrShieldsEnabled, next_sh);
      }
      base::DictValue st = core->shields_engine()->GetStatusDict(0, "");
      core->BroadcastEvent("shields:changed", base::Value(st.Clone()));
      core->BroadcastEvent("shields:updated", base::Value(std::move(st)));
    } else if (cmd_id == "memory.sleepInactive" &&
               core->memory_saver_service()) {
      core->memory_saver_service()->SleepInactiveTabsNow();
    } else if (cmd_id == "toggle.hud") {
      const bool next_hud =
          cmd_args && cmd_args->FindBool("enabled").has_value()
              ? *cmd_args->FindBool("enabled")
              : !(pref_service && pref_service->GetBoolean(prefs::kMdrHudEnabled));
      if (pref_service) {
        pref_service->SetBoolean(prefs::kMdrHudEnabled, next_hud);
      }
      if (core->shell_delegate()) {
        core->shell_delegate()->ApplyHud(profile, next_hud);
      }
      base::DictValue hud_evt;
      hud_evt.Set("enabled", next_hud);
      core->BroadcastEvent("hud:changed", base::Value(std::move(hud_evt)));
    } else if (cmd_id == "music.control" || cmd_id.starts_with("music.")) {
      const std::string action =
          cmd_id == "music.control"
              ? (cmd_args ? FindStr(*cmd_args, "action", "toggle") : "toggle")
              : cmd_id.substr(6);
      if (core->shell_delegate()) {
        core->shell_delegate()->ControlMediaSession(profile, action);
      }
    } else if (cmd_id == "tab.focus" && core->shell_delegate()) {
      core->shell_delegate()->FocusTab(profile, tab_id);
    } else if ((cmd_id == "tab.archive" || cmd_id == "tab.done") &&
               core->shell_delegate()) {
      core->shell_delegate()->ArchiveTab(profile, tab_id);
    } else if (cmd_id.starts_with("record.")) {
      if (cmd_id == "record.region" && core->shell_delegate()) {
        core->shell_delegate()->CaptureScreenshot(
            profile, FindTargetWebContents(tab_id), "recordArea", "png", {},
            base::DoNothing());
      } else if (cmd_id == "record.timelapse" && core->shell_delegate()) {
        core->shell_delegate()->CaptureScreenshot(
            profile, FindTargetWebContents(tab_id), "timelapseArea", "png", {},
            base::DoNothing());
      } else if (core->shell_delegate()) {
        core->shell_delegate()->OpenSideSheet(profile, "record");
      }
    } else if (cmd_id.starts_with("capture.") && core->shell_delegate()) {
      std::string mode = "visible";
      std::string format = "png";
      if (cmd_id == "capture.full") {
        mode = "full";
      } else if (cmd_id == "capture.area" || cmd_id == "capture.region") {
        mode = "area";
      } else if (cmd_id == "capture.recordArea") {
        mode = "recordArea";
      } else if (cmd_id == "capture.timelapseArea") {
        mode = "timelapseArea";
      } else if (cmd_id == "capture.pdf") {
        mode = "full";
        format = "pdf";
      } else if (cmd_id == "capture.allTabs") {
        mode = "allTabs";
      }
      core->shell_delegate()->CaptureScreenshot(
          profile, FindTargetWebContents(tab_id), mode, format, {},
          base::DoNothing());
    } else if (cmd_id == "page.dispatch") {
      const std::string action = NormalizePageActionName(
          cmd_args ? FindStr(*cmd_args, "action") : "");
      if (action == "eyeDropper" && core->shell_delegate()) {
        core->shell_delegate()->StartNativeEyeDropper(profile);
      } else if (content::WebContents* wc = FindTargetWebContents(tab_id)) {
        if (!action.empty()) {
          MdrTabHelper::GetOrCreateForWebContents(wc)->ExecutePageAction(
              action, args_json);
        }
      }
    } else if (content::WebContents* wc = FindTargetWebContents(tab_id)) {
      MdrTabHelper* helper = MdrTabHelper::GetOrCreateForWebContents(wc);
      if (cmd_id == "action.physics") {
        helper->TriggerPhysicsDestruction();
      } else if (cmd_id == "action.tearOffDom") {
        helper->TearOffElement("");
      } else if (cmd_id == "toggle.godMode") {
        const bool next_gm = !helper->god_mode();
        helper->SetGodModeVisibilitySpoof(next_gm);
        base::DictValue gm_evt;
        gm_evt.Set("enabled", next_gm);
        core->BroadcastEvent("godmode:changed", base::Value(std::move(gm_evt)));
      } else {
        helper->ExecutePageAction(cmd_id, args_json);
      }
    }
    base::DictValue evt;
    evt.Set("commandId", cmd_id);
    if (cmd_args) {
      evt.Set("args", cmd_args->Clone());
    }
    core->BroadcastEvent("browser:command", base::Value(std::move(evt)));
    Resolve(callback_id, base::Value());
    return true;
  }

  if (method == "browser.capture") {
    content::WebContents* target =
        FindTargetWebContents(FindInt(params, "tabId", 0));
    const std::string mode = FindStr(params, "mode", "visible");
    const std::string format = FindStr(params, "format", "png");
    std::vector<std::string> batch_urls;
    if (const base::ListValue* urls_list = params.FindList("urls")) {
      for (const auto& u : *urls_list) {
        if (u.is_string() && !u.GetString().empty()) {
          batch_urls.push_back(u.GetString());
        }
      }
    }
    if (core->shell_delegate()) {
      core->shell_delegate()->CaptureScreenshot(
          profile, target, mode, format, batch_urls,
          base::BindOnce(
              [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
                 base::DictValue result) {
                if (self) {
                  self->Resolve(cb_id, base::Value(std::move(result)));
                }
              },
              weak_ptr_factory_.GetWeakPtr(), callback_id));
      return true;
    }

    content::RenderWidgetHostView* view =
        target ? target->GetRenderWidgetHostView() : nullptr;
    if (!view || !view->IsSurfaceAvailableForCopy()) {
      base::DictValue out;
      out.Set("ok", false);
      Resolve(callback_id, base::Value(std::move(out)));
      return true;
    }
    view->CopyFromSurface(
        gfx::Rect(), gfx::Size(), base::Seconds(10),
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               const content::CopyFromSurfaceResult& result) {
              if (!self) {
                return;
              }
              if (!result.has_value() || result->bitmap.drawsNothing()) {
                base::DictValue out;
                out.Set("ok", false);
                self->Resolve(cb_id, base::Value(std::move(out)));
                return;
              }
              auto encoded = gfx::PNGCodec::EncodeBGRASkBitmap(
                  result->bitmap, /*discard_transparency=*/false);
              if (!encoded.has_value()) {
                base::DictValue out;
                out.Set("ok", false);
                self->Resolve(cb_id, base::Value(std::move(out)));
                return;
              }
              std::string data_url =
                  "data:image/png;base64," + base::Base64Encode(*encoded);
              base::ThreadPool::PostTaskAndReplyWithResult(
                  FROM_HERE,
                  {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
                   base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
                  base::BindOnce(&SavePngToDownloadsBlocking,
                                 std::move(*encoded)),
                  base::BindOnce(
                      [](base::WeakPtr<MdrMessageHandler> h, std::string id,
                         std::string durl, std::string saved_path) {
                        if (!h) {
                          return;
                        }
                        base::DictValue out;
                        out.Set("ok", !saved_path.empty());
                        if (!saved_path.empty()) {
                          out.Set("path", std::move(saved_path));
                        }
                        out.Set("dataUrl", std::move(durl));
                        h->Resolve(id, base::Value(std::move(out)));
                      },
                      self, std::move(cb_id), std::move(data_url)));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "browser.xray") {
    Resolve(callback_id, base::Value(core->xray_telemetry()->GetSnapshot(
                             FindInt(params, "tabId", 0))));
    return true;
  }

  if (method == "browser.setDilation") {
    const double rate =
        std::clamp(params.FindDouble("rate").value_or(1.0), 0.1, 10.0);
    if (pref_service) {
      pref_service->SetDouble(prefs::kMdrTimeDilation, rate);
    }
    if (content::WebContents* wc =
            FindTargetWebContents(FindInt(params, "tabId", 0))) {
      MdrTabHelper::GetOrCreateForWebContents(wc)->SetTimeDilation(rate);
    }
    base::DictValue out;
    out.Set("rate", rate);
    Resolve(callback_id, base::Value(std::move(out)));
    return true;
  }

  if (method == "browser.setShader") {
    const int preset_id = ResolveShaderPresetId(params);
    const double intensity =
        std::clamp(params.FindDouble("intensity").value_or(1.0), 0.0, 2.0);
    if (pref_service) {
      pref_service->SetInteger(prefs::kMdrShaderPresetId, preset_id);
      pref_service->SetDouble(prefs::kMdrShaderIntensity, intensity);
    }
    if (core->shell_delegate()) {
      core->shell_delegate()->ApplyShader(profile, preset_id, intensity);
    }
    base::DictValue evt;
    evt.Set("presetId", preset_id);
    evt.Set("intensity", intensity);
    core->BroadcastEvent("shader:changed", base::Value(std::move(evt)));
    Resolve(callback_id, base::Value());
    return true;
  }

  if (method == "browser.setHud") {
    const bool enabled = params.FindBool("enabled").value_or(false);
    if (pref_service) {
      pref_service->SetBoolean(prefs::kMdrHudEnabled, enabled);
    }
    if (core->shell_delegate()) {
      core->shell_delegate()->ApplyHud(profile, enabled);
    }
    base::DictValue evt;
    evt.Set("enabled", enabled);
    core->BroadcastEvent("hud:changed", base::Value(std::move(evt)));
    Resolve(callback_id, base::Value());
    return true;
  }

  if (method == "browser.setAudio") {
    const int tab_id = FindInt(params, "tabId", 0);
    content::WebContents* wc = FindTargetWebContents(tab_id);
    double default_gain = 1.0;
    if (wc && core->shell_delegate() && !params.Find("volume") &&
        !params.Find("gain")) {
      base::DictValue tab_info;
      core->shell_delegate()->EnrichTabInfo(wc, tab_info);
      if (auto v = tab_info.FindDouble("volume")) {
        default_gain = *v;
      }
    }
    const float gain = static_cast<float>(std::clamp(
        params.FindDouble("volume")
            .value_or(params.FindDouble("gain").value_or(default_gain)),
        0.0, 4.0));
    const bool voice_boost = params.FindBool("voiceBoost")
                                 .value_or(params.FindBool("voiceEnhance")
                                               .value_or(false));
    const bool denoise = params.FindBool("denoise").value_or(false);
    if (wc && core->shell_delegate()) {
      core->shell_delegate()->ApplyTabAudioDsp(wc, gain, voice_boost, denoise);
    }
    base::DictValue evt = params.Clone();
    evt.Set("volume", static_cast<double>(gain));
    evt.Set("gain", static_cast<double>(gain));
    evt.Set("voiceBoost", voice_boost);
    evt.Set("voiceEnhance", voice_boost);
    core->BroadcastEvent("audio:changed", base::Value(std::move(evt)));
    Resolve(callback_id, base::Value());
    return true;
  }

  if (method == "browser.kernelState") {
    base::DictValue state;
    state.Set("shaderPresetId",
              pref_service ? pref_service->GetInteger(prefs::kMdrShaderPresetId)
                           : 0);
    state.Set(
        "shaderIntensity",
        pref_service ? pref_service->GetDouble(prefs::kMdrShaderIntensity)
                     : 1.0);
    state.Set("timeDilation",
              pref_service ? pref_service->GetDouble(prefs::kMdrTimeDilation)
                           : 1.0);
    state.Set("hudEnabled",
              pref_service && pref_service->GetBoolean(prefs::kMdrHudEnabled));
    bool god_mode = false;
    double audio_gain = 1.0;
    if (content::WebContents* wc =
            FindTargetWebContents(FindInt(params, "tabId", 0))) {
      god_mode = MdrTabHelper::GetOrCreateForWebContents(wc)->god_mode();
      if (core->shell_delegate()) {
        base::DictValue info;
        core->shell_delegate()->EnrichTabInfo(wc, info);
        if (auto v = info.FindDouble("volume")) {
          audio_gain = *v;
        }
      }
    }
    state.Set("godMode", god_mode);
    state.Set("audioGain", audio_gain);
    Resolve(callback_id, base::Value(std::move(state)));
    return true;
  }

  if (method == "browser.setFocusTimer") {
    // A running timer goes on after its tab was closed.
    if (auto* contents = web_ui() ? web_ui()->GetWebContents() : nullptr;
        contents && contents->GetLastCommittedURL().host() == kMdrFocusHost) {
      core->background_pages()->SetRunning(
          contents, params.FindBool("running").value_or(false));
    }
    core->SetFocusTimerState(std::move(params));
    Resolve(callback_id, base::Value());
    return true;
  }

  if (method == "browser.containers.list") {
    core->db()
        .AsyncCall(&MdrDatabase::ListContainers)
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::ListValue list) {
              if (self) {
                self->Resolve(cb_id, base::Value(std::move(list)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "browser.containers.upsert") {
    base::DictValue prof = params.FindDict("profile")
                               ? params.FindDict("profile")->Clone()
                               : std::move(params);
    core->db()
        .AsyncCall(&MdrDatabase::UpsertContainer)
        .WithArgs(std::move(prof))
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::ListValue list) {
              if (self) {
                if (MdrCoreService* c = self->GetCoreService();
                    c && c->shell_delegate()) {
                  c->shell_delegate()->RefreshContainers(self->GetProfile());
                }
                self->Resolve(cb_id, base::Value(std::move(list)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "browser.containers.delete") {
    core->db()
        .AsyncCall(&MdrDatabase::DeleteContainer)
        .WithArgs(FindStr(params, "id"))
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::ListValue list) {
              if (self) {
                if (MdrCoreService* c = self->GetCoreService();
                    c && c->shell_delegate()) {
                  c->shell_delegate()->RefreshContainers(self->GetProfile());
                }
                self->Resolve(cb_id, base::Value(std::move(list)));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  if (method == "browser.workspaces.switch") {
    const base::ListValue* tabs_list = params.FindList("tabs");
    const base::ListValue* books_list = params.FindList("books");
    const std::string ws_id = FindStr(params, "id");
    if (tabs_list || books_list) {
      const int opened = OpenWorkspaceEntries(
          profile, web_ui() ? web_ui()->GetWebContents() : nullptr, tabs_list,
          books_list);
      base::DictValue out;
      out.Set("ok", true);
      out.Set("opened", opened);
      Resolve(callback_id, base::Value(std::move(out)));
      return true;
    }
    if (ws_id.empty()) {
      base::DictValue out;
      out.Set("ok", false);
      out.Set("opened", 0);
      Resolve(callback_id, base::Value(std::move(out)));
      return true;
    }
    core->db()
        .AsyncCall(&MdrDatabase::ListWorkspaces)
        .Then(base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               std::string target_id, base::ListValue workspaces) {
              if (!self) {
                return;
              }
              for (const auto& item : workspaces) {
                const base::DictValue* ws = item.GetIfDict();
                if (!ws || FindStr(*ws, "id") != target_id) {
                  continue;
                }
                const int opened = OpenWorkspaceEntries(
                    self->GetProfile(),
                    self->web_ui() ? self->web_ui()->GetWebContents() : nullptr,
                    ws->FindList("tabs"), ws->FindList("books"));
                base::DictValue out;
                out.Set("ok", true);
                out.Set("opened", opened);
                self->Resolve(cb_id, base::Value(std::move(out)));
                return;
              }
              base::DictValue out;
              out.Set("ok", false);
              out.Set("opened", 0);
              self->Resolve(cb_id, base::Value(std::move(out)));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id, ws_id));
    return true;
  }

  if (method == "browser.openPipDom") {
    if (content::WebContents* wc =
            FindTargetWebContents(FindInt(params, "tabId", 0))) {
      MdrTabHelper::GetOrCreateForWebContents(wc)->TearOffElement(
          FindStr(params, "selector"));
    }
    Resolve(callback_id, base::Value());
    return true;
  }

  if (method == "browser.toggleGodMode") {
    const bool enabled = params.FindBool("enabled").value_or(true);
    if (content::WebContents* wc =
            FindTargetWebContents(FindInt(params, "tabId", 0))) {
      MdrTabHelper::GetOrCreateForWebContents(wc)->SetGodModeVisibilitySpoof(
          enabled);
    }
    base::DictValue gm_evt;
    gm_evt.Set("enabled", enabled);
    core->BroadcastEvent("godmode:changed", base::Value(std::move(gm_evt)));
    Resolve(callback_id, base::Value());
    return true;
  }

  return false;
}

// ── Screen Recorder RPCs (record.*) ─────────────────────────────────────────

bool MdrMessageHandler::HandleRecordRpc(const std::string& callback_id,
                                        const std::string& method,
                                        base::DictValue params) {
  Profile* profile = GetProfile();
  MdrCoreService* core = GetCoreService();
  if (!profile || !core) {
    Reject(callback_id, "MDR core service unavailable");
    return true;
  }

  if (method == "record.getPendingRegion") {
    base::DictValue out;
    if (auto pending = core->ConsumePendingRecordRegion()) {
      out.Set("pending", std::move(*pending));
    }
    Resolve(callback_id, base::Value(std::move(out)));
    return true;
  }

  if (method == "record.getStatus") {
    Resolve(callback_id, base::Value(core->recording_status().Clone()));
    return true;
  }

  if (method == "record.setStatus") {
    core->SetRecordingStatus(std::move(params));
    Resolve(callback_id, base::Value(true));
    return true;
  }

  if (method == "record.open") {
    if (core->shell_delegate()) {
      core->shell_delegate()->OpenSideSheet(profile, "record");
    }
    Resolve(callback_id, base::Value(true));
    return true;
  }

  if (method == "record.pickArea") {
    const std::string intent = FindStr(params, "intent", "record");
    const std::string mode =
        intent == "timelapse" ? "timelapseArea"
                              : (intent == "screenshot" ? "area" : "recordArea");
    if (core->shell_delegate()) {
      core->shell_delegate()->CaptureScreenshot(
          profile, FindTargetWebContents(FindInt(params, "tabId", 0)), mode,
          "png", {}, base::DoNothing());
    }
    Resolve(callback_id, base::Value(true));
    return true;
  }

  if (method == "record.listTabs") {
    base::ListValue tabs;
    if (ProfileBrowserCollection* col =
            ProfileBrowserCollection::GetForProfile(profile)) {
      col->ForEach(
          [&](BrowserWindowInterface* browser) {
            TabStripModel* model =
                browser ? browser->GetTabStripModel() : nullptr;
            if (!model) {
              return true;
            }
            content::WebContents* active_wc = model->GetActiveWebContents();
            for (int i = 0; i < model->count(); ++i) {
              content::WebContents* wc = model->GetWebContentsAt(i);
              if (!wc) {
                continue;
              }
              const GURL& url = wc->GetLastCommittedURL();
              if (url.SchemeIs(kMdrScheme) && url.host() == kMdrSidePanelHost) {
                continue;
              }
              base::DictValue t;
              t.Set("tabId", sessions::SessionTabHelper::IdForTab(wc).id());
              t.Set("title", base::UTF16ToUTF8(wc->GetTitle()));
              t.Set("url", url.spec());
              t.Set("active", wc == active_wc);
              tabs.Append(std::move(t));
            }
            return true;
          },
          BrowserCollection::Order::kActivation);
    }
    Resolve(callback_id, base::Value(std::move(tabs)));
    return true;
  }

  if (method == "record.grabTabFrame") {
    const int tab_id = FindInt(params, "tabId", 0);
    const std::string fmt = base::ToLowerASCII(FindStr(params, "format", "jpeg"));
    const int quality = std::clamp(FindInt(params, "quality", 86), 40, 100);
    content::WebContents* target = FindTargetWebContents(tab_id);
    content::RenderWidgetHostView* view =
        target ? target->GetRenderWidgetHostView() : nullptr;
    if (!view || !view->IsSurfaceAvailableForCopy()) {
      base::DictValue err;
      err.Set("ok", false);
      err.Set("reason", "surface_unavailable");
      Resolve(callback_id, base::Value(std::move(err)));
      return true;
    }

    const int64_t capture_ts =
        base::Time::Now().InMillisecondsSinceUnixEpoch();
    view->CopyFromSurface(
        gfx::Rect(), gfx::Size(), base::Seconds(4),
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               std::string format, int jpeg_quality, int64_t ts_ms,
               const content::CopyFromSurfaceResult& result) {
              if (!self) {
                return;
              }
              if (!result.has_value() || result->bitmap.drawsNothing()) {
                base::DictValue err;
                err.Set("ok", false);
                err.Set("reason", "empty_bitmap");
                self->Resolve(cb_id, base::Value(std::move(err)));
                return;
              }
              const int w = result->bitmap.width();
              const int h = result->bitmap.height();
              const bool use_png = format == "png";
              base::ThreadPool::PostTaskAndReplyWithResult(
                  FROM_HERE,
                  {base::TaskPriority::USER_VISIBLE,
                   base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
                  base::BindOnce(
                      [](SkBitmap bmp, bool png, int q) -> std::string {
                        if (png) {
                          auto enc = gfx::PNGCodec::EncodeBGRASkBitmap(
                              bmp, /*discard_transparency=*/true);
                          if (!enc) {
                            return {};
                          }
                          return "data:image/png;base64," +
                                 base::Base64Encode(*enc);
                        }
                        auto enc = gfx::JPEGCodec::Encode(bmp, q);
                        if (!enc) {
                          return {};
                        }
                        return "data:image/jpeg;base64," +
                               base::Base64Encode(*enc);
                      },
                      result->bitmap, use_png, jpeg_quality),
                  base::BindOnce(
                      [](base::WeakPtr<MdrMessageHandler> h, std::string id,
                         int width, int height, int64_t ts, std::string durl) {
                        if (!h) {
                          return;
                        }
                        base::DictValue out;
                        out.Set("ok", !durl.empty());
                        out.Set("width", width);
                        out.Set("height", height);
                        out.Set("timestampMs", static_cast<double>(ts));
                        if (!durl.empty()) {
                          out.Set("dataUrl", std::move(durl));
                        }
                        h->Resolve(id, base::Value(std::move(out)));
                      },
                      self, std::move(cb_id), w, h, ts_ms));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id, fmt, quality,
            capture_ts));
    return true;
  }

  if (method == "record.saveBegin") {
    const std::string prefix = FindStr(params, "prefix", "mdr-record");
    const std::string ext = SanitizeRecordExt(FindStr(params, "ext", "mp4"));
    const std::string session_id =
        "rec_" + base::NumberToString(++record_save_seq_);
    base::ThreadPool::PostTaskAndReplyWithResult(
        FROM_HERE,
        {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
         base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
        base::BindOnce(&BeginRecordSaveBlocking, prefix, ext),
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               std::string sid,
               std::pair<base::FilePath, base::FilePath> paths) {
              if (!self) {
                return;
              }
              if (paths.first.empty() || paths.second.empty()) {
                base::DictValue err;
                err.Set("ok", false);
                self->Resolve(cb_id, base::Value(std::move(err)));
                return;
              }
              RecordSaveSession sess;
              sess.temp_path = std::move(paths.first);
              sess.final_path = std::move(paths.second);
              self->record_save_sessions_[sid] = std::move(sess);
              base::DictValue out;
              out.Set("ok", true);
              out.Set("sessionId", std::move(sid));
              self->Resolve(cb_id, base::Value(std::move(out)));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id, session_id));
    return true;
  }

  if (method == "record.saveChunk") {
    const std::string sid = FindStr(params, "sessionId");
    const std::string chunk = FindStr(params, "dataBase64");
    auto it = record_save_sessions_.find(sid);
    if (it == record_save_sessions_.end() || chunk.empty()) {
      base::DictValue err;
      err.Set("ok", false);
      Resolve(callback_id, base::Value(std::move(err)));
      return true;
    }
    const base::FilePath temp_path = it->second.temp_path;
    base::ThreadPool::PostTaskAndReplyWithResult(
        FROM_HERE,
        {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
         base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
        base::BindOnce(&AppendRecordChunkBlocking, temp_path, chunk),
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               std::string session_id, int64_t written) {
              if (!self) {
                return;
              }
              base::DictValue out;
              if (written >= 0) {
                if (auto sit = self->record_save_sessions_.find(session_id);
                    sit != self->record_save_sessions_.end()) {
                  sit->second.bytes_written += static_cast<uint64_t>(written);
                  out.Set("totalBytes",
                          static_cast<double>(sit->second.bytes_written));
                }
                out.Set("ok", true);
              } else {
                out.Set("ok", false);
              }
              self->Resolve(cb_id, base::Value(std::move(out)));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id, sid));
    return true;
  }

  if (method == "record.saveFinish") {
    const std::string sid = FindStr(params, "sessionId");
    auto it = record_save_sessions_.find(sid);
    if (it == record_save_sessions_.end()) {
      base::DictValue err;
      err.Set("ok", false);
      Resolve(callback_id, base::Value(std::move(err)));
      return true;
    }
    RecordSaveSession sess = std::move(it->second);
    record_save_sessions_.erase(it);
    base::ThreadPool::PostTaskAndReplyWithResult(
        FROM_HERE,
        {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
         base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
        base::BindOnce(&FinishRecordSaveBlocking, sess.temp_path,
                       sess.final_path),
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               uint64_t total_bytes, base::FilePath saved) {
              if (!self) {
                return;
              }
              if (!saved.empty()) {
                if (MdrCoreService* c = self->GetCoreService();
                    c && c->shell_delegate()) {
                  c->shell_delegate()->RecordRecentMediaFile(saved);
                }
              }
              base::DictValue out;
              out.Set("ok", !saved.empty());
              if (!saved.empty()) {
                out.Set("path", saved.AsUTF8Unsafe());
                out.Set("filename", saved.BaseName().AsUTF8Unsafe());
                out.Set("sizeBytes", static_cast<double>(total_bytes));
              }
              self->Resolve(cb_id, base::Value(std::move(out)));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id, sess.bytes_written));
    return true;
  }

  if (method == "record.saveFile") {
    const std::string prefix = FindStr(params, "prefix", "mdr-record");
    const std::string ext = SanitizeRecordExt(FindStr(params, "ext", "mp4"));
    const std::string b64 = FindStr(params, "dataBase64");
    base::ThreadPool::PostTaskAndReplyWithResult(
        FROM_HERE,
        {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
         base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
        base::BindOnce(&WriteRecordFileBlocking, prefix, ext, b64),
        base::BindOnce(
            [](base::WeakPtr<MdrMessageHandler> self, std::string cb_id,
               base::FilePath saved) {
              if (!self) {
                return;
              }
              if (!saved.empty()) {
                if (MdrCoreService* c = self->GetCoreService();
                    c && c->shell_delegate()) {
                  c->shell_delegate()->RecordRecentMediaFile(saved);
                }
              }
              base::DictValue out;
              out.Set("ok", !saved.empty());
              if (!saved.empty()) {
                out.Set("path", saved.AsUTF8Unsafe());
                out.Set("filename", saved.BaseName().AsUTF8Unsafe());
              }
              self->Resolve(cb_id, base::Value(std::move(out)));
            },
            weak_ptr_factory_.GetWeakPtr(), callback_id));
    return true;
  }

  return false;
}

// ── Native Open File Dialog ─────────────────────────────────────────────────

void MdrMessageHandler::OpenNativeFileDialog(const std::string& callback_id,
                                             const base::ListValue* filters,
                                             PendingDialogKind kind) {
  if (file_dialog_) {
    file_dialog_->ListenerDestroyed();
    file_dialog_.reset();
  }
  pending_dialog_callback_id_ = callback_id;
  pending_dialog_kind_ = kind;

  file_dialog_ = ui::SelectFileDialog::Create(this, /*policy=*/nullptr);
  if (!file_dialog_) {
    Resolve(callback_id, base::Value());
    return;
  }

  ui::SelectFileDialog::FileTypeInfo file_types;
  file_types.include_all_files = true;
  if (kind != PendingDialogKind::kFolder && filters && !filters->empty()) {
    std::vector<base::FilePath::StringType> exts;
    for (const auto& f : *filters) {
      if (f.is_string() && !f.GetString().empty()) {
        std::string clean = f.GetString();
        if (clean.front() == '.') {
          clean.erase(clean.begin());
        }
        exts.push_back(base::FilePath::FromUTF8Unsafe(clean).value());
      }
    }
    if (!exts.empty()) {
      file_types.extensions.push_back(std::move(exts));
    }
  }

  gfx::NativeWindow parent_window =
      web_ui() && web_ui()->GetWebContents()
          ? web_ui()->GetWebContents()->GetTopLevelNativeWindow()
          : gfx::NativeWindow();
  const ui::SelectFileDialog::Type dialog_type =
      kind == PendingDialogKind::kFolder
          ? ui::SelectFileDialog::SELECT_FOLDER
          : ui::SelectFileDialog::SELECT_OPEN_FILE;
  file_dialog_->SelectFile(
      dialog_type, std::u16string(), base::FilePath(),
      kind == PendingDialogKind::kFolder ? nullptr : &file_types, 0,
      base::FilePath::StringType(), parent_window);
}

void MdrMessageHandler::FileSelected(const ui::SelectedFileInfo& file,
                                     int /*index*/) {
  const std::string cb_id = std::move(pending_dialog_callback_id_);
  const PendingDialogKind kind = pending_dialog_kind_;
  file_dialog_.reset();

  const base::FilePath selected = file.path();
  if (kind == PendingDialogKind::kFolder) {
    base::DictValue out;
    out.Set("path", selected.AsUTF8Unsafe());
    Resolve(cb_id, base::Value(std::move(out)));
    return;
  }

  if (MdrCoreService* core = GetCoreService()) {
    core->file_registry()->RegisterFile(selected);
  }

  if (kind == PendingDialogKind::kCustomFont) {
    base::DictValue entry;
    entry.Set("name", selected.BaseName().RemoveExtension().AsUTF8Unsafe());
    entry.Set("path", selected.AsUTF8Unsafe());
    if (Profile* profile = GetProfile(); profile && profile->GetPrefs()) {
      base::DictValue snap = prefs::GetSettingsSnapshot(profile->GetPrefs());
      base::ListValue custom_fonts;
      if (base::ListValue* existing = snap.FindList("customFonts")) {
        custom_fonts = existing->Clone();
      }
      custom_fonts.Append(entry.Clone());
      base::DictValue patch;
      patch.Set("customFonts", std::move(custom_fonts));
      base::DictValue next =
          prefs::UpdateSettingsSnapshot(profile->GetPrefs(), patch);
      if (MdrCoreService* core = GetCoreService()) {
        if (core->shell_delegate()) {
          core->shell_delegate()->OnCustomFontImported(
              profile, selected.AsUTF8Unsafe());
          core->shell_delegate()->OnSettingsChanged(profile, next);
        }
        core->BroadcastEvent("settings:changed", base::Value(std::move(next)));
      }
    }
    Resolve(cb_id, base::Value(std::move(entry)));
  } else {
    Resolve(cb_id, base::Value(selected.AsUTF8Unsafe()));
  }
}

void MdrMessageHandler::FileSelectionCanceled() {
  const std::string cb_id = std::move(pending_dialog_callback_id_);
  file_dialog_.reset();
  Resolve(cb_id, base::Value());
}

}  // namespace mdr
