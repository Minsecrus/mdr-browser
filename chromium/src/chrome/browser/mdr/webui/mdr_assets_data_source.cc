// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/webui/mdr_assets_data_source.h"

#include <memory>
#include <utility>

#include "base/base_paths.h"
#include "base/containers/flat_map.h"
#include "base/files/file_path.h"
#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/logging.h"
#include "base/memory/ref_counted_memory.h"
#include "base/no_destructor.h"
#include "base/path_service.h"
#include "base/strings/string_util.h"
#include "base/supports_user_data.h"
#include "base/synchronization/lock.h"
#include "base/task/thread_pool.h"
#include "chrome/common/mdr/mdr_file_extensions.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "content/public/browser/browser_context.h"
#include "services/network/public/mojom/content_security_policy.mojom.h"
#include "third_party/zlib/google/zip_reader.h"
#include "url/gurl.h"

namespace mdr {

namespace {

constexpr uint64_t kMaxAssetBytes = 32 * 1024 * 1024;
constexpr char kMdrDataSourcesRegisteredKey[] = "mdr_data_sources_registered";

class MdrDataSourcesRegisteredMarker : public base::SupportsUserData::Data {
 public:
  MdrDataSourcesRegisteredMarker() = default;
  ~MdrDataSourcesRegisteredMarker() override = default;
};

// Process-wide cache of mdr_assets.zip entries with dev dist/ fallback.
class MdrAssetBundleCache {
 public:
  static MdrAssetBundleCache* GetInstance() {
    static base::NoDestructor<MdrAssetBundleCache> instance;
    return instance.get();
  }

  std::optional<std::string> ReadAsset(std::string_view raw_path) {
    std::string key(raw_path);
    while (!key.empty() && key.front() == '/') {
      key.erase(key.begin());
    }
    if (key.empty() || key.find("..") != std::string::npos ||
        key.find('\\') != std::string::npos) {
      return std::nullopt;
    }

    base::AutoLock auto_lock(lock_);
    EnsureInitializedLocked();

    auto it = cache_.find(key);
    if (it != cache_.end()) {
      return it->second;
    }

    // Try on-demand extraction from mdr_assets.zip (if large asset wasn't
    // preloaded or bundle was updated).
    if (!zip_path_.empty() && base::PathExists(zip_path_)) {
      zip::ZipReader reader;
      if (reader.Open(zip_path_)) {
        while (const zip::ZipReader::Entry* entry = reader.Next()) {
          if (entry->is_directory || entry->is_unsafe) {
            continue;
          }
          std::string entry_key = entry->path_in_original_encoding;
          base::ReplaceChars(entry_key, "\\", "/", &entry_key);
          while (!entry_key.empty() && entry_key.front() == '/') {
            entry_key.erase(entry_key.begin());
          }
          if (entry_key == key) {
            std::string content;
            if (reader.ExtractCurrentEntryToString(kMaxAssetBytes, &content)) {
              cache_.emplace(key, content);
              return content;
            }
            break;
          }
        }
      }
    }

    // Dev fallback: read directly from mdr-ui/dist on disk.
    if (!dev_dist_dir_.empty()) {
      base::FilePath disk_path =
          dev_dist_dir_.Append(base::FilePath::FromUTF8Unsafe(key))
              .NormalizePathSeparators();
      if (dev_dist_dir_.IsParent(disk_path) && base::PathExists(disk_path)) {
        std::string content;
        if (base::ReadFileToStringWithMaxSize(disk_path, &content,
                                              kMaxAssetBytes)) {
          return content;
        }
      }
    }

    return std::nullopt;
  }

 private:
  friend class base::NoDestructor<MdrAssetBundleCache>;

  MdrAssetBundleCache() = default;

  void EnsureInitializedLocked() EXCLUSIVE_LOCKS_REQUIRED(lock_) {
    if (initialized_) {
      return;
    }
    initialized_ = true;

    // 1. Installed layout: chrome.dll lives in Application/<Version>/, so
    //    base::DIR_MODULE resolves directly to %(VersionDir)s\.
    base::FilePath module_dir;
    if (base::PathService::Get(base::DIR_MODULE, &module_dir)) {
      base::FilePath candidate_zip =
          module_dir.Append(FILE_PATH_LITERAL("mdr_assets.zip"));
      if (base::PathExists(candidate_zip)) {
        zip_path_ = candidate_zip;
      }
    }

    // 2. Flat build fallback: out/Release/chrome.exe + mdr_assets.zip.
    base::FilePath exe_dir;
    const bool has_exe_dir = base::PathService::Get(base::DIR_EXE, &exe_dir);
    if (zip_path_.empty() && has_exe_dir) {
      base::FilePath candidate_zip =
          exe_dir.Append(FILE_PATH_LITERAL("mdr_assets.zip"));
      if (base::PathExists(candidate_zip)) {
        zip_path_ = candidate_zip;
      }
    }

    // 3. Last-resort dev dist/ fallback ONLY when no packaged mdr_assets.zip
    //    was found, so an installed browser on a dev machine never mixes dev
    //    dist/ files with its packaged bundle.
    if (zip_path_.empty()) {
      if (has_exe_dir) {
        // Repo-relative dev fallback: out/Release -> ../../../.. -> mdr-ui/dist
        base::FilePath rel_dist = exe_dir.DirName()
                                      .DirName()
                                      .DirName()
                                      .DirName()
                                      .Append(FILE_PATH_LITERAL("mdr-ui"))
                                      .Append(FILE_PATH_LITERAL("dist"));
        if (base::DirectoryExists(rel_dist)) {
          dev_dist_dir_ = rel_dist;
        }
      }

      if (dev_dist_dir_.empty()) {
        base::FilePath default_dev(
            FILE_PATH_LITERAL("d:\\Projects\\mdr-browser\\mdr-ui\\dist"));
        if (base::DirectoryExists(default_dev)) {
          dev_dist_dir_ = default_dev;
        }
      }
    }

    // Preload small HTML/JS/CSS/JSON entries (<512 KB) from mdr_assets.zip into
    // memory for sub-millisecond WebUI page loads; defer multi-MB font/WASM
    // files until first request.
    if (!zip_path_.empty()) {
      zip::ZipReader reader;
      if (reader.Open(zip_path_)) {
        while (const zip::ZipReader::Entry* entry = reader.Next()) {
          if (entry->is_directory || entry->is_unsafe) {
            continue;
          }
          if (entry->original_size >= 0 && entry->original_size <= 512 * 1024) {
            std::string entry_key = entry->path_in_original_encoding;
            base::ReplaceChars(entry_key, "\\", "/", &entry_key);
            while (!entry_key.empty() && entry_key.front() == '/') {
              entry_key.erase(entry_key.begin());
            }
            std::string data;
            if (reader.ExtractCurrentEntryToString(512 * 1024, &data)) {
              cache_.emplace(std::move(entry_key), std::move(data));
            }
          }
        }
      } else {
        LOG(WARNING) << "[MDR] Failed to open mdr_assets.zip at " << zip_path_;
      }
    }
  }

  base::Lock lock_;
  bool initialized_ GUARDED_BY(lock_) = false;
  base::FilePath zip_path_ GUARDED_BY(lock_);
  base::FilePath dev_dist_dir_ GUARDED_BY(lock_);
  base::flat_map<std::string, std::string> cache_ GUARDED_BY(lock_);
};

scoped_refptr<base::RefCountedMemory> LoadAssetAsRefCounted(
    const std::string& asset_path) {
  auto bytes = MdrAssetsDataSource::LoadAssetBlocking(asset_path);
  if (!bytes.has_value()) {
    // Graceful fallback to home.html for unknown routes when requesting HTML.
    if (asset_path.ends_with(".html") && asset_path != "home.html" &&
        asset_path != "matrix.html") {
      bytes = MdrAssetsDataSource::LoadAssetBlocking("home.html");
    }
  }
  if (!bytes.has_value()) {
    return nullptr;
  }
  return base::MakeRefCounted<base::RefCountedString>(std::move(*bytes));
}

}  // namespace

MdrAssetsDataSource::MdrAssetsDataSource(std::string scheme)
    : scheme_(std::move(scheme)) {}

MdrAssetsDataSource::~MdrAssetsDataSource() = default;

// static
std::optional<std::string> MdrAssetsDataSource::LoadAssetBlocking(
    std::string_view asset_path) {
  return MdrAssetBundleCache::GetInstance()->ReadAsset(asset_path);
}

std::string MdrAssetsDataSource::GetSource() {
  return scheme_ + "://";
}

void MdrAssetsDataSource::StartDataRequest(
    const GURL& url,
    const content::WebContents::Getter& /*wc_getter*/,
    content::URLDataSource::GotDataCallback callback) {
  const std::string asset_path = ResolveMdrAssetPath(url);
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE,
      {base::MayBlock(), base::TaskPriority::USER_BLOCKING,
       base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
      base::BindOnce(&LoadAssetAsRefCounted, asset_path), std::move(callback));
}

std::string MdrAssetsDataSource::GetMimeType(const GURL& url) {
  const std::string asset_path = ResolveMdrAssetPath(url);
  const std::string ext = ExtractNormalizedExtensionFromPath(asset_path);
  std::string_view mime = GetMimeTypeForExtension(ext);
  // Blink requires a bare MIME type without "; charset=..." parameters on
  // URLResponseHead::mime_type.
  if (const size_t semi = mime.find(';'); semi != std::string_view::npos) {
    mime = mime.substr(0, semi);
  }
  return std::string(base::TrimWhitespaceASCII(mime, base::TRIM_ALL));
}

bool MdrAssetsDataSource::ShouldReplaceExistingSource() {
  return false;
}

bool MdrAssetsDataSource::AllowCaching() {
  return true;
}

bool MdrAssetsDataSource::ShouldAddContentSecurityPolicy() {
  return true;
}

std::string MdrAssetsDataSource::GetContentSecurityPolicy(
    network::mojom::CSPDirectiveName directive) {
  using network::mojom::CSPDirectiveName;
  switch (directive) {
    case CSPDirectiveName::ScriptSrc:
      return "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob: "
             "mdr: lab: chrome://resources;";
    case CSPDirectiveName::StyleSrc:
      return "style-src 'self' 'unsafe-inline' blob: mdr: lab: "
             "chrome://theme chrome://resources;";
    case CSPDirectiveName::ImgSrc:
      return "img-src 'self' data: blob: mdr: lab: chrome://theme "
             "chrome://favicon2 chrome://resources https: http:;";
    case CSPDirectiveName::FontSrc:
      return "font-src 'self' data: blob: mdr: lab:;";
    case CSPDirectiveName::MediaSrc:
      return "media-src 'self' data: blob: mdr: lab:;";
    case CSPDirectiveName::ConnectSrc:
      return "connect-src 'self' data: blob: mdr: lab: "
             "http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* "
             "ws://localhost:* https: http:;";
    case CSPDirectiveName::WorkerSrc:
      return "worker-src 'self' blob: mdr: lab:;";
    case CSPDirectiveName::ChildSrc:
      return "child-src 'self' blob: data: mdr: lab:;";
    case CSPDirectiveName::FrameSrc:
      return "frame-src 'self' blob: data: mdr: lab: https: http:;";
    case CSPDirectiveName::FrameAncestors:
      return "frame-ancestors 'self' mdr: lab: chrome:;";
    case CSPDirectiveName::ObjectSrc:
      return "object-src 'none';";
    case CSPDirectiveName::RequireTrustedTypesFor:
    case CSPDirectiveName::TrustedTypes:
      return std::string();
    default:
      return content::URLDataSource::GetContentSecurityPolicy(directive);
  }
}

bool MdrAssetsDataSource::ShouldDenyXFrameOptions() {
  return false;
}

bool MdrAssetsDataSource::ShouldServiceRequest(
    const GURL& url,
    content::BrowserContext* /*browser_context*/,
    int /*render_process_id*/) {
  return url.SchemeIs(scheme_);
}

bool MdrAssetsDataSource::ShouldServeMimeTypeAsContentTypeHeader() {
  return true;
}

std::string MdrAssetsDataSource::GetAccessControlAllowOriginForOrigin(
    const std::string& origin) {
  GURL origin_url(origin);
  if (origin_url.is_valid() && IsMdrUrl(origin_url)) {
    return origin;
  }
  return std::string();
}

void EnsureMdrDataSourcesRegistered(content::BrowserContext* browser_context) {
  if (!browser_context ||
      browser_context->GetUserData(kMdrDataSourcesRegisteredKey)) {
    return;
  }
  browser_context->SetUserData(
      kMdrDataSourcesRegisteredKey,
      std::make_unique<MdrDataSourcesRegisteredMarker>());
  content::URLDataSource::Add(
      browser_context, std::make_unique<MdrAssetsDataSource>(kMdrScheme));
  content::URLDataSource::Add(
      browser_context, std::make_unique<MdrAssetsDataSource>(kLabScheme));
}

}  // namespace mdr
