// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/webui/mdr_file_registry.h"

#include <algorithm>

#include "base/strings/escape.h"
#include "base/strings/string_util.h"
#include "base/unguessable_token.h"
#include "chrome/common/mdr/mdr_url_constants.h"

namespace mdr {

namespace {

constexpr size_t kMaxRecentFiles = 64;

bool ContainsUnsafePathComponent(std::string_view rel_utf8) {
  if (rel_utf8.find('\0') != std::string_view::npos ||
      rel_utf8.find(':') != std::string_view::npos ||
      rel_utf8.find('\\') != std::string_view::npos) {
    return true;
  }
  size_t pos = 0;
  while (pos <= rel_utf8.size()) {
    size_t slash = rel_utf8.find('/', pos);
    std::string_view part = slash == std::string_view::npos
                                ? rel_utf8.substr(pos)
                                : rel_utf8.substr(pos, slash - pos);
    if (part == ".." || part == ".") {
      return true;
    }
    if (slash == std::string_view::npos) {
      break;
    }
    pos = slash + 1;
  }
  return false;
}

}  // namespace

MdrFileRegistry::MdrFileRegistry() = default;
MdrFileRegistry::~MdrFileRegistry() = default;

std::string MdrFileRegistry::RegisterFile(const base::FilePath& file_path) {
  if (file_path.empty() || !file_path.IsAbsolute() ||
      file_path.ReferencesParent()) {
    return {};
  }

  base::FilePath normalized = file_path.NormalizePathSeparators();
  base::AutoLock auto_lock(lock_);

  // Update recent list (move to front).
  std::erase(recent_files_, normalized);
  recent_files_.push_front(normalized);
  if (recent_files_.size() > kMaxRecentFiles) {
    recent_files_.pop_back();
  }

  auto existing = path_to_token_.find(normalized);
  if (existing != path_to_token_.end()) {
    return existing->second;
  }

  std::string token = base::ToLowerASCII(base::UnguessableToken::Create().ToString());
  Entry entry;
  entry.file_path = normalized;
  entry.parent_dir = normalized.DirName();
  token_to_entry_.emplace(token, std::move(entry));
  path_to_token_.emplace(normalized, token);
  return token;
}

std::string MdrFileRegistry::RegisterFileAndGetUrl(
    const base::FilePath& file_path) {
  const std::string token = RegisterFile(file_path);
  if (token.empty()) {
    return {};
  }
  const std::string basename =
      base::EscapePath(file_path.BaseName().AsUTF8Unsafe());
  return std::string(kMdrFileUrlPrefix) + token + "/" + basename;
}

std::optional<base::FilePath> MdrFileRegistry::ResolveRequestPath(
    std::string_view url_path) const {
  while (!url_path.empty() && url_path.front() == '/') {
    url_path.remove_prefix(1);
  }
  if (url_path.empty()) {
    return std::nullopt;
  }

  const size_t slash = url_path.find('/');
  const std::string token(
      slash == std::string_view::npos ? url_path : url_path.substr(0, slash));
  std::string_view remainder =
      slash == std::string_view::npos ? std::string_view() : url_path.substr(slash + 1);

  base::AutoLock auto_lock(lock_);
  auto it = token_to_entry_.find(token);
  if (it == token_to_entry_.end()) {
    return std::nullopt;
  }

  const Entry& entry = it->second;
  if (remainder.empty()) {
    return entry.file_path;
  }

  const std::string unescaped = base::UnescapeBinaryURLComponent(remainder);
  if (unescaped.empty() || ContainsUnsafePathComponent(unescaped)) {
    return std::nullopt;
  }

  // Exact basename matches the registered file directly.
  if (unescaped == entry.file_path.BaseName().AsUTF8Unsafe()) {
    return entry.file_path;
  }

  // Otherwise resolve strictly within the registered file's parent directory
  // (e.g. sibling images referenced by local Markdown / LaTeX / EPUB).
  base::FilePath candidate =
      entry.parent_dir.Append(base::FilePath::FromUTF8Unsafe(unescaped))
          .NormalizePathSeparators();
  if (candidate.ReferencesParent()) {
    return std::nullopt;
  }
  if (candidate != entry.parent_dir && !entry.parent_dir.IsParent(candidate)) {
    return std::nullopt;
  }
  return candidate;
}

std::vector<base::FilePath> MdrFileRegistry::GetRecentFiles(
    size_t limit) const {
  base::AutoLock auto_lock(lock_);
  const size_t count = std::min(limit, recent_files_.size());
  return std::vector<base::FilePath>(recent_files_.begin(),
                                     recent_files_.begin() + count);
}

}  // namespace mdr
