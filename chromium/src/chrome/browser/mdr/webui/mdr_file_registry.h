// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_WEBUI_MDR_FILE_REGISTRY_H_
#define CHROME_BROWSER_MDR_WEBUI_MDR_FILE_REGISTRY_H_

#include <deque>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "base/containers/flat_map.h"
#include "base/files/file_path.h"
#include "base/synchronization/lock.h"
#include "base/thread_annotations.h"

namespace mdr {

// Thread-safe capability token registry mapping random 128-bit tokens to
// explicit local files and their immediate parent directories so mdr://reader
// can stream huge local files via mdr://file/<token>/<filename> with HTTP 206
// byte ranges while strictly blocking path traversal.
class MdrFileRegistry {
 public:
  MdrFileRegistry();
  MdrFileRegistry(const MdrFileRegistry&) = delete;
  MdrFileRegistry& operator=(const MdrFileRegistry&) = delete;
  ~MdrFileRegistry();

  // Registers |file_path| (must be absolute) and returns a capability token.
  // Reuses an existing token for the same normalized path.
  std::string RegisterFile(const base::FilePath& file_path);

  // Registers |file_path| and returns the full "mdr://file/<token>/<name>" URL.
  std::string RegisterFileAndGetUrl(const base::FilePath& file_path);

  // Resolves the URL path component of an "mdr://file/..." URL
  // (e.g. "/<token>" or "/<token>/<filename>" or "/<token>/sibling/sub.png").
  // Rejects path traversal (".."), drive/UNC prefixes, and escapes outside the
  // registered file's directory.
  std::optional<base::FilePath> ResolveRequestPath(
      std::string_view url_path) const;

  // Returns up to |limit| most recently registered local files (newest first).
  std::vector<base::FilePath> GetRecentFiles(size_t limit) const;

 private:
  struct Entry {
    base::FilePath file_path;
    base::FilePath parent_dir;
  };

  mutable base::Lock lock_;
  base::flat_map<std::string, Entry> token_to_entry_ GUARDED_BY(lock_);
  base::flat_map<base::FilePath, std::string> path_to_token_ GUARDED_BY(lock_);
  std::deque<base::FilePath> recent_files_ GUARDED_BY(lock_);
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_WEBUI_MDR_FILE_REGISTRY_H_
