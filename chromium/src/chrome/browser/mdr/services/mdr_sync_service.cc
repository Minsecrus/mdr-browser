// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/services/mdr_sync_service.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <cstring>
#include <map>
#include <set>
#include <string_view>
#include <utility>

#include "base/barrier_closure.h"
#include "base/base64.h"
#include "base/containers/flat_map.h"
#include "base/containers/flat_set.h"
#include "base/containers/span.h"
#include "base/files/file_enumerator.h"
#include "base/files/file_util.h"
#include "base/files/important_file_writer.h"
#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/location.h"
#include "base/logging.h"
#include "base/strings/escape.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_split.h"
#include "base/strings/string_util.h"
#include "base/strings/stringprintf.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/thread_pool.h"
#include "base/uuid.h"
#include "chrome/browser/bookmarks/bookmark_model_factory.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_prefs.h"
#include "chrome/browser/mdr/storage/mdr_database.h"
#include "chrome/browser/mdr/storage/mdr_secret_store.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/browser_window/public/profile_browser_collection.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "components/bookmarks/browser/bookmark_model.h"
#include "components/bookmarks/browser/bookmark_node.h"
#include "components/bookmarks/common/bookmark_metrics.h"
#include "components/prefs/pref_service.h"
#include "content/public/browser/browser_thread.h"
#include "content/public/browser/storage_partition.h"
#include "content/public/browser/web_contents.h"
#include "net/base/ip_address.h"
#include "net/base/ip_endpoint.h"
#include "net/base/net_errors.h"
#include "net/base/network_interfaces.h"
#include "net/http/http_response_headers.h"
#include "net/http/http_status_code.h"
#include "net/log/net_log_source.h"
#include "net/server/http_server.h"
#include "net/server/http_server_request_info.h"
#include "net/server/http_server_response_info.h"
#include "net/socket/tcp_server_socket.h"
#include "net/traffic_annotation/network_traffic_annotation.h"
#include "services/network/public/cpp/resource_request.h"
#include "services/network/public/cpp/shared_url_loader_factory.h"
#include "services/network/public/cpp/simple_url_loader.h"
#include "services/network/public/mojom/url_response_head.mojom.h"
#include "third_party/boringssl/src/include/openssl/aead.h"
#include "third_party/boringssl/src/include/openssl/digest.h"
#include "third_party/boringssl/src/include/openssl/evp.h"
#include "third_party/boringssl/src/include/openssl/hmac.h"
#include "third_party/boringssl/src/include/openssl/mem.h"
#include "third_party/boringssl/src/include/openssl/rand.h"
#include "third_party/boringssl/src/include/openssl/sha2.h"
#include "url/gurl.h"

namespace mdr {

namespace {

constexpr char kPrefSyncConfig[] = "sync.config.v1";
constexpr char kPrefSyncSecrets[] = "sync.secrets.v1";
constexpr char kPrefSyncMetadata[] = "sync.metadata.v1";
constexpr char kPrefSyncHistory[] = "sync.history.v1";

constexpr char kEnvelopeFormat[] = "mdr-byos-e2ee";
constexpr char kPayloadFormat[] = "mdr-sync-payload";
constexpr int kEnvelopeVersion = 1;
constexpr int kPayloadVersion = 1;
constexpr uint32_t kMaxPbkdf2Iterations = 2000000;
constexpr size_t kMaxVaultBytes = 16 * 1024 * 1024;
constexpr size_t kMaxHistoryEntries = 40;
constexpr int kDefaultHandoffTtlSeconds = 300;
constexpr int kMinHandoffTtlSeconds = 30;
constexpr int kMaxHandoffTtlSeconds = 1800;
constexpr size_t kMaxClippingScreenshotBytes = 256 * 1024;
constexpr size_t kMaxBookCoverBytes = 64 * 1024;
constexpr char kBookmarkMetaUpdatedAt[] = "mdr_sync_updated_at";

constexpr net::NetworkTrafficAnnotationTag kMdrSyncTrafficAnnotation =
    net::DefineNetworkTrafficAnnotation("mdr_byos_sync", R"(
        semantics {
          sender: "MDR Browser BYOS E2EE Sync"
          description:
            "Synchronizes end-to-end encrypted MDR Browser user data "
            "(bookmarks, settings, workspaces, userscripts, reading progress, "
            "annotations, clippings) with a user-configured WebDAV, private "
            "GitHub repository, or S3/Cloudflare R2 storage endpoint."
          trigger:
            "User-initiated sync, connection test, or user-enabled auto-sync "
            "schedule configured in mdr://sync."
          data:
            "AES-256-GCM encrypted vault payload derived from user passphrase "
            "and provider authentication headers."
          destination: OTHER
          destination_other: "User-configured BYOS storage server."
          internal {
            contacts {
              owners: "//chrome/browser/mdr/OWNERS"
            }
          }
          user_data {
            type: USER_CONTENT
          }
          last_reviewed: "2026-12-16"
        }
        policy {
          cookies_allowed: NO
          setting: "Controlled by user configuration in mdr://sync."
          policy_exception_justification:
            "Opt-in zero-server BYOS sync controlled strictly by user."
        })");

constexpr net::NetworkTrafficAnnotationTag kMdrLanHandoffTrafficAnnotation =
    net::DefineNetworkTrafficAnnotation("mdr_lan_qr_handoff", R"(
        semantics {
          sender: "MDR Browser LAN QR Handoff"
          description:
            "Serves a temporary, token-authenticated mobile handoff HTML page "
            "over the local network so the user's phone can open the active "
            "link or reader excerpt after scanning a local QR code."
          trigger:
            "Explicit user click on Start LAN QR Handoff in mdr://sync."
          data:
            "Selected URL, title, and optional reader excerpt."
          destination: LOCAL
          internal {
            contacts {
              owners: "//chrome/browser/mdr/OWNERS"
            }
          }
          user_data {
            type: USER_CONTENT
          }
          last_reviewed: "2026-12-16"
        }
        policy {
          cookies_allowed: NO
          setting: "Ephemeral on-demand server in mdr://sync, auto-expiring."
          policy_exception_justification:
            "Explicitly started by user with random token and auto-shutdown."
        })");

int64_t NowMs() {
  return base::Time::Now().InMillisecondsSinceUnixEpoch();
}

std::string FindStr(const base::DictValue& d,
                    std::string_view key,
                    std::string_view fallback = "") {
  if (const std::string* s = d.FindString(key)) {
    return *s;
  }
  return std::string(fallback);
}

int64_t FindInt64(const base::DictValue& d,
                  std::string_view key,
                  int64_t fallback = 0) {
  if (auto v = d.FindDouble(key)) {
    return static_cast<int64_t>(*v);
  }
  if (auto v = d.FindInt(key)) {
    return static_cast<int64_t>(*v);
  }
  return fallback;
}

bool FindBool(const base::DictValue& d,
              std::string_view key,
              bool fallback = false) {
  return d.FindBool(key).value_or(fallback);
}

std::string TrimSlashes(std::string_view s) {
  while (!s.empty() && (s.front() == '/' || s.front() == '\\')) {
    s.remove_prefix(1);
  }
  while (!s.empty() && (s.back() == '/' || s.back() == '\\')) {
    s.remove_suffix(1);
  }
  return std::string(s);
}

std::string TrimTrailingSlash(std::string_view s) {
  while (!s.empty() && s.back() == '/') {
    s.remove_suffix(1);
  }
  return std::string(s);
}

void WipeString(std::string& s) {
  if (!s.empty()) {
    OPENSSL_cleanse(s.data(), s.size());
    s.clear();
  }
}

std::string Sha256HexLower(std::string_view data) {
  std::array<uint8_t, SHA256_DIGEST_LENGTH> digest{};
  SHA256(reinterpret_cast<const uint8_t*>(data.data()), data.size(),
         digest.data());
  return base::HexEncodeLower(digest);
}

std::array<uint8_t, SHA256_DIGEST_LENGTH> HmacSha256Raw(
    base::span<const uint8_t> key,
    std::string_view msg) {
  std::array<uint8_t, SHA256_DIGEST_LENGTH> out{};
  unsigned int out_len = 0;
  HMAC(EVP_sha256(), key.data(), key.size(),
       reinterpret_cast<const uint8_t*>(msg.data()), msg.size(), out.data(),
       &out_len);
  return out;
}

std::string BuildEnvelopeAad(std::string_view salt_b64,
                             uint32_t iterations,
                             std::string_view vault_id) {
  return std::string(kEnvelopeFormat) + ":v" +
         base::NumberToString(kEnvelopeVersion) + ":" + std::string(salt_b64) +
         ":" + base::NumberToString(iterations) + ":" + std::string(vault_id);
}

std::string EncodePathSegments(std::string_view path) {
  if (path.empty()) {
    return "/";
  }
  std::vector<std::string_view> parts = base::SplitStringPiece(
      path, "/", base::KEEP_WHITESPACE, base::SPLIT_WANT_ALL);
  std::string out;
  for (size_t i = 0; i < parts.size(); ++i) {
    if (i > 0) {
      out.push_back('/');
    }
    out.append(base::EscapeAllExceptUnreserved(parts[i]));
  }
  if (out.empty() || out.front() != '/') {
    out.insert(out.begin(), '/');
  }
  return out;
}

std::string CanonicalizeQueryString(std::string_view query) {
  if (query.empty()) {
    return {};
  }
  std::vector<std::pair<std::string, std::string>> pairs;
  for (std::string_view part : base::SplitStringPiece(
           query, "&", base::TRIM_WHITESPACE, base::SPLIT_WANT_NONEMPTY)) {
    size_t eq = part.find('=');
    std::string k = base::EscapeAllExceptUnreserved(
        eq == std::string_view::npos ? part : part.substr(0, eq));
    std::string v = eq == std::string_view::npos
                        ? std::string()
                        : base::EscapeAllExceptUnreserved(part.substr(eq + 1));
    pairs.emplace_back(std::move(k), std::move(v));
  }
  std::sort(pairs.begin(), pairs.end());
  std::string out;
  for (size_t i = 0; i < pairs.size(); ++i) {
    if (i > 0) {
      out.push_back('&');
    }
    out.append(pairs[i].first);
    out.push_back('=');
    out.append(pairs[i].second);
  }
  return out;
}

std::string BuildWebDavTargetUrl(const std::string& base_url,
                                 const std::string& remote_path) {
  std::string root = TrimTrailingSlash(base_url);
  std::string rel = TrimSlashes(remote_path);
  if (rel.empty()) {
    rel = "mdr-sync-v1.enc.json";
  }
  std::vector<std::string_view> segs = base::SplitStringPiece(
      rel, "/", base::TRIM_WHITESPACE, base::SPLIT_WANT_NONEMPTY);
  std::string out = root;
  for (std::string_view seg : segs) {
    out.push_back('/');
    out.append(base::EscapeAllExceptUnreserved(seg));
  }
  return out;
}

std::vector<std::string> BuildWebDavParentCollections(
    const std::string& base_url,
    const std::string& remote_path) {
  std::vector<std::string> dirs;
  GURL base_gurl(TrimTrailingSlash(base_url));
  if (!base_gurl.is_valid()) {
    return dirs;
  }
  // Collect parent directories inside base_url path (if any) + subdirectories
  // inside remote_path (excluding the filename itself).
  std::string origin = base_gurl.GetWithEmptyPath().spec();
  origin = TrimTrailingSlash(origin);

  std::string base_path = TrimSlashes(base_gurl.path());
  std::string rel = TrimSlashes(remote_path);
  std::vector<std::string_view> base_segs = base::SplitStringPiece(
      base_path, "/", base::TRIM_WHITESPACE, base::SPLIT_WANT_NONEMPTY);
  std::vector<std::string_view> rel_segs = base::SplitStringPiece(
      rel, "/", base::TRIM_WHITESPACE, base::SPLIT_WANT_NONEMPTY);

  std::string running = origin;
  for (size_t i = 0; i < base_segs.size(); ++i) {
    running.push_back('/');
    running.append(base_segs[i]);
    // Only MKCOL the leaf folder of base_url (e.g. /dav/mdr-browser/), never
    // root WebDAV mountpoints like /dav.
    if (i + 1 == base_segs.size() && base_segs.size() >= 2) {
      dirs.push_back(running + "/");
    }
  }
  if (rel_segs.size() > 1) {
    for (size_t i = 0; i + 1 < rel_segs.size(); ++i) {
      running.push_back('/');
      running.append(base::EscapeAllExceptUnreserved(rel_segs[i]));
      dirs.push_back(running + "/");
    }
  }
  return dirs;
}

bool ValidateLocalDirectoryPath(const base::FilePath& dir) {
  return !dir.empty() && dir.IsAbsolute() && !dir.ReferencesParent();
}

std::string SanitizeSafeFileName(std::string_view name,
                                 std::string_view fallback) {
  std::string clean;
  for (char c : name) {
    if (c == '/' || c == '\\' || c == ':' || c == '*' || c == '?' ||
        c == '"' || c == '<' || c == '>' || c == '|' ||
        static_cast<unsigned char>(c) < 0x20) {
      continue;
    }
    clean.push_back(c);
  }
  clean = std::string(base::TrimWhitespaceASCII(clean, base::TRIM_ALL));
  if (clean.empty() || clean == "." || clean == "..") {
    return std::string(fallback);
  }
  return clean;
}

std::string SanitizeSlug(std::string_view input, size_t max_len = 42) {
  std::string out;
  bool last_dash = false;
  for (unsigned char ch : input) {
    if (ch < 0x20 || ch == '<' || ch == '>' || ch == ':' || ch == '"' ||
        ch == '/' || ch == '\\' || ch == '|' || ch == '?' || ch == '*') {
      if (!last_dash && !out.empty()) {
        out.push_back('-');
        last_dash = true;
      }
      continue;
    }
    if (std::isspace(ch)) {
      if (!last_dash && !out.empty()) {
        out.push_back('-');
        last_dash = true;
      }
      continue;
    }
    out.push_back(static_cast<char>(ch));
    last_dash = false;
    if (out.size() >= max_len) {
      break;
    }
  }
  while (!out.empty() && (out.back() == '-' || out.back() == '.' ||
                          out.back() == ' ')) {
    out.pop_back();
  }
  // Ensure we didn't slice in the middle of a multi-byte UTF-8 sequence.
  while (!out.empty() && !base::IsStringUTF8(out)) {
    out.pop_back();
  }
  return out.empty() ? "note" : out;
}

std::string EscapeYamlDoubleQuoted(std::string_view s) {
  std::string out;
  out.reserve(s.size() + 4);
  out.push_back('"');
  for (char c : s) {
    switch (c) {
      case '\\':
        out.append("\\\\");
        break;
      case '"':
        out.append("\\\"");
        break;
      case '\n':
        out.append("\\n");
        break;
      case '\r':
        break;
      case '\t':
        out.append("\\t");
        break;
      default:
        out.push_back(c);
        break;
    }
  }
  out.push_back('"');
  return out;
}

std::string UnescapeYamlScalar(std::string_view raw) {
  raw = base::TrimWhitespaceASCII(raw, base::TRIM_ALL);
  if (raw.size() >= 2 && raw.front() == '"' && raw.back() == '"') {
    std::string_view inner = raw.substr(1, raw.size() - 2);
    std::string out;
    out.reserve(inner.size());
    for (size_t i = 0; i < inner.size(); ++i) {
      if (inner[i] == '\\' && i + 1 < inner.size()) {
        ++i;
        switch (inner[i]) {
          case 'n':
            out.push_back('\n');
            break;
          case 't':
            out.push_back('\t');
            break;
          case '"':
            out.push_back('"');
            break;
          case '\\':
            out.push_back('\\');
            break;
          default:
            out.push_back(inner[i]);
            break;
        }
      } else {
        out.push_back(inner[i]);
      }
    }
    return out;
  }
  if (raw.size() >= 2 && raw.front() == '\'' && raw.back() == '\'') {
    std::string out(raw.substr(1, raw.size() - 2));
    base::ReplaceSubstringsAfterOffset(&out, 0, "''", "'");
    return out;
  }
  return std::string(raw);
}

// Formats a single AnnotationRecord into clean Markdown with YAML frontmatter.
std::string FormatAnnotationMarkdown(const base::DictValue& item) {
  const std::string id = FindStr(item, "id");
  const std::string doc_hash = FindStr(item, "docHash");
  const std::string doc_url = FindStr(item, "docUrl");
  const std::string doc_title = FindStr(item, "docTitle", "Untitled");
  const std::string format = FindStr(item, "format", "web");
  const std::string anchor = FindStr(item, "anchor");
  const std::string quote = FindStr(item, "quote");
  const std::string note = FindStr(item, "note");
  const std::string color = FindStr(item, "color", "yellow");
  const int64_t created_at = FindInt64(item, "createdAt", NowMs());
  const int64_t updated_at = FindInt64(item, "updatedAt", created_at);

  std::string md;
  md.append("---\n");
  md.append("mdr_type: annotation\n");
  md.append("id: ").append(EscapeYamlDoubleQuoted(id)).append("\n");
  md.append("doc_hash: ").append(EscapeYamlDoubleQuoted(doc_hash)).append("\n");
  md.append("doc_url: ").append(EscapeYamlDoubleQuoted(doc_url)).append("\n");
  md.append("doc_title: ").append(EscapeYamlDoubleQuoted(doc_title)).append("\n");
  md.append("format: ").append(EscapeYamlDoubleQuoted(format)).append("\n");
  md.append("anchor: ").append(EscapeYamlDoubleQuoted(anchor)).append("\n");
  md.append("color: ").append(EscapeYamlDoubleQuoted(color)).append("\n");
  md.append("created_at: ").append(base::NumberToString(created_at)).append("\n");
  md.append("updated_at: ").append(base::NumberToString(updated_at)).append("\n");
  md.append("---\n\n");
  md.append("# ").append(doc_title).append("\n\n");
  if (!quote.empty()) {
    for (std::string_view line : base::SplitStringPiece(
             quote, "\n", base::KEEP_WHITESPACE, base::SPLIT_WANT_ALL)) {
      md.append("> ").append(line).append("\n");
    }
    md.append("\n");
  }
  if (!note.empty()) {
    md.append(note).append("\n");
  }
  return md;
}

// Formats a single ClippingRecord into clean Markdown with YAML frontmatter.
std::string FormatClippingMarkdown(const base::DictValue& clip) {
  const std::string id = FindStr(clip, "id");
  const std::string url = FindStr(clip, "url");
  const std::string frag_url = FindStr(clip, "textFragmentUrl", url);
  const std::string title = FindStr(clip, "title", "Web Clipping");
  const std::string excerpt = FindStr(clip, "excerpt");
  const std::string note = FindStr(clip, "note");
  const int64_t created_at = FindInt64(clip, "createdAt", NowMs());
  const int64_t updated_at = FindInt64(clip, "updatedAt", created_at);

  std::string md;
  md.append("---\n");
  md.append("mdr_type: clipping\n");
  md.append("id: ").append(EscapeYamlDoubleQuoted(id)).append("\n");
  md.append("url: ").append(EscapeYamlDoubleQuoted(url)).append("\n");
  md.append("text_fragment_url: ")
      .append(EscapeYamlDoubleQuoted(frag_url))
      .append("\n");
  md.append("title: ").append(EscapeYamlDoubleQuoted(title)).append("\n");
  md.append("tags:\n");
  if (const base::ListValue* tags = clip.FindList("tags")) {
    for (const auto& t : *tags) {
      if (t.is_string() && !t.GetString().empty()) {
        md.append("  - ").append(EscapeYamlDoubleQuoted(t.GetString())).append("\n");
      }
    }
  }
  md.append("created_at: ").append(base::NumberToString(created_at)).append("\n");
  md.append("updated_at: ").append(base::NumberToString(updated_at)).append("\n");
  md.append("---\n\n");
  md.append("# ").append(title).append("\n\n");
  if (!excerpt.empty()) {
    for (std::string_view line : base::SplitStringPiece(
             excerpt, "\n", base::KEEP_WHITESPACE, base::SPLIT_WANT_ALL)) {
      md.append("> ").append(line).append("\n");
    }
    md.append("\n");
  }
  if (!note.empty()) {
    md.append(note).append("\n");
  }
  return md;
}

struct ParsedVaultFile {
  std::string type;  // "annotation" | "clipping"
  base::DictValue record;
  base::FilePath path;
  int64_t effective_updated_at = 0;
};

std::optional<ParsedVaultFile> ParseMarkdownVaultFile(
    const base::FilePath& path,
    std::string_view content,
    int64_t file_mtime_ms) {
  // Normalize CRLF -> LF for clean parsing.
  std::string text(content);
  base::ReplaceSubstringsAfterOffset(&text, 0, "\r\n", "\n");

  if (!text.starts_with("---\n")) {
    return std::nullopt;
  }
  const size_t end_fm = text.find("\n---", 4);
  if (end_fm == std::string::npos) {
    return std::nullopt;
  }
  std::string_view fm = std::string_view(text).substr(4, end_fm - 4);
  size_t body_start = end_fm + 4;
  while (body_start < text.size() &&
         (text[body_start] == '\n' || text[body_start] == '\r')) {
    ++body_start;
  }
  std::string_view body =
      body_start < text.size() ? std::string_view(text).substr(body_start)
                               : std::string_view();

  base::flat_map<std::string, std::string> meta;
  std::vector<std::string> tags;
  bool in_tags_list = false;
  for (std::string_view line : base::SplitStringPiece(
           fm, "\n", base::KEEP_WHITESPACE, base::SPLIT_WANT_ALL)) {
    std::string_view trimmed = base::TrimWhitespaceASCII(line, base::TRIM_ALL);
    if (trimmed.empty() || trimmed.starts_with('#')) {
      continue;
    }
    if (in_tags_list && trimmed.starts_with("- ")) {
      std::string tag = UnescapeYamlScalar(trimmed.substr(2));
      if (!tag.empty()) {
        tags.push_back(std::move(tag));
      }
      continue;
    }
    size_t colon = line.find(':');
    if (colon == std::string_view::npos) {
      in_tags_list = false;
      continue;
    }
    std::string key = base::ToLowerASCII(
        base::TrimWhitespaceASCII(line.substr(0, colon), base::TRIM_ALL));
    std::string_view val =
        base::TrimWhitespaceASCII(line.substr(colon + 1), base::TRIM_ALL);
    if (key == "tags") {
      in_tags_list = true;
      if (val.starts_with('[') && val.ends_with(']')) {
        in_tags_list = false;
        std::string_view inner = val.substr(1, val.size() - 2);
        for (std::string_view part : base::SplitStringPiece(
                 inner, ",", base::TRIM_WHITESPACE, base::SPLIT_WANT_NONEMPTY)) {
          std::string tag = UnescapeYamlScalar(part);
          if (!tag.empty()) {
            tags.push_back(std::move(tag));
          }
        }
      }
      continue;
    }
    in_tags_list = false;
    meta[key] = UnescapeYamlScalar(val);
  }

  std::string mdr_type = base::ToLowerASCII(meta["mdr_type"]);
  if (mdr_type != "annotation" && mdr_type != "clipping") {
    return std::nullopt;
  }

  // Extract heading, blockquote (> ...), and remaining note text from body.
  std::string heading;
  std::vector<std::string> quote_lines;
  std::vector<std::string> note_lines;
  bool seen_heading = false;
  bool in_quote = false;
  bool seen_quote = false;
  for (std::string_view line : base::SplitStringPiece(
           body, "\n", base::KEEP_WHITESPACE, base::SPLIT_WANT_ALL)) {
    if (!seen_heading && line.starts_with("# ")) {
      heading = std::string(base::TrimWhitespaceASCII(line.substr(2), base::TRIM_ALL));
      seen_heading = true;
      continue;
    }
    if (!seen_quote && line.starts_with(">")) {
      in_quote = true;
      std::string_view q = line.substr(1);
      if (q.starts_with(" ")) {
        q.remove_prefix(1);
      }
      quote_lines.emplace_back(q);
      continue;
    }
    if (in_quote && base::TrimWhitespaceASCII(line, base::TRIM_ALL).empty()) {
      in_quote = false;
      seen_quote = true;
      continue;
    }
    if (in_quote) {
      in_quote = false;
      seen_quote = true;
    }
    note_lines.emplace_back(line);
  }
  while (!note_lines.empty() &&
         base::TrimWhitespaceASCII(note_lines.front(), base::TRIM_ALL).empty()) {
    note_lines.erase(note_lines.begin());
  }
  while (!note_lines.empty() &&
         base::TrimWhitespaceASCII(note_lines.back(), base::TRIM_ALL).empty()) {
    note_lines.pop_back();
  }

  const std::string quote = base::JoinString(quote_lines, "\n");
  const std::string note = base::JoinString(note_lines, "\n");

  int64_t created_at = 0;
  int64_t updated_at = 0;
  base::StringToInt64(meta["created_at"], &created_at);
  base::StringToInt64(meta["updated_at"], &updated_at);
  if (created_at <= 0) {
    created_at = file_mtime_ms > 0 ? file_mtime_ms : NowMs();
  }
  if (updated_at <= 0) {
    updated_at = created_at;
  }
  // If user edited the .md file externally in Obsidian (mtime > frontmatter
  // updated_at + 2s grace), prefer file mtime so external edits propagate back.
  int64_t effective_updated = updated_at;
  if (file_mtime_ms > updated_at + 2000) {
    effective_updated = file_mtime_ms;
  }

  std::string id = meta["id"];
  if (id.empty()) {
    id = "md-" + Sha256HexLower(path.BaseName().AsUTF8Unsafe()).substr(0, 16);
  }

  ParsedVaultFile parsed;
  parsed.type = mdr_type;
  parsed.path = path;
  parsed.effective_updated_at = effective_updated;

  if (mdr_type == "annotation") {
    parsed.record.Set("id", id);
    parsed.record.Set("docHash", meta["doc_hash"]);
    parsed.record.Set("docUrl", meta["doc_url"]);
    parsed.record.Set(
        "docTitle",
        !meta["doc_title"].empty() ? meta["doc_title"]
                                   : (!heading.empty() ? heading : "Untitled"));
    parsed.record.Set("format",
                      meta["format"].empty() ? "markdown" : meta["format"]);
    parsed.record.Set("anchor", meta["anchor"]);
    parsed.record.Set("quote", quote);
    parsed.record.Set("note", note);
    parsed.record.Set("color",
                      meta["color"].empty() ? "yellow" : meta["color"]);
    parsed.record.Set("createdAt", static_cast<double>(created_at));
    parsed.record.Set("updatedAt", static_cast<double>(effective_updated));
  } else {
    parsed.record.Set("id", id);
    parsed.record.Set("url", meta["url"]);
    parsed.record.Set("textFragmentUrl",
                      meta["text_fragment_url"].empty()
                          ? meta["url"]
                          : meta["text_fragment_url"]);
    parsed.record.Set(
        "title",
        !meta["title"].empty() ? meta["title"]
                               : (!heading.empty() ? heading : "Web Clipping"));
    parsed.record.Set("excerpt", quote);
    if (!note.empty()) {
      parsed.record.Set("note", note);
    }
    base::ListValue tags_list;
    for (const auto& t : tags) {
      tags_list.Append(t);
    }
    parsed.record.Set("tags", std::move(tags_list));
    parsed.record.Set("createdAt", static_cast<double>(created_at));
    parsed.record.Set("updatedAt", static_cast<double>(effective_updated));
  }
  return parsed;
}

std::string NormalizeTextForCompare(std::string_view raw) {
  std::string out(raw);
  base::ReplaceSubstringsAfterOffset(&out, 0, "\r\n", "\n");
  return std::string(base::TrimWhitespaceASCII(out, base::TRIM_ALL));
}

bool AnnotationContentEquals(const base::DictValue& a,
                             const base::DictValue& b) {
  return FindStr(a, "docHash") == FindStr(b, "docHash") &&
         FindStr(a, "docUrl") == FindStr(b, "docUrl") &&
         NormalizeTextForCompare(FindStr(a, "docTitle")) ==
             NormalizeTextForCompare(FindStr(b, "docTitle")) &&
         FindStr(a, "format", "web") == FindStr(b, "format", "web") &&
         FindStr(a, "anchor") == FindStr(b, "anchor") &&
         NormalizeTextForCompare(FindStr(a, "quote")) ==
             NormalizeTextForCompare(FindStr(b, "quote")) &&
         NormalizeTextForCompare(FindStr(a, "note")) ==
             NormalizeTextForCompare(FindStr(b, "note")) &&
         FindStr(a, "color", "yellow") == FindStr(b, "color", "yellow");
}

bool ClippingContentEquals(const base::DictValue& a, const base::DictValue& b) {
  auto collect_tags = [](const base::DictValue& d) {
    std::vector<std::string> tags;
    if (const base::ListValue* list = d.FindList("tags")) {
      for (const auto& v : *list) {
        if (v.is_string() && !v.GetString().empty()) {
          tags.push_back(v.GetString());
        }
      }
    }
    std::sort(tags.begin(), tags.end());
    return tags;
  };
  return FindStr(a, "url") == FindStr(b, "url") &&
         FindStr(a, "textFragmentUrl", FindStr(a, "url")) ==
             FindStr(b, "textFragmentUrl", FindStr(b, "url")) &&
         NormalizeTextForCompare(FindStr(a, "title")) ==
             NormalizeTextForCompare(FindStr(b, "title")) &&
         NormalizeTextForCompare(FindStr(a, "excerpt")) ==
             NormalizeTextForCompare(FindStr(b, "excerpt")) &&
         NormalizeTextForCompare(FindStr(a, "note")) ==
             NormalizeTextForCompare(FindStr(b, "note")) &&
         collect_tags(a) == collect_tags(b);
}

base::DictValue RunMarkdownVaultDiskSyncBlocking(
    base::FilePath vault_dir,
    std::string direction,
    base::ListValue db_annotations,
    base::ListValue db_clippings) {
  base::DictValue out;
  if (!ValidateLocalDirectoryPath(vault_dir)) {
    out.Set("ok", false);
    out.Set("error", "Invalid Markdown vault directory path (must be absolute)");
    return out;
  }

  const base::FilePath ann_dir =
      vault_dir.Append(FILE_PATH_LITERAL("annotations"));
  const base::FilePath clip_dir =
      vault_dir.Append(FILE_PATH_LITERAL("clippings"));
  if (!base::CreateDirectory(vault_dir) || !base::CreateDirectory(ann_dir) ||
      !base::CreateDirectory(clip_dir)) {
    out.Set("ok", false);
    out.Set("error", "Failed to create Markdown vault directories");
    return out;
  }

  const bool do_import = (direction == "bidirectional" || direction == "import");
  const bool do_export = (direction == "bidirectional" || direction == "export");

  // Index existing vault markdown files.
  base::flat_map<std::string, ParsedVaultFile> disk_annotations;
  base::flat_map<std::string, ParsedVaultFile> disk_clippings;
  auto scan_dir = [&](const base::FilePath& dir) {
    base::FileEnumerator en(dir, /*recursive=*/false,
                            base::FileEnumerator::FILES,
                            FILE_PATH_LITERAL("*.md"));
    for (base::FilePath f = en.Next(); !f.empty(); f = en.Next()) {
      std::string raw;
      if (!base::ReadFileToStringWithMaxSize(f, &raw, 2 * 1024 * 1024)) {
        continue;
      }
      const int64_t mtime_ms =
          en.GetInfo().GetLastModifiedTime().InMillisecondsSinceUnixEpoch();
      auto parsed = ParseMarkdownVaultFile(f, raw, mtime_ms);
      if (!parsed.has_value()) {
        continue;
      }
      const std::string id = FindStr(parsed->record, "id");
      if (id.empty()) {
        continue;
      }
      if (parsed->type == "annotation") {
        disk_annotations.insert_or_assign(id, std::move(*parsed));
      } else if (parsed->type == "clipping") {
        disk_clippings.insert_or_assign(id, std::move(*parsed));
      }
    }
  };
  scan_dir(ann_dir);
  scan_dir(clip_dir);
  scan_dir(vault_dir);

  base::flat_map<std::string, const base::DictValue*> db_ann_map;
  for (const auto& v : db_annotations) {
    if (const base::DictValue* d = v.GetIfDict()) {
      const std::string id = FindStr(*d, "id");
      if (!id.empty()) {
        db_ann_map[id] = d;
      }
    }
  }
  base::flat_map<std::string, const base::DictValue*> db_clip_map;
  for (const auto& v : db_clippings) {
    if (const base::DictValue* d = v.GetIfDict()) {
      const std::string id = FindStr(*d, "id");
      if (!id.empty()) {
        db_clip_map[id] = d;
      }
    }
  }

  base::ListValue import_annotations;
  base::ListValue import_clippings;
  int exported_annotations = 0;
  int exported_clippings = 0;
  int newly_created_files = 0;

  // 1. Annotations bidirectional merge.
  base::flat_set<std::string> all_ann_ids;
  for (const auto& [id, _] : db_ann_map) {
    all_ann_ids.insert(id);
  }
  for (const auto& [id, _] : disk_annotations) {
    all_ann_ids.insert(id);
  }
  for (const std::string& id : all_ann_ids) {
    auto db_it = db_ann_map.find(id);
    auto dk_it = disk_annotations.find(id);
    const bool in_db = db_it != db_ann_map.end();
    const bool in_dk = dk_it != disk_annotations.end();

    if (in_db && !in_dk) {
      if (do_export) {
        const std::string slug =
            SanitizeSlug(FindStr(*db_it->second, "docTitle", "annotation"));
        const std::string short_id =
            SanitizeSafeFileName(id.substr(0, std::min<size_t>(8, id.size())),
                                 "ann");
        const base::FilePath target = ann_dir.Append(
            base::FilePath::FromUTF8Unsafe(slug + "-" + short_id + ".md"));
        if (base::ImportantFileWriter::WriteFileAtomically(
                target, FormatAnnotationMarkdown(*db_it->second))) {
          ++exported_annotations;
          ++newly_created_files;
        }
      }
    } else if (!in_db && in_dk) {
      if (do_import) {
        import_annotations.Append(dk_it->second.record.Clone());
      }
    } else if (in_db && in_dk) {
      // Idempotency guard: if semantic content matches, do not re-import or
      // rewrite even when OS file mtime differs from historical updated_at.
      if (AnnotationContentEquals(*db_it->second, dk_it->second.record)) {
        continue;
      }
      const int64_t db_ts =
          FindInt64(*db_it->second, "updatedAt",
                    FindInt64(*db_it->second, "createdAt", 0));
      const int64_t dk_ts = dk_it->second.effective_updated_at;
      if (dk_ts > db_ts + 1000 && do_import) {
        import_annotations.Append(dk_it->second.record.Clone());
      } else if (db_ts > dk_ts + 1000 && do_export) {
        if (base::ImportantFileWriter::WriteFileAtomically(
                dk_it->second.path, FormatAnnotationMarkdown(*db_it->second))) {
          ++exported_annotations;
        }
      } else if (dk_ts > db_ts && do_import) {
        import_annotations.Append(dk_it->second.record.Clone());
      } else if (do_export) {
        if (base::ImportantFileWriter::WriteFileAtomically(
                dk_it->second.path, FormatAnnotationMarkdown(*db_it->second))) {
          ++exported_annotations;
        }
      }
    }
  }

  // 2. Clippings bidirectional merge.
  base::flat_set<std::string> all_clip_ids;
  for (const auto& [id, _] : db_clip_map) {
    all_clip_ids.insert(id);
  }
  for (const auto& [id, _] : disk_clippings) {
    all_clip_ids.insert(id);
  }
  for (const std::string& id : all_clip_ids) {
    auto db_it = db_clip_map.find(id);
    auto dk_it = disk_clippings.find(id);
    const bool in_db = db_it != db_clip_map.end();
    const bool in_dk = dk_it != disk_clippings.end();

    if (in_db && !in_dk) {
      if (do_export) {
        const std::string slug =
            SanitizeSlug(FindStr(*db_it->second, "title", "clipping"));
        const std::string short_id =
            SanitizeSafeFileName(id.substr(0, std::min<size_t>(8, id.size())),
                                 "clip");
        const base::FilePath target = clip_dir.Append(
            base::FilePath::FromUTF8Unsafe(slug + "-" + short_id + ".md"));
        if (base::ImportantFileWriter::WriteFileAtomically(
                target, FormatClippingMarkdown(*db_it->second))) {
          ++exported_clippings;
          ++newly_created_files;
        }
      }
    } else if (!in_db && in_dk) {
      if (do_import) {
        import_clippings.Append(dk_it->second.record.Clone());
      }
    } else if (in_db && in_dk) {
      // Idempotency guard: clippings only store created_at in SQLite, so skip
      // unchanged items based on semantic content equality.
      if (ClippingContentEquals(*db_it->second, dk_it->second.record)) {
        continue;
      }
      const int64_t db_ts =
          FindInt64(*db_it->second, "updatedAt",
                    FindInt64(*db_it->second, "createdAt", 0));
      const int64_t dk_ts = dk_it->second.effective_updated_at;
      if (dk_ts > db_ts + 1000 && do_import) {
        import_clippings.Append(dk_it->second.record.Clone());
      } else if (db_ts > dk_ts + 1000 && do_export) {
        if (base::ImportantFileWriter::WriteFileAtomically(
                dk_it->second.path, FormatClippingMarkdown(*db_it->second))) {
          ++exported_clippings;
        }
      } else if (dk_ts > db_ts && do_import) {
        import_clippings.Append(dk_it->second.record.Clone());
      } else if (do_export) {
        if (base::ImportantFileWriter::WriteFileAtomically(
                dk_it->second.path, FormatClippingMarkdown(*db_it->second))) {
          ++exported_clippings;
        }
      }
    }
  }

  out.Set("ok", true);
  out.Set("vaultPath", vault_dir.AsUTF8Unsafe());
  out.Set("direction", direction);
  out.Set("exportedAnnotations", exported_annotations);
  out.Set("exportedClippings", exported_clippings);
  out.Set("importedAnnotations", static_cast<int>(import_annotations.size()));
  out.Set("importedClippings", static_cast<int>(import_clippings.size()));
  out.Set("totalVaultFiles",
          static_cast<int>(disk_annotations.size() + disk_clippings.size() +
                           newly_created_files));
  out.Set("_importAnnotations", std::move(import_annotations));
  out.Set("_importClippings", std::move(import_clippings));
  return out;
}

// Local sync folder probe/fetch/push blocking helpers.
base::DictValue TestLocalFolderBlocking(base::FilePath dir_path) {
  base::DictValue res;
  res.Set("provider", "local");
  if (!ValidateLocalDirectoryPath(dir_path)) {
    res.Set("ok", false);
    res.Set("message", "Local sync folder must be an absolute path without '..'");
    return res;
  }
  if (!base::CreateDirectory(dir_path)) {
    res.Set("ok", false);
    res.Set("message", "Cannot access or create local sync directory");
    return res;
  }
  const base::FilePath probe =
      dir_path.Append(FILE_PATH_LITERAL(".mdr-sync-probe.tmp"));
  if (!base::ImportantFileWriter::WriteFileAtomically(probe, "mdr-sync-ok")) {
    res.Set("ok", false);
    res.Set("message", "Directory is not writable");
    return res;
  }
  base::DeleteFile(probe);
  res.Set("ok", true);
  res.Set("message", "Local sync folder is accessible and writable");
  return res;
}

std::pair<bool, std::string> ReadFileBlocking(base::FilePath file_path,
                                              bool* not_found_out) {
  if (not_found_out) {
    *not_found_out = false;
  }
  if (!ValidateLocalDirectoryPath(file_path.DirName())) {
    return {false, "Invalid file path"};
  }
  if (!base::PathExists(file_path)) {
    if (not_found_out) {
      *not_found_out = true;
    }
    return {false, "File not found"};
  }
  std::string data;
  if (!base::ReadFileToStringWithMaxSize(file_path, &data, kMaxVaultBytes)) {
    return {false, "Failed to read file (or exceeds 16 MiB limit)"};
  }
  return {true, std::move(data)};
}

std::pair<bool, std::string> WriteFileAtomicallyBlocking(
    base::FilePath file_path,
    std::string content) {
  const base::FilePath parent = file_path.DirName();
  if (!ValidateLocalDirectoryPath(parent)) {
    return {false, "Invalid target path"};
  }
  if (!base::CreateDirectory(parent)) {
    return {false, "Failed to create target directory"};
  }
  if (!base::ImportantFileWriter::WriteFileAtomically(file_path, content)) {
    return {false, "Atomic file write failed"};
  }
  return {true, {}};
}

// Discovers LAN IPv4 addresses on a MayBlock sequence (preferring RFC1918
// physical interfaces over virtual adapters, falling back to 127.0.0.1).
std::vector<std::string> DiscoverLanIpsBlocking(bool loopback_only) {
  if (loopback_only) {
    return {"127.0.0.1"};
  }
  auto score_iface = [](const net::NetworkInterface& iface) -> int {
    const auto& bytes = iface.address.bytes();
    if (!iface.address.IsIPv4() || iface.address.IsLoopback() ||
        iface.address.IsLinkLocal() || iface.address.IsZero()) {
      return -1;
    }
    int score = 10;
    const uint8_t b0 = bytes[0];
    const uint8_t b1 = bytes[1];
    // Prefer standard home/office LAN ranges (192.168.x.x > 10.x.x.x >
    // 172.16-31.x.x).
    if (b0 == 192 && b1 == 168) {
      score += 50;
    } else if (b0 == 10) {
      score += 40;
    } else if (b0 == 172 && b1 >= 16 && b1 <= 31) {
      score += 30;
    }
    if (iface.type == net::NetworkChangeNotifier::CONNECTION_WIFI ||
        iface.type == net::NetworkChangeNotifier::CONNECTION_ETHERNET) {
      score += 20;
    }
    const std::string lower_name =
        base::ToLowerASCII(iface.friendly_name + " " + iface.name);
    if (lower_name.find("vethernet") != std::string::npos ||
        lower_name.find("wsl") != std::string::npos ||
        lower_name.find("hyper-v") != std::string::npos ||
        lower_name.find("vmware") != std::string::npos ||
        lower_name.find("virtualbox") != std::string::npos ||
        lower_name.find("docker") != std::string::npos ||
        lower_name.find("zerotier") != std::string::npos ||
        lower_name.find("mihomo") != std::string::npos ||
        lower_name.find("wintun") != std::string::npos ||
        lower_name.find("clash") != std::string::npos ||
        lower_name.find("loopback") != std::string::npos) {
      score -= 35;
    }
    return score;
  };

  net::NetworkInterfaceList list;
  net::GetNetworkList(&list, net::EXCLUDE_HOST_SCOPE_VIRTUAL_INTERFACES);
  if (list.empty()) {
    net::GetNetworkList(&list, net::INCLUDE_HOST_SCOPE_VIRTUAL_INTERFACES);
  }

  std::vector<std::pair<int, std::string>> scored;
  base::flat_set<std::string> seen;
  for (const auto& iface : list) {
    const int sc = score_iface(iface);
    if (sc < 0) {
      continue;
    }
    std::string ip = iface.address.ToString();
    if (seen.insert(ip).second) {
      scored.emplace_back(sc, std::move(ip));
    }
  }
  std::sort(scored.begin(), scored.end(),
            [](const auto& a, const auto& b) { return a.first > b.first; });

  std::vector<std::string> ips;
  for (auto& [_, ip] : scored) {
    ips.push_back(std::move(ip));
  }
  if (ips.empty()) {
    ips.push_back("127.0.0.1");
  }
  return ips;
}

// Generates a self-contained, offline mobile-responsive Material 3 HTML5 page
// for LAN QR Handoff (zero external CDN, strict HTML escaping & URL check).
std::string BuildLanHandoffHtml(const std::string& target_url,
                                const std::string& title,
                                const std::string& content,
                                int ttl_seconds) {
  GURL gurl(target_url);
  const bool safe_open_url =
      gurl.is_valid() && (gurl.SchemeIs("http") || gurl.SchemeIs("https"));
  const std::string esc_title =
      base::EscapeForHTML(title.empty() ? "MDR Browser Handoff" : title);
  const std::string esc_url = base::EscapeForHTML(target_url);
  const std::string esc_content = base::EscapeForHTML(content);

  std::string html;
  html.reserve(4096 + esc_content.size());
  html.append(R"(<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>)");
  html.append(esc_title);
  html.append(R"( · MDR Handoff</title>
<style>
:root{color-scheme:light dark;--bg:#fafbff;--surf:#f3f6fc;--card:#ffffff;--fg:#1f1f1f;--muted:#444746;--pri:#0b57d0;--onpri:#ffffff;--pri-c:#d3e3fd;--onpri-c:#041e49;--border:#dadce0}
@media(prefers-color-scheme:dark){:root{--bg:#131314;--surf:#1b1c1e;--card:#1f2023;--fg:#e3e3e3;--muted:#c4c7c5;--pri:#a8c7fa;--onpri:#062e6f;--pri-c:#0842a0;--onpri-c:#d3e3fd;--border:#3c4043}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.65 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;-webkit-font-smoothing:antialiased}
.wrap{max-width:720px;margin:0 auto;padding:20px 16px 48px}
.badge{display:inline-flex;align-items:center;gap:6px;padding:4px 12px;border-radius:999px;background:var(--pri-c);color:var(--onpri-c);font-size:12px;font-weight:600;margin-bottom:12px}
h1{margin:0 0 12px;font-size:22px;line-height:1.3;word-break:break-word}
.card{background:var(--card);border:1px solid var(--border);border-radius:18px;padding:16px;margin-bottom:16px}
.url{font-family:ui-monospace,SFMono-Regular,Consolas,monospace;font-size:13px;color:var(--muted);word-break:break-all;margin:0 0 14px}
.actions{display:flex;flex-wrap:wrap;gap:10px}
.btn{display:inline-flex;align-items:center;justify-content:center;height:42px;padding:0 18px;border-radius:999px;border:0;font-size:14px;font-weight:600;text-decoration:none;cursor:pointer}
.btn-pri{background:var(--pri);color:var(--onpri)}
.btn-tonal{background:var(--pri-c);color:var(--onpri-c)}
.reader-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px}
.reader-body{white-space:pre-wrap;word-break:break-word;font-size:var(--rsize,17px);line-height:1.8}
.foot{font-size:12px;color:var(--muted);text-align:center;margin-top:20px}
</style>
</head>
<body>
<main class="wrap">
  <div class="badge">MDR Browser · LAN Handoff</div>
  <h1>)");
  html.append(esc_title);
  html.append("</h1>\n");

  if (!target_url.empty()) {
    html.append(R"(  <section class="card">
    <p class="url" id="handoff-url">)");
    html.append(esc_url);
    html.append("</p>\n    <div class=\"actions\">\n");
    if (safe_open_url) {
      html.append(R"(      <a class="btn btn-pri" rel="noopener noreferrer" href=")");
      html.append(esc_url);
      html.append(R"(">Open Link</a>)");
      html.append("\n");
    }
    html.append(R"(      <button class="btn btn-tonal" id="copy-btn" type="button">Copy Link</button>
    </div>
  </section>
)");
  }

  if (!esc_content.empty()) {
    html.append(R"MDR_HTML(  <section class="card">
    <div class="reader-head">
      <strong>Reader Handoff</strong>
      <div class="actions">
        <button class="btn btn-tonal" style="height:32px;padding:0 12px" type="button" onclick="adj(-2)">A-</button>
        <button class="btn btn-tonal" style="height:32px;padding:0 12px" type="button" onclick="adj(2)">A+</button>
      </div>
    </div>
    <article class="reader-body" id="reader-body">)MDR_HTML");
    html.append(esc_content);
    html.append("</article>\n  </section>\n");
  }

  html.append(R"MDR_HTML(  <p class="foot">Ephemeral local-network handoff · Expires in )MDR_HTML");
  html.append(base::NumberToString(ttl_seconds));
  html.append(R"MDR_HTML(s · Zero cloud relay</p>
</main>
<script>
var rsz=17;
function adj(d){rsz=Math.max(13,Math.min(28,rsz+d));var e=document.getElementById('reader-body');if(e)e.style.setProperty('--rsize',rsz+'px');}
var cb=document.getElementById('copy-btn');
if(cb){cb.addEventListener('click',function(){var u=document.getElementById('handoff-url').textContent;if(navigator.clipboard){navigator.clipboard.writeText(u).then(function(){cb.textContent='Copied!';});}});}
</script>
</body>
</html>)MDR_HTML");
  return html;
}

// Granular entity merge helper for ID-keyed collections (workspaces,
// userscripts, readingProgress, annotations, clippings, bookmarks).
struct GranularMergeResult {
  base::ListValue merged_active;
  base::ListValue tombstones_list;  // [{id, deletedAt}]
  base::ListValue to_upsert_locally;
  base::flat_set<std::string> to_delete_locally;
  base::flat_set<std::string> next_known_ids;
  base::flat_map<std::string, int64_t> next_tombstones;
  int pulled = 0;
  int pushed = 0;
  int deleted = 0;
  int conflicts = 0;
};

int64_t ExtractEntityTimestamp(const base::DictValue& d,
                               std::string_view ts_key,
                               std::string_view fallback_ts_key = {}) {
  int64_t ts = FindInt64(d, ts_key, 0);
  if (ts <= 0 && !fallback_ts_key.empty()) {
    ts = FindInt64(d, fallback_ts_key, 0);
  }
  return ts;
}

GranularMergeResult MergeIdKeyedEntity(
    const base::ListValue& local_items,
    const base::ListValue* remote_items,
    const base::ListValue* remote_tombstones,
    const base::flat_set<std::string>& prev_known_ids,
    const base::flat_map<std::string, int64_t>& prev_local_tombstones,
    std::string_view id_key,
    std::string_view ts_key,
    std::string_view fallback_ts_key,
    int64_t last_sync_at,
    int64_t now_ms,
    bool replace_mode) {
  GranularMergeResult res;

  base::flat_map<std::string, const base::DictValue*> local_map;
  for (const auto& v : local_items) {
    if (const base::DictValue* d = v.GetIfDict()) {
      const std::string id = FindStr(*d, id_key);
      if (!id.empty()) {
        local_map[id] = d;
      }
    }
  }

  // Detect local deletions since last sync and synthesize local tombstones.
  base::flat_map<std::string, int64_t> local_tombs = prev_local_tombstones;
  if (!replace_mode) {
    for (const std::string& old_id : prev_known_ids) {
      if (!local_map.contains(old_id) && !local_tombs.contains(old_id)) {
        local_tombs[old_id] = now_ms;
      }
    }
  }
  // If an item was recreated locally after being deleted, drop stale tombstone
  // if item's timestamp is newer.
  for (const auto& [id, d] : local_map) {
    auto t_it = local_tombs.find(id);
    if (t_it != local_tombs.end()) {
      const int64_t l_ts = ExtractEntityTimestamp(*d, ts_key, fallback_ts_key);
      if (l_ts >= t_it->second) {
        local_tombs.erase(t_it);
      }
    }
  }

  base::flat_map<std::string, const base::DictValue*> remote_map;
  base::flat_map<std::string, int64_t> remote_tombs;
  if (remote_items) {
    for (const auto& v : *remote_items) {
      if (const base::DictValue* d = v.GetIfDict()) {
        const std::string id = FindStr(*d, id_key);
        if (id.empty()) {
          continue;
        }
        if (FindBool(*d, "deleted", false)) {
          remote_tombs[id] =
              FindInt64(*d, "deletedAt", ExtractEntityTimestamp(*d, ts_key, fallback_ts_key));
        } else {
          remote_map[id] = d;
        }
      }
    }
  }
  if (remote_tombstones) {
    for (const auto& v : *remote_tombstones) {
      if (const base::DictValue* d = v.GetIfDict()) {
        const std::string id = FindStr(*d, "id");
        if (!id.empty()) {
          const int64_t del_at = FindInt64(*d, "deletedAt", 0);
          auto it = remote_tombs.find(id);
          if (it == remote_tombs.end() || del_at > it->second) {
            remote_tombs[id] = del_at;
          }
        }
      }
    }
  }

  base::flat_set<std::string> all_ids;
  for (const auto& [id, _] : local_map) {
    all_ids.insert(id);
  }
  for (const auto& [id, _] : remote_map) {
    all_ids.insert(id);
  }
  for (const auto& [id, _] : local_tombs) {
    all_ids.insert(id);
  }
  for (const auto& [id, _] : remote_tombs) {
    all_ids.insert(id);
  }

  for (const std::string& id : all_ids) {
    const base::DictValue* l_item =
        local_map.contains(id) ? local_map[id] : nullptr;
    const base::DictValue* r_item =
        remote_map.contains(id) ? remote_map[id] : nullptr;
    const int64_t l_del = local_tombs.contains(id) ? local_tombs[id] : 0;
    const int64_t r_del = remote_tombs.contains(id) ? remote_tombs[id] : 0;

    if (replace_mode) {
      if (r_item) {
        res.merged_active.Append(r_item->Clone());
        res.to_upsert_locally.Append(r_item->Clone());
        res.next_known_ids.insert(id);
        ++res.pulled;
      } else if (l_item) {
        res.to_delete_locally.insert(id);
        ++res.deleted;
      }
      continue;
    }

    const int64_t l_ts =
        l_item ? ExtractEntityTimestamp(*l_item, ts_key, fallback_ts_key) : 0;
    const int64_t r_ts =
        r_item ? ExtractEntityTimestamp(*r_item, ts_key, fallback_ts_key) : 0;

    // Determine latest tombstone timestamp, if any.
    const int64_t max_del = std::max(l_del, r_del);
    const int64_t max_live = std::max(l_ts, r_ts);

    // Tombstone wins if strictly newer than both live versions (or no live
    // version exists).
    if ((!l_item && !r_item) || (max_del > 0 && max_del > max_live)) {
      res.next_tombstones[id] = max_del;
      if (l_item) {
        res.to_delete_locally.insert(id);
        ++res.deleted;
      } else if (r_item) {
        // Local tombstone supersedes remote live item; push removal remotely.
        ++res.deleted;
      }
      continue;
    }

    if (l_item && !r_item) {
      // Exists only locally (and not superseded by remote tombstone).
      res.merged_active.Append(l_item->Clone());
      res.next_known_ids.insert(id);
      ++res.pushed;
    } else if (!l_item && r_item) {
      // Exists only remotely (and not superseded by local tombstone).
      res.merged_active.Append(r_item->Clone());
      res.to_upsert_locally.Append(r_item->Clone());
      res.next_known_ids.insert(id);
      ++res.pulled;
    } else {
      // Both exist locally and remotely: per-entity updatedAt LWW merge.
      const std::string l_json = base::WriteJson(*l_item).value_or("");
      const std::string r_json = base::WriteJson(*r_item).value_or("");
      if (l_json == r_json) {
        res.merged_active.Append(l_item->Clone());
        res.next_known_ids.insert(id);
      } else {
        if (last_sync_at > 0 && l_ts > last_sync_at && r_ts > last_sync_at) {
          ++res.conflicts;
        }
        if (r_ts > l_ts) {
          res.merged_active.Append(r_item->Clone());
          res.to_upsert_locally.Append(r_item->Clone());
          res.next_known_ids.insert(id);
          ++res.pulled;
        } else {
          res.merged_active.Append(l_item->Clone());
          res.next_known_ids.insert(id);
          ++res.pushed;
        }
      }
    }
  }

  // Prune tombstones older than 90 days to bound metadata growth.
  const int64_t prune_cutoff = now_ms - (90LL * 86400LL * 1000LL);
  for (auto it = res.next_tombstones.begin(); it != res.next_tombstones.end();) {
    if (it->second > 0 && it->second < prune_cutoff) {
      it = res.next_tombstones.erase(it);
    } else {
      base::DictValue t;
      t.Set("id", it->first);
      t.Set("deletedAt", static_cast<double>(it->second));
      res.tombstones_list.Append(std::move(t));
      ++it;
    }
  }
  return res;
}

}  // namespace

// ── Struct Boilerplate ──────────────────────────────────────────────────────

MdrSyncService::CryptoResult::CryptoResult() = default;
MdrSyncService::CryptoResult::CryptoResult(CryptoResult&&) = default;
MdrSyncService::CryptoResult& MdrSyncService::CryptoResult::operator=(
    CryptoResult&&) = default;
MdrSyncService::CryptoResult::~CryptoResult() = default;

MdrSyncService::AwsSigV4SignedRequest::AwsSigV4SignedRequest() = default;
MdrSyncService::AwsSigV4SignedRequest::AwsSigV4SignedRequest(
    AwsSigV4SignedRequest&&) = default;
MdrSyncService::AwsSigV4SignedRequest&
MdrSyncService::AwsSigV4SignedRequest::operator=(AwsSigV4SignedRequest&&) =
    default;
MdrSyncService::AwsSigV4SignedRequest::~AwsSigV4SignedRequest() = default;

MdrSyncService::HttpResponse::HttpResponse() = default;
MdrSyncService::HttpResponse::HttpResponse(HttpResponse&&) = default;
MdrSyncService::HttpResponse& MdrSyncService::HttpResponse::operator=(
    HttpResponse&&) = default;
MdrSyncService::HttpResponse::~HttpResponse() = default;

MdrSyncService::RemoteFetchResult::RemoteFetchResult() = default;
MdrSyncService::RemoteFetchResult::RemoteFetchResult(RemoteFetchResult&&) =
    default;
MdrSyncService::RemoteFetchResult& MdrSyncService::RemoteFetchResult::operator=(
    RemoteFetchResult&&) = default;
MdrSyncService::RemoteFetchResult::~RemoteFetchResult() = default;

MdrSyncService::RemotePushResult::RemotePushResult() = default;
MdrSyncService::RemotePushResult::RemotePushResult(RemotePushResult&&) =
    default;
MdrSyncService::RemotePushResult& MdrSyncService::RemotePushResult::operator=(
    RemotePushResult&&) = default;
MdrSyncService::RemotePushResult::~RemotePushResult() = default;

MdrSyncService::LocalSnapshot::LocalSnapshot() = default;
MdrSyncService::LocalSnapshot::LocalSnapshot(LocalSnapshot&&) = default;
MdrSyncService::LocalSnapshot& MdrSyncService::LocalSnapshot::operator=(
    LocalSnapshot&&) = default;
MdrSyncService::LocalSnapshot::~LocalSnapshot() = default;

// ── Active Sync Session ─────────────────────────────────────────────────────

struct MdrSyncService::SyncSession {
  SyncConfig cfg;
  ResolvedSecrets secrets;
  std::string passphrase;
  bool dry_run = false;
  bool is_auto = false;
  int64_t started_at = 0;

  bool remote_existed = false;
  std::string remote_sha;
  std::string vault_salt_b64;
  base::DictValue remote_payload;

  int total_pulled = 0;
  int total_pushed = 0;
  int total_deleted = 0;
  int total_conflicts = 0;
  base::DictValue entity_stats;
  bool scripts_changed = false;

  DictCallback callback;
};

// ── Ephemeral LAN QR Handoff HTTP Server (BrowserThread::IO) ────────────────

class MdrSyncService::LanHandoffServer : public net::HttpServer::Delegate {
 public:
  LanHandoffServer() = default;
  LanHandoffServer(const LanHandoffServer&) = delete;
  LanHandoffServer& operator=(const LanHandoffServer&) = delete;
  ~LanHandoffServer() override = default;

  std::pair<uint16_t, std::string> Start(bool loopback_only,
                                         std::string expected_path,
                                         std::string html_body) {
    http_server_.reset();
    expected_path_ = std::move(expected_path);
    html_body_ = std::move(html_body);

    auto server_socket =
        std::make_unique<net::TCPServerSocket>(nullptr, net::NetLogSource());
    const net::IPAddress bind_ip = loopback_only
                                       ? net::IPAddress::IPv4Localhost()
                                       : net::IPAddress::IPv4AllZeros();
    const int listen_rv =
        server_socket->Listen(net::IPEndPoint(bind_ip, 0), 16, std::nullopt);
    if (listen_rv != net::OK) {
      return {0, "Failed to bind LAN handoff socket: " +
                     net::ErrorToShortString(listen_rv)};
    }
    net::IPEndPoint local_endpoint;
    const int addr_rv = server_socket->GetLocalAddress(&local_endpoint);
    if (addr_rv != net::OK || local_endpoint.port() == 0) {
      return {0, "Failed to resolve bound port"};
    }
    http_server_ =
        std::make_unique<net::HttpServer>(std::move(server_socket), this);
    return {local_endpoint.port(), {}};
  }

  void Stop() { http_server_.reset(); }

  // net::HttpServer::Delegate:
  void OnConnect(int /*connection_id*/) override {}

  void OnHttpRequest(int connection_id,
                     const net::HttpServerRequestInfo& info) override {
    if (!http_server_) {
      return;
    }
    std::string_view req_path = info.path;
    const size_t q = req_path.find('?');
    if (q != std::string_view::npos) {
      req_path = req_path.substr(0, q);
    }
    if ((info.method == "GET" || info.method == "HEAD") &&
        req_path == expected_path_) {
      net::HttpServerResponseInfo resp(net::HTTP_OK);
      resp.AddHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      resp.AddHeader("X-Content-Type-Options", "nosniff");
      resp.AddHeader("Referrer-Policy", "no-referrer");
      resp.AddHeader(
          "Content-Security-Policy",
          "default-src 'none'; style-src 'unsafe-inline'; "
          "script-src 'unsafe-inline';");
      resp.SetBody(info.method == "HEAD" ? std::string_view()
                                         : std::string_view(html_body_),
                   "text/html; charset=utf-8");
      http_server_->SendResponse(connection_id, resp,
                                 kMdrLanHandoffTrafficAnnotation);
      return;
    }
    http_server_->Send404(connection_id, kMdrLanHandoffTrafficAnnotation);
  }

  void OnWebSocketRequest(int connection_id,
                          const net::HttpServerRequestInfo& /*info*/) override {
    if (http_server_) {
      http_server_->Send404(connection_id, kMdrLanHandoffTrafficAnnotation);
    }
  }

  void OnWebSocketMessage(int /*connection_id*/, std::string /*data*/) override {}
  void OnClose(int /*connection_id*/) override {}

 private:
  std::unique_ptr<net::HttpServer> http_server_;
  std::string expected_path_;
  std::string html_body_;
};

// ── Static E2EE Cryptography (PBKDF2-HMAC-SHA256 + AES-256-GCM) ─────────────

// static
MdrSyncService::CryptoResult MdrSyncService::EncryptEnvelope(
    std::string_view plaintext_json,
    std::string_view passphrase,
    std::string_view vault_id,
    std::string_view device_id,
    std::string_view existing_salt_b64) {
  CryptoResult res;
  if (passphrase.empty()) {
    res.error = "Master passphrase is required for E2EE encryption";
    return res;
  }

  std::vector<uint8_t> salt;
  if (!existing_salt_b64.empty()) {
    if (auto decoded = base::Base64Decode(existing_salt_b64);
        decoded.has_value() && decoded->size() >= kSaltBytes) {
      salt = std::move(*decoded);
    }
  }
  if (salt.size() < kSaltBytes) {
    salt.resize(kSaltBytes);
    if (RAND_bytes(salt.data(), salt.size()) != 1) {
      res.error = "Failed to generate cryptographic salt";
      return res;
    }
  }

  const std::string salt_b64 = base::Base64Encode(salt);
  const std::string effective_vault_id =
      vault_id.empty() ? base::Uuid::GenerateRandomV4().AsLowercaseString()
                       : std::string(vault_id);

  std::array<uint8_t, kAes256KeyBytes> key{};
  if (PKCS5_PBKDF2_HMAC(passphrase.data(), passphrase.size(), salt.data(),
                        salt.size(), kMinPbkdf2Iterations, EVP_sha256(),
                        key.size(), key.data()) != 1) {
    OPENSSL_cleanse(key.data(), key.size());
    res.error = "PBKDF2-HMAC-SHA256 key derivation failed";
    return res;
  }

  std::array<uint8_t, kNonceBytes> nonce{};
  if (RAND_bytes(nonce.data(), nonce.size()) != 1) {
    OPENSSL_cleanse(key.data(), key.size());
    res.error = "Failed to generate 96-bit AES-GCM nonce";
    return res;
  }

  bssl::ScopedEVP_AEAD_CTX ctx;
  const EVP_AEAD* aead = EVP_aead_aes_256_gcm();
  const int init_ok =
      EVP_AEAD_CTX_init(ctx.get(), aead, key.data(), key.size(),
                        EVP_AEAD_DEFAULT_TAG_LENGTH, nullptr);
  OPENSSL_cleanse(key.data(), key.size());
  if (init_ok != 1) {
    res.error = "Failed to initialize AES-256-GCM AEAD context";
    return res;
  }

  const std::string aad =
      BuildEnvelopeAad(salt_b64, kMinPbkdf2Iterations, effective_vault_id);
  std::vector<uint8_t> ciphertext(plaintext_json.size() +
                                  EVP_AEAD_max_overhead(aead));
  size_t out_len = 0;
  if (EVP_AEAD_CTX_seal(
          ctx.get(), ciphertext.data(), &out_len, ciphertext.size(),
          nonce.data(), nonce.size(),
          reinterpret_cast<const uint8_t*>(plaintext_json.data()),
          plaintext_json.size(),
          reinterpret_cast<const uint8_t*>(aad.data()), aad.size()) != 1) {
    res.error = "AES-256-GCM seal failed";
    return res;
  }
  ciphertext.resize(out_len);

  base::DictValue envelope;
  envelope.Set("format", kEnvelopeFormat);
  envelope.Set("version", kEnvelopeVersion);
  envelope.Set("vaultId", effective_vault_id);
  envelope.Set("kdf", "PBKDF2-HMAC-SHA256");
  envelope.Set("iterations", static_cast<int>(kMinPbkdf2Iterations));
  envelope.Set("salt", salt_b64);
  envelope.Set("cipher", "AES-256-GCM");
  envelope.Set("nonce", base::Base64Encode(nonce));
  envelope.Set("updatedAt", static_cast<double>(NowMs()));
  envelope.Set("deviceId", std::string(device_id));
  envelope.Set("ciphertext", base::Base64Encode(ciphertext));

  auto json = base::WriteJson(envelope);
  if (!json.has_value()) {
    res.error = "Failed to serialize encrypted sync envelope";
    return res;
  }

  res.ok = true;
  res.data = std::move(*json);
  res.vault_id = effective_vault_id;
  res.salt_b64 = salt_b64;
  res.iterations = kMinPbkdf2Iterations;
  return res;
}

// static
MdrSyncService::CryptoResult MdrSyncService::DecryptEnvelope(
    std::string_view envelope_json,
    std::string_view passphrase) {
  CryptoResult res;
  if (passphrase.empty()) {
    res.error = "Master passphrase is required to decrypt E2EE vault";
    return res;
  }

  auto parsed = base::JSONReader::ReadDict(envelope_json,
                                           base::JSON_PARSE_CHROMIUM_EXTENSIONS);
  if (!parsed.has_value()) {
    res.error = "Remote sync envelope is not valid JSON";
    return res;
  }
  if (FindStr(*parsed, "format") != kEnvelopeFormat) {
    res.error = "Unsupported sync envelope format";
    return res;
  }
  const int version = parsed->FindInt("version").value_or(0);
  if (version != kEnvelopeVersion) {
    res.error = "Unsupported sync envelope version";
    return res;
  }

  const int raw_iters = parsed->FindInt("iterations").value_or(0);
  if (raw_iters < static_cast<int>(kMinPbkdf2Iterations) ||
      raw_iters > static_cast<int>(kMaxPbkdf2Iterations)) {
    res.error = "Invalid PBKDF2 iteration count in sync envelope";
    return res;
  }
  const uint32_t iterations = static_cast<uint32_t>(raw_iters);

  const std::string vault_id = FindStr(*parsed, "vaultId");
  const std::string salt_b64 = FindStr(*parsed, "salt");
  const std::string nonce_b64 = FindStr(*parsed, "nonce");
  const std::string ct_b64 = FindStr(*parsed, "ciphertext");

  auto salt = base::Base64Decode(salt_b64);
  auto nonce = base::Base64Decode(nonce_b64);
  auto ciphertext = base::Base64Decode(ct_b64);
  if (!salt.has_value() || salt->size() < kSaltBytes || !nonce.has_value() ||
      nonce->size() != kNonceBytes || !ciphertext.has_value() ||
      ciphertext->size() < 16) {
    res.error = "Corrupt or truncated E2EE envelope cryptographic fields";
    return res;
  }

  std::array<uint8_t, kAes256KeyBytes> key{};
  if (PKCS5_PBKDF2_HMAC(passphrase.data(), passphrase.size(), salt->data(),
                        salt->size(), iterations, EVP_sha256(), key.size(),
                        key.data()) != 1) {
    OPENSSL_cleanse(key.data(), key.size());
    res.error = "PBKDF2-HMAC-SHA256 key derivation failed";
    return res;
  }

  bssl::ScopedEVP_AEAD_CTX ctx;
  const EVP_AEAD* aead = EVP_aead_aes_256_gcm();
  const int init_ok =
      EVP_AEAD_CTX_init(ctx.get(), aead, key.data(), key.size(),
                        EVP_AEAD_DEFAULT_TAG_LENGTH, nullptr);
  OPENSSL_cleanse(key.data(), key.size());
  if (init_ok != 1) {
    res.error = "Failed to initialize AES-256-GCM AEAD context";
    return res;
  }

  const std::string aad = BuildEnvelopeAad(salt_b64, iterations, vault_id);
  std::vector<uint8_t> plaintext(ciphertext->size());
  size_t out_len = 0;
  if (EVP_AEAD_CTX_open(
          ctx.get(), plaintext.data(), &out_len, plaintext.size(),
          nonce->data(), nonce->size(), ciphertext->data(), ciphertext->size(),
          reinterpret_cast<const uint8_t*>(aad.data()), aad.size()) != 1) {
    res.error =
        "AES-256-GCM authentication failed (wrong master passphrase or "
        "tampered vault)";
    return res;
  }

  res.ok = true;
  res.data.assign(reinterpret_cast<const char*>(plaintext.data()), out_len);
  res.vault_id = vault_id;
  res.salt_b64 = salt_b64;
  res.iterations = iterations;
  return res;
}

// ── Static AWS Signature Version 4 Signer (S3 / Cloudflare R2) ──────────────

// static
MdrSyncService::AwsSigV4SignedRequest MdrSyncService::BuildAwsSigV4Request(
    std::string_view method,
    std::string_view endpoint,
    std::string_view bucket,
    std::string_view region,
    std::string_view object_key,
    std::string_view query_string,
    std::string_view access_key_id,
    std::string_view secret_access_key,
    std::string_view payload,
    bool path_style,
    base::Time now) {
  AwsSigV4SignedRequest out;
  if (endpoint.empty() || bucket.empty() || access_key_id.empty() ||
      secret_access_key.empty()) {
    out.error = "Incomplete S3/R2 configuration (endpoint, bucket, keys)";
    return out;
  }

  GURL base_gurl(TrimTrailingSlash(endpoint));
  if (!base_gurl.is_valid() || !base_gurl.SchemeIsHTTPOrHTTPS()) {
    out.error = "Invalid S3/R2 endpoint URL";
    return out;
  }

  const std::string effective_region =
      region.empty() ? "auto" : std::string(region);
  const std::string clean_key = TrimSlashes(object_key);
  const std::string clean_bucket = TrimSlashes(bucket);

  std::string host = base_gurl.GetHost();
  std::string port_suffix;
  if (base_gurl.has_port()) {
    const std::string p = base_gurl.GetPort();
    const bool is_default = (base_gurl.SchemeIs("https") && p == "443") ||
                            (base_gurl.SchemeIs("http") && p == "80");
    if (!is_default) {
      port_suffix = ":" + p;
    }
  }

  std::string raw_path;
  if (path_style) {
    raw_path = "/" + clean_bucket;
    if (!clean_key.empty()) {
      raw_path.push_back('/');
      raw_path.append(clean_key);
    }
  } else {
    host = clean_bucket + "." + host;
    raw_path = "/" + clean_key;
  }

  const std::string host_header = host + port_suffix;
  const std::string canonical_uri = EncodePathSegments(raw_path);
  const std::string canonical_query = CanonicalizeQueryString(query_string);
  const std::string payload_hash = Sha256HexLower(payload);

  base::Time::Exploded exp{};
  now.UTCExplode(&exp);
  const std::string date_stamp =
      base::StringPrintf("%04d%02d%02d", exp.year, exp.month, exp.day_of_month);
  const std::string amz_date = base::StringPrintf(
      "%04d%02d%02dT%02d%02d%02dZ", exp.year, exp.month, exp.day_of_month,
      exp.hour, exp.minute, exp.second);

  const std::string canonical_headers =
      "host:" + host_header + "\n" +
      "x-amz-content-sha256:" + payload_hash + "\n" +
      "x-amz-date:" + amz_date + "\n";
  constexpr char kSignedHeaders[] = "host;x-amz-content-sha256;x-amz-date";

  const std::string upper_method = base::ToUpperASCII(method);
  const std::string canonical_request =
      upper_method + "\n" + canonical_uri + "\n" + canonical_query + "\n" +
      canonical_headers + "\n" + kSignedHeaders + "\n" + payload_hash;

  const std::string credential_scope =
      date_stamp + "/" + effective_region + "/s3/aws4_request";
  const std::string string_to_sign =
      "AWS4-HMAC-SHA256\n" + amz_date + "\n" + credential_scope + "\n" +
      Sha256HexLower(canonical_request);

  std::string initial_key = "AWS4" + std::string(secret_access_key);
  const auto k_date =
      HmacSha256Raw(base::as_byte_span(initial_key), date_stamp);
  WipeString(initial_key);
  const auto k_region = HmacSha256Raw(k_date, effective_region);
  const auto k_service = HmacSha256Raw(k_region, "s3");
  const auto k_signing = HmacSha256Raw(k_service, "aws4_request");
  const auto sig_raw = HmacSha256Raw(k_signing, string_to_sign);
  const std::string signature = base::HexEncodeLower(sig_raw);

  const std::string auth_header =
      "AWS4-HMAC-SHA256 Credential=" + std::string(access_key_id) + "/" +
      credential_scope + ", SignedHeaders=" + kSignedHeaders +
      ", Signature=" + signature;

  out.url = std::string(base_gurl.scheme()) + "://" + host_header +
            canonical_uri +
            (canonical_query.empty() ? "" : "?" + canonical_query);
  out.headers.emplace_back("Authorization", auth_header);
  out.headers.emplace_back("x-amz-date", amz_date);
  out.headers.emplace_back("x-amz-content-sha256", payload_hash);
  out.ok = true;
  return out;
}

// ── Lifecycle ───────────────────────────────────────────────────────────────

MdrSyncService::MdrSyncService(Profile* profile, MdrCoreService* core)
    : profile_(profile),
      core_(core),
      io_runner_(base::ThreadPool::CreateSequencedTaskRunner(
          {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
           base::TaskShutdownBehavior::SKIP_ON_SHUTDOWN})) {
  config_.device_id = base::Uuid::GenerateRandomV4().AsLowercaseString();
  config_.vault_id = base::Uuid::GenerateRandomV4().AsLowercaseString();
}

MdrSyncService::~MdrSyncService() {
  Shutdown();
}

void MdrSyncService::Initialize() {
  if (shutdown_ || initialized_) {
    return;
  }

  if (core_ && core_->secret_store()) {
    core_->secret_store()->EnsureReady(base::BindOnce(
        &MdrSyncService::OnSecretStoreReady, weak_ptr_factory_.GetWeakPtr()));
  } else {
    secret_store_ready_ = true;
  }

  if (!core_) {
    db_state_loaded_ = true;
    FinishInitializeIfReady();
    return;
  }

  auto holder = std::make_shared<std::array<base::Value, 4>>();
  base::RepeatingClosure barrier = base::BarrierClosure(
      4, base::BindOnce(
             [](base::WeakPtr<MdrSyncService> self,
                std::shared_ptr<std::array<base::Value, 4>> vals) {
               if (self) {
                 self->OnPersistedStateLoaded(
                     std::move((*vals)[0]), std::move((*vals)[1]),
                     std::move((*vals)[2]), std::move((*vals)[3]));
               }
             },
             weak_ptr_factory_.GetWeakPtr(), holder));

  const std::array<const char*, 4> keys = {
      kPrefSyncConfig, kPrefSyncSecrets, kPrefSyncMetadata, kPrefSyncHistory};
  for (size_t i = 0; i < keys.size(); ++i) {
    core_->db()
        .AsyncCall(&MdrDatabase::GetPreference)
        .WithArgs(std::string(keys[i]))
        .Then(base::BindOnce(
            [](std::shared_ptr<std::array<base::Value, 4>> vals, size_t idx,
               base::RepeatingClosure done, base::Value v) {
              (*vals)[idx] = std::move(v);
              done.Run();
            },
            holder, i, barrier));
  }
}

void MdrSyncService::Shutdown() {
  if (shutdown_) {
    return;
  }
  shutdown_ = true;
  auto_sync_timer_.Stop();
  lan_expiry_timer_.Stop();
  active_loaders_.clear();
  if (lan_server_) {
    lan_server_.Reset();
  }
  lan_active_ = false;
  WipeString(unlocked_passphrase_);
  pending_init_callbacks_.clear();
  weak_ptr_factory_.InvalidateWeakPtrs();
}

void MdrSyncService::EnsureInitialized(base::OnceClosure cb) {
  if (shutdown_) {
    return;
  }
  if (initialized_) {
    std::move(cb).Run();
    return;
  }
  pending_init_callbacks_.push_back(std::move(cb));
}

void MdrSyncService::OnPersistedStateLoaded(base::Value cfg_val,
                                            base::Value secrets_val,
                                            base::Value state_val,
                                            base::Value history_val) {
  if (const base::DictValue* d = cfg_val.GetIfDict()) {
    config_.enabled = FindBool(*d, "enabled", false);
    config_.provider_type = FindStr(*d, "providerType", "none");
    std::string dev_id = FindStr(*d, "deviceId");
    if (!dev_id.empty()) {
      config_.device_id = std::move(dev_id);
    }
    std::string v_id = FindStr(*d, "vaultId");
    if (!v_id.empty()) {
      config_.vault_id = std::move(v_id);
    }
    config_.vault_salt_b64 = FindStr(*d, "vaultSalt");

    config_.webdav_url = FindStr(*d, "webdavUrl");
    config_.webdav_username = FindStr(*d, "webdavUsername");
    config_.webdav_remote_path =
        FindStr(*d, "webdavRemotePath", "mdr-sync-v1.enc.json");

    config_.github_api_base =
        FindStr(*d, "githubApiBase", "https://api.github.com");
    config_.github_owner = FindStr(*d, "githubOwner");
    config_.github_repo = FindStr(*d, "githubRepo");
    config_.github_branch = FindStr(*d, "githubBranch", "main");
    config_.github_path = FindStr(*d, "githubPath", "mdr-sync-v1.enc.json");

    config_.s3_endpoint = FindStr(*d, "s3Endpoint");
    config_.s3_bucket = FindStr(*d, "s3Bucket");
    config_.s3_region = FindStr(*d, "s3Region", "auto");
    config_.s3_object_key = FindStr(*d, "s3ObjectKey", "mdr-sync-v1.enc.json");
    config_.s3_access_key_id = FindStr(*d, "s3AccessKeyId");
    config_.s3_path_style = FindBool(*d, "s3PathStyle", true);

    config_.local_folder_path = FindStr(*d, "localFolderPath");
    config_.local_file_name =
        FindStr(*d, "localFileName", "mdr-sync-v1.enc.json");

    config_.auto_sync_interval_minutes =
        std::clamp(static_cast<int>(FindInt64(*d, "autoSyncIntervalMinutes", 0)),
                   0, 1440);
    config_.remember_passphrase = FindBool(*d, "rememberPassphrase", false);

    if (const base::DictValue* ent = d->FindDict("entities")) {
      config_.entities.bookmarks = FindBool(*ent, "bookmarks", true);
      config_.entities.settings = FindBool(*ent, "settings", true);
      config_.entities.workspaces = FindBool(*ent, "workspaces", true);
      config_.entities.userscripts = FindBool(*ent, "userscripts", true);
      config_.entities.reading_progress =
          FindBool(*ent, "readingProgress", true);
      config_.entities.annotations = FindBool(*ent, "annotations", true);
      config_.entities.clippings = FindBool(*ent, "clippings", true);
    }

    config_.markdown_vault_path = FindStr(*d, "markdownVaultPath");
    config_.last_vault_sync_at = FindInt64(*d, "lastVaultSyncAt", 0);
    config_.last_sync_at = FindInt64(*d, "lastSyncAt", 0);
    config_.last_sync_status = FindStr(*d, "lastSyncStatus", "idle");
    config_.last_sync_message = FindStr(*d, "lastSyncMessage");
  }

  if (const base::DictValue* s = secrets_val.GetIfDict()) {
    auto decode_blob = [&](std::string_view key, std::vector<uint8_t>& out) {
      if (const std::string* b64 = s->FindString(key); b64 && !b64->empty()) {
        if (auto bytes = base::Base64Decode(*b64)) {
          out = std::move(*bytes);
        }
      }
    };
    decode_blob("webdavPasswordEnc", secrets_.webdav_password_enc);
    secrets_.webdav_password_masked = FindStr(*s, "webdavPasswordMasked");
    decode_blob("githubTokenEnc", secrets_.github_token_enc);
    secrets_.github_token_masked = FindStr(*s, "githubTokenMasked");
    decode_blob("s3SecretKeyEnc", secrets_.s3_secret_key_enc);
    secrets_.s3_secret_key_masked = FindStr(*s, "s3SecretKeyMasked");
    decode_blob("passphraseEnc", secrets_.passphrase_enc);
  }

  if (const base::DictValue* m = state_val.GetIfDict()) {
    if (const base::DictValue* ki = m->FindDict("knownIds")) {
      for (const auto [entity, list_val] : *ki) {
        if (const base::ListValue* list = list_val.GetIfList()) {
          base::flat_set<std::string> set;
          for (const auto& item : *list) {
            if (item.is_string()) {
              set.insert(item.GetString());
            }
          }
          known_ids_[entity] = std::move(set);
        }
      }
    }
    if (const base::DictValue* tb = m->FindDict("tombstones")) {
      for (const auto [entity, map_val] : *tb) {
        if (const base::DictValue* map = map_val.GetIfDict()) {
          base::flat_map<std::string, int64_t> tmap;
          for (const auto [id, ts] : *map) {
            if (auto d = ts.GetIfDouble()) {
              tmap[id] = static_cast<int64_t>(*d);
            }
          }
          tombstones_[entity] = std::move(tmap);
        }
      }
    }
    if (const base::DictValue* st = m->FindDict("settingTimestamps")) {
      for (const auto [k, v] : *st) {
        if (auto d = v.GetIfDouble()) {
          setting_timestamps_[k] = static_cast<int64_t>(*d);
        }
      }
    }
    if (const base::DictValue* sh = m->FindDict("settingHashes")) {
      for (const auto [k, v] : *sh) {
        if (v.is_string()) {
          setting_hashes_[k] = v.GetString();
        }
      }
    }
  }

  if (const base::ListValue* h = history_val.GetIfList()) {
    history_ = h->Clone();
  }

  db_state_loaded_ = true;
  FinishInitializeIfReady();
}

void MdrSyncService::OnSecretStoreReady() {
  secret_store_ready_ = true;
  FinishInitializeIfReady();
}

void MdrSyncService::FinishInitializeIfReady() {
  if (initialized_ || !db_state_loaded_ || !secret_store_ready_) {
    return;
  }
  initialized_ = true;

  // Restore remembered passphrase from DPAPI if user explicitly opted in.
  if (config_.remember_passphrase && !secrets_.passphrase_enc.empty() &&
      core_ && core_->secret_store() && core_->secret_store()->IsReady()) {
    if (auto dec =
            core_->secret_store()->DecryptData(secrets_.passphrase_enc)) {
      unlocked_passphrase_ = std::move(*dec);
    }
  }

  UpdateAutoSyncTimer();

  auto callbacks = std::move(pending_init_callbacks_);
  pending_init_callbacks_.clear();
  for (auto& cb : callbacks) {
    std::move(cb).Run();
  }
}

void MdrSyncService::PersistConfig() {
  if (!core_ || shutdown_) {
    return;
  }
  base::DictValue d;
  d.Set("enabled", config_.enabled);
  d.Set("providerType", config_.provider_type);
  d.Set("deviceId", config_.device_id);
  d.Set("vaultId", config_.vault_id);
  d.Set("vaultSalt", config_.vault_salt_b64);

  d.Set("webdavUrl", config_.webdav_url);
  d.Set("webdavUsername", config_.webdav_username);
  d.Set("webdavRemotePath", config_.webdav_remote_path);

  d.Set("githubApiBase", config_.github_api_base);
  d.Set("githubOwner", config_.github_owner);
  d.Set("githubRepo", config_.github_repo);
  d.Set("githubBranch", config_.github_branch);
  d.Set("githubPath", config_.github_path);

  d.Set("s3Endpoint", config_.s3_endpoint);
  d.Set("s3Bucket", config_.s3_bucket);
  d.Set("s3Region", config_.s3_region);
  d.Set("s3ObjectKey", config_.s3_object_key);
  d.Set("s3AccessKeyId", config_.s3_access_key_id);
  d.Set("s3PathStyle", config_.s3_path_style);

  d.Set("localFolderPath", config_.local_folder_path);
  d.Set("localFileName", config_.local_file_name);

  d.Set("autoSyncIntervalMinutes", config_.auto_sync_interval_minutes);
  d.Set("rememberPassphrase", config_.remember_passphrase);

  base::DictValue ent;
  ent.Set("bookmarks", config_.entities.bookmarks);
  ent.Set("settings", config_.entities.settings);
  ent.Set("workspaces", config_.entities.workspaces);
  ent.Set("userscripts", config_.entities.userscripts);
  ent.Set("readingProgress", config_.entities.reading_progress);
  ent.Set("annotations", config_.entities.annotations);
  ent.Set("clippings", config_.entities.clippings);
  d.Set("entities", std::move(ent));

  d.Set("markdownVaultPath", config_.markdown_vault_path);
  d.Set("lastVaultSyncAt", static_cast<double>(config_.last_vault_sync_at));
  d.Set("lastSyncAt", static_cast<double>(config_.last_sync_at));
  d.Set("lastSyncStatus", config_.last_sync_status);
  d.Set("lastSyncMessage", config_.last_sync_message);

  if (profile_ && profile_->GetPrefs()) {
    if (auto json = base::WriteJson(d)) {
      profile_->GetPrefs()->SetString(prefs::kMdrSyncConfigJson, *json);
    }
  }

  core_->db().AsyncCall(base::IgnoreResult(&MdrDatabase::SetPreference))
      .WithArgs(std::string(kPrefSyncConfig), base::Value(std::move(d)));
}

void MdrSyncService::PersistSecrets() {
  if (!core_ || shutdown_) {
    return;
  }
  base::DictValue s;
  if (!secrets_.webdav_password_enc.empty()) {
    s.Set("webdavPasswordEnc",
          base::Base64Encode(secrets_.webdav_password_enc));
    s.Set("webdavPasswordMasked", secrets_.webdav_password_masked);
  }
  if (!secrets_.github_token_enc.empty()) {
    s.Set("githubTokenEnc", base::Base64Encode(secrets_.github_token_enc));
    s.Set("githubTokenMasked", secrets_.github_token_masked);
  }
  if (!secrets_.s3_secret_key_enc.empty()) {
    s.Set("s3SecretKeyEnc", base::Base64Encode(secrets_.s3_secret_key_enc));
    s.Set("s3SecretKeyMasked", secrets_.s3_secret_key_masked);
  }
  if (!secrets_.passphrase_enc.empty()) {
    s.Set("passphraseEnc", base::Base64Encode(secrets_.passphrase_enc));
  }
  core_->db().AsyncCall(base::IgnoreResult(&MdrDatabase::SetPreference))
      .WithArgs(std::string(kPrefSyncSecrets), base::Value(std::move(s)));
}

void MdrSyncService::PersistSyncMetadata() {
  if (!core_ || shutdown_) {
    return;
  }
  base::DictValue root;
  base::DictValue ki;
  for (const auto& [entity, set] : known_ids_) {
    base::ListValue list;
    for (const auto& id : set) {
      list.Append(id);
    }
    ki.Set(entity, std::move(list));
  }
  root.Set("knownIds", std::move(ki));

  base::DictValue tb;
  for (const auto& [entity, map] : tombstones_) {
    base::DictValue d;
    for (const auto& [id, ts] : map) {
      d.Set(id, static_cast<double>(ts));
    }
    tb.Set(entity, std::move(d));
  }
  root.Set("tombstones", std::move(tb));

  base::DictValue st;
  for (const auto& [k, ts] : setting_timestamps_) {
    st.Set(k, static_cast<double>(ts));
  }
  root.Set("settingTimestamps", std::move(st));

  base::DictValue sh;
  for (const auto& [k, h] : setting_hashes_) {
    sh.Set(k, h);
  }
  root.Set("settingHashes", std::move(sh));

  core_->db().AsyncCall(base::IgnoreResult(&MdrDatabase::SetPreference))
      .WithArgs(std::string(kPrefSyncMetadata), base::Value(std::move(root)));
}

void MdrSyncService::PersistHistory() {
  if (!core_ || shutdown_) {
    return;
  }
  core_->db().AsyncCall(base::IgnoreResult(&MdrDatabase::SetPreference))
      .WithArgs(std::string(kPrefSyncHistory), base::Value(history_.Clone()));
}

void MdrSyncService::UpdateAutoSyncTimer() {
  auto_sync_timer_.Stop();
  if (shutdown_ || !config_.enabled || config_.provider_type == "none" ||
      config_.auto_sync_interval_minutes <= 0) {
    return;
  }
  auto_sync_timer_.Start(
      FROM_HERE, base::Minutes(config_.auto_sync_interval_minutes),
      base::BindRepeating(&MdrSyncService::OnAutoSyncTimerFired,
                          weak_ptr_factory_.GetWeakPtr()));
}

void MdrSyncService::OnAutoSyncTimerFired() {
  if (shutdown_ || sync_in_progress_ || !config_.enabled ||
      config_.provider_type == "none") {
    return;
  }
  if (GetActivePassphrase({}).empty()) {
    return;
  }
  base::DictValue params;
  params.Set("auto", true);
  SyncNow(std::move(params), base::DoNothing());
}

base::DictValue MdrSyncService::BuildStatusDict() const {
  base::DictValue d;
  d.Set("enabled", config_.enabled);
  d.Set("providerType", config_.provider_type);
  d.Set("deviceId", config_.device_id);
  d.Set("vaultId", config_.vault_id);
  d.Set("hasVaultSalt", !config_.vault_salt_b64.empty());

  d.Set("webdavUrl", config_.webdav_url);
  d.Set("webdavUsername", config_.webdav_username);
  d.Set("webdavRemotePath", config_.webdav_remote_path);
  d.Set("hasWebdavPassword", !secrets_.webdav_password_enc.empty());
  d.Set("maskedWebdavPassword", secrets_.webdav_password_masked);

  d.Set("githubApiBase", config_.github_api_base);
  d.Set("githubOwner", config_.github_owner);
  d.Set("githubRepo", config_.github_repo);
  d.Set("githubBranch", config_.github_branch);
  d.Set("githubPath", config_.github_path);
  d.Set("hasGithubToken", !secrets_.github_token_enc.empty());
  d.Set("maskedGithubToken", secrets_.github_token_masked);

  d.Set("s3Endpoint", config_.s3_endpoint);
  d.Set("s3Bucket", config_.s3_bucket);
  d.Set("s3Region", config_.s3_region);
  d.Set("s3ObjectKey", config_.s3_object_key);
  d.Set("s3AccessKeyId", config_.s3_access_key_id);
  d.Set("s3PathStyle", config_.s3_path_style);
  d.Set("hasS3SecretKey", !secrets_.s3_secret_key_enc.empty());
  d.Set("maskedS3SecretKey", secrets_.s3_secret_key_masked);

  d.Set("localFolderPath", config_.local_folder_path);
  d.Set("localFileName", config_.local_file_name);

  d.Set("autoSyncIntervalMinutes", config_.auto_sync_interval_minutes);
  d.Set("rememberPassphrase", config_.remember_passphrase);
  d.Set("hasRememberedPassphrase", !secrets_.passphrase_enc.empty());
  d.Set("passphraseUnlocked", !unlocked_passphrase_.empty());
  d.Set("kdf", "PBKDF2-HMAC-SHA256");
  d.Set("kdfIterations", static_cast<int>(kMinPbkdf2Iterations));
  d.Set("cipher", "AES-256-GCM");

  base::DictValue ent;
  ent.Set("bookmarks", config_.entities.bookmarks);
  ent.Set("settings", config_.entities.settings);
  ent.Set("workspaces", config_.entities.workspaces);
  ent.Set("userscripts", config_.entities.userscripts);
  ent.Set("readingProgress", config_.entities.reading_progress);
  ent.Set("annotations", config_.entities.annotations);
  ent.Set("clippings", config_.entities.clippings);
  d.Set("entities", std::move(ent));

  d.Set("markdownVaultPath", config_.markdown_vault_path);
  d.Set("lastVaultSyncAt", static_cast<double>(config_.last_vault_sync_at));

  d.Set("syncInProgress", sync_in_progress_);
  d.Set("lastSyncAt", static_cast<double>(config_.last_sync_at));
  d.Set("lastSyncStatus",
        sync_in_progress_ ? "syncing" : config_.last_sync_status);
  d.Set("lastSyncMessage", config_.last_sync_message);
  d.Set("history", history_.Clone());
  d.Set("handoff", BuildLanHandoffStatusDict());
  return d;
}

base::DictValue MdrSyncService::BuildLanHandoffStatusDict() const {
  base::DictValue h;
  h.Set("active", lan_active_);
  h.Set("port", static_cast<int>(lan_port_));
  h.Set("ip", lan_primary_ip_);
  h.Set("token", lan_active_ ? lan_token_ : std::string());
  h.Set("title", lan_title_);
  h.Set("targetUrl", lan_target_url_);
  h.Set("expiresAt", static_cast<double>(lan_expires_at_ms_));
  const int64_t rem_ms =
      lan_active_ ? std::max<int64_t>(0, lan_expires_at_ms_ - NowMs()) : 0;
  h.Set("remainingSeconds", static_cast<int>(rem_ms / 1000));
  if (lan_active_ && lan_port_ > 0 && !lan_token_.empty()) {
    const std::string path = "/handoff/" + lan_token_;
    h.Set("url", "http://" + lan_primary_ip_ + ":" +
                     base::NumberToString(lan_port_) + path);
    h.Set("localUrl",
          "http://127.0.0.1:" + base::NumberToString(lan_port_) + path);
  } else {
    h.Set("url", "");
    h.Set("localUrl", "");
  }
  base::ListValue ips;
  for (const auto& ip : lan_candidate_ips_) {
    ips.Append(ip);
  }
  h.Set("candidateIps", std::move(ips));
  return h;
}

void MdrSyncService::BroadcastState() {
  if (core_ && !shutdown_) {
    core_->BroadcastEvent("sync:state", base::Value(BuildStatusDict()));
  }
}

void MdrSyncService::BroadcastHandoffState() {
  if (core_ && !shutdown_) {
    core_->BroadcastEvent("sync:handoff",
                          base::Value(BuildLanHandoffStatusDict()));
  }
}

void MdrSyncService::AppendHistoryEntry(const std::string& kind,
                                        bool ok,
                                        const std::string& summary,
                                        int conflicts,
                                        base::DictValue details) {
  base::DictValue entry;
  entry.Set("id", base::Uuid::GenerateRandomV4().AsLowercaseString());
  entry.Set("timestamp", static_cast<double>(NowMs()));
  entry.Set("kind", kind);
  entry.Set("provider", config_.provider_type);
  entry.Set("ok", ok);
  entry.Set("summary", summary);
  entry.Set("conflicts", conflicts);
  entry.Set("details", std::move(details));

  base::ListValue next;
  next.Append(std::move(entry));
  for (size_t i = 0; i < history_.size() && next.size() < kMaxHistoryEntries;
       ++i) {
    next.Append(history_[i].Clone());
  }
  history_ = std::move(next);
  PersistHistory();
}

MdrSyncService::ResolvedSecrets MdrSyncService::ResolveSecrets(
    const base::DictValue* override_dict) const {
  ResolvedSecrets out;
  const MdrSecretStore* store = core_ ? core_->secret_store() : nullptr;
  auto decrypt = [&](const std::vector<uint8_t>& blob) -> std::string {
    if (store && store->IsReady() && !blob.empty()) {
      if (auto plain = store->DecryptData(blob)) {
        return *plain;
      }
    }
    return {};
  };

  out.webdav_password = decrypt(secrets_.webdav_password_enc);
  out.github_token = decrypt(secrets_.github_token_enc);
  out.s3_secret_key = decrypt(secrets_.s3_secret_key_enc);
  // Respect LockPassphrase(): FinishInitializeIfReady() already restores the
  // DPAPI-remembered passphrase on startup; never silently re-decrypt while locked.
  out.passphrase = unlocked_passphrase_;

  if (override_dict) {
    if (const std::string* s = override_dict->FindString("webdavPassword");
        s && !s->empty()) {
      out.webdav_password = *s;
    }
    if (const std::string* s = override_dict->FindString("githubToken");
        s && !s->empty()) {
      out.github_token = *s;
    }
    if (const std::string* s = override_dict->FindString("s3SecretAccessKey");
        s && !s->empty()) {
      out.s3_secret_key = *s;
    }
    if (const std::string* s = override_dict->FindString("passphrase");
        s && !s->empty()) {
      out.passphrase = *s;
    }
  }
  return out;
}

MdrSyncService::SyncConfig MdrSyncService::BuildEffectiveConfig(
    const base::DictValue* override_dict) const {
  SyncConfig cfg = config_;
  if (!override_dict) {
    return cfg;
  }
  auto apply_str = [&](std::string_view key, std::string& target) {
    if (const std::string* s = override_dict->FindString(key)) {
      target = *s;
    }
  };
  apply_str("providerType", cfg.provider_type);
  apply_str("webdavUrl", cfg.webdav_url);
  apply_str("webdavUsername", cfg.webdav_username);
  apply_str("webdavRemotePath", cfg.webdav_remote_path);
  apply_str("githubApiBase", cfg.github_api_base);
  apply_str("githubOwner", cfg.github_owner);
  apply_str("githubRepo", cfg.github_repo);
  apply_str("githubBranch", cfg.github_branch);
  apply_str("githubPath", cfg.github_path);
  apply_str("s3Endpoint", cfg.s3_endpoint);
  apply_str("s3Bucket", cfg.s3_bucket);
  apply_str("s3Region", cfg.s3_region);
  apply_str("s3ObjectKey", cfg.s3_object_key);
  apply_str("s3AccessKeyId", cfg.s3_access_key_id);
  if (auto ps = override_dict->FindBool("s3PathStyle")) {
    cfg.s3_path_style = *ps;
  }
  apply_str("localFolderPath", cfg.local_folder_path);
  apply_str("localFileName", cfg.local_file_name);
  return cfg;
}

std::string MdrSyncService::GetActivePassphrase(
    std::string_view explicit_passphrase) const {
  if (!explicit_passphrase.empty()) {
    return std::string(explicit_passphrase);
  }
  // FinishInitializeIfReady() restores remembered passphrases on startup; if
  // the user locked the session via LockPassphrase(), stay strictly locked.
  return unlocked_passphrase_;
}

// ── Public RPC Methods ──────────────────────────────────────────────────────

void MdrSyncService::GetStatus(DictCallback callback) {
  EnsureInitialized(base::BindOnce(
      [](base::WeakPtr<MdrSyncService> self, DictCallback cb) {
        if (!self) {
          return;
        }
        std::move(cb).Run(self->BuildStatusDict());
      },
      weak_ptr_factory_.GetWeakPtr(), std::move(callback)));
}

void MdrSyncService::SaveConfig(base::DictValue config_patch,
                                DictCallback callback) {
  EnsureInitialized(base::BindOnce(
      [](base::WeakPtr<MdrSyncService> self, base::DictValue patch,
         DictCallback cb) {
        if (!self) {
          return;
        }
        if (auto v = patch.FindBool("enabled")) {
          self->config_.enabled = *v;
        }
        if (const std::string* s = patch.FindString("providerType")) {
          const std::string lower = base::ToLowerASCII(*s);
          if (lower == "none" || lower == "webdav" || lower == "github" ||
              lower == "s3" || lower == "local") {
            self->config_.provider_type = lower;
          }
        }
        auto set_str = [&](std::string_view key, std::string& target) {
          if (const std::string* s = patch.FindString(key)) {
            target = std::string(base::TrimWhitespaceASCII(*s, base::TRIM_ALL));
          }
        };
        set_str("webdavUrl", self->config_.webdav_url);
        set_str("webdavUsername", self->config_.webdav_username);
        set_str("webdavRemotePath", self->config_.webdav_remote_path);
        if (self->config_.webdav_remote_path.empty()) {
          self->config_.webdav_remote_path = "mdr-sync-v1.enc.json";
        }

        set_str("githubApiBase", self->config_.github_api_base);
        if (self->config_.github_api_base.empty()) {
          self->config_.github_api_base = "https://api.github.com";
        }
        set_str("githubOwner", self->config_.github_owner);
        set_str("githubRepo", self->config_.github_repo);
        set_str("githubBranch", self->config_.github_branch);
        if (self->config_.github_branch.empty()) {
          self->config_.github_branch = "main";
        }
        set_str("githubPath", self->config_.github_path);
        if (self->config_.github_path.empty()) {
          self->config_.github_path = "mdr-sync-v1.enc.json";
        }

        set_str("s3Endpoint", self->config_.s3_endpoint);
        set_str("s3Bucket", self->config_.s3_bucket);
        set_str("s3Region", self->config_.s3_region);
        if (self->config_.s3_region.empty()) {
          self->config_.s3_region = "auto";
        }
        set_str("s3ObjectKey", self->config_.s3_object_key);
        if (self->config_.s3_object_key.empty()) {
          self->config_.s3_object_key = "mdr-sync-v1.enc.json";
        }
        set_str("s3AccessKeyId", self->config_.s3_access_key_id);
        if (auto v = patch.FindBool("s3PathStyle")) {
          self->config_.s3_path_style = *v;
        }

        set_str("localFolderPath", self->config_.local_folder_path);
        set_str("localFileName", self->config_.local_file_name);
        self->config_.local_file_name = SanitizeSafeFileName(
            self->config_.local_file_name, "mdr-sync-v1.enc.json");

        set_str("markdownVaultPath", self->config_.markdown_vault_path);

        if (auto interval = patch.FindInt("autoSyncIntervalMinutes")) {
          self->config_.auto_sync_interval_minutes =
              std::clamp(*interval, 0, 1440);
        } else if (auto interval_d =
                       patch.FindDouble("autoSyncIntervalMinutes")) {
          self->config_.auto_sync_interval_minutes =
              std::clamp(static_cast<int>(*interval_d), 0, 1440);
        }

        if (const base::DictValue* ent = patch.FindDict("entities")) {
          if (auto b = ent->FindBool("bookmarks")) {
            self->config_.entities.bookmarks = *b;
          }
          if (auto b = ent->FindBool("settings")) {
            self->config_.entities.settings = *b;
          }
          if (auto b = ent->FindBool("workspaces")) {
            self->config_.entities.workspaces = *b;
          }
          if (auto b = ent->FindBool("userscripts")) {
            self->config_.entities.userscripts = *b;
          }
          if (auto b = ent->FindBool("readingProgress")) {
            self->config_.entities.reading_progress = *b;
          }
          if (auto b = ent->FindBool("annotations")) {
            self->config_.entities.annotations = *b;
          }
          if (auto b = ent->FindBool("clippings")) {
            self->config_.entities.clippings = *b;
          }
        }

        // Encrypt newly provided provider secrets via MdrSecretStore (DPAPI).
        bool secrets_changed = false;
        MdrSecretStore* store =
            self->core_ ? self->core_->secret_store() : nullptr;
        auto handle_secret = [&](std::string_view key,
                                 std::string_view clear_key,
                                 std::vector<uint8_t>& enc_slot,
                                 std::string& masked_slot) {
          if (patch.FindBool(clear_key).value_or(false)) {
            enc_slot.clear();
            masked_slot.clear();
            secrets_changed = true;
            return;
          }
          if (const std::string* s = patch.FindString(key); s && !s->empty()) {
            if (store && store->IsReady()) {
              if (auto enc = store->EncryptString(*s)) {
                enc_slot = std::move(*enc);
                masked_slot = MdrSecretStore::MaskSecret(*s);
                secrets_changed = true;
              }
            }
          }
        };
        handle_secret("webdavPassword", "clearWebdavPassword",
                      self->secrets_.webdav_password_enc,
                      self->secrets_.webdav_password_masked);
        handle_secret("githubToken", "clearGithubToken",
                      self->secrets_.github_token_enc,
                      self->secrets_.github_token_masked);
        handle_secret("s3SecretAccessKey", "clearS3SecretKey",
                      self->secrets_.s3_secret_key_enc,
                      self->secrets_.s3_secret_key_masked);

        self->PersistConfig();
        if (secrets_changed) {
          self->PersistSecrets();
        }
        self->UpdateAutoSyncTimer();
        self->BroadcastState();
        std::move(cb).Run(self->BuildStatusDict());
      },
      weak_ptr_factory_.GetWeakPtr(), std::move(config_patch),
      std::move(callback)));
}

void MdrSyncService::SetPassphrase(base::DictValue params,
                                   DictCallback callback) {
  EnsureInitialized(base::BindOnce(
      [](base::WeakPtr<MdrSyncService> self, base::DictValue p,
         DictCallback cb) {
        if (!self) {
          return;
        }
        base::DictValue res;
        if (FindBool(p, "clearRemembered", false)) {
          self->secrets_.passphrase_enc.clear();
          self->config_.remember_passphrase = false;
          WipeString(self->unlocked_passphrase_);
          self->PersistConfig();
          self->PersistSecrets();
          self->BroadcastState();
          res.Set("ok", true);
          res.Set("unlocked", false);
          res.Set("rememberPassphrase", false);
          std::move(cb).Run(std::move(res));
          return;
        }

        const std::string pass = FindStr(p, "passphrase");
        if (pass.size() < 8) {
          res.Set("ok", false);
          res.Set("unlocked", !self->unlocked_passphrase_.empty());
          res.Set("error",
                  "Master passphrase must be at least 8 characters for strong "
                  "E2EE protection");
          std::move(cb).Run(std::move(res));
          return;
        }

        WipeString(self->unlocked_passphrase_);
        self->unlocked_passphrase_ = pass;

        const bool remember = FindBool(p, "remember", false);
        self->config_.remember_passphrase = remember;
        if (remember) {
          MdrSecretStore* store =
              self->core_ ? self->core_->secret_store() : nullptr;
          if (store && store->IsReady()) {
            if (auto enc = store->EncryptString(pass)) {
              self->secrets_.passphrase_enc = std::move(*enc);
            }
          }
        } else {
          self->secrets_.passphrase_enc.clear();
        }
        self->PersistConfig();
        self->PersistSecrets();
        self->BroadcastState();

        res.Set("ok", true);
        res.Set("unlocked", true);
        res.Set("rememberPassphrase", self->config_.remember_passphrase);
        std::move(cb).Run(std::move(res));
      },
      weak_ptr_factory_.GetWeakPtr(), std::move(params), std::move(callback)));
}

void MdrSyncService::LockPassphrase(DictCallback callback) {
  EnsureInitialized(base::BindOnce(
      [](base::WeakPtr<MdrSyncService> self, DictCallback cb) {
        if (!self) {
          return;
        }
        WipeString(self->unlocked_passphrase_);
        self->BroadcastState();
        base::DictValue res;
        res.Set("ok", true);
        res.Set("unlocked", false);
        std::move(cb).Run(std::move(res));
      },
      weak_ptr_factory_.GetWeakPtr(), std::move(callback)));
}

void MdrSyncService::ClearHistory(DictCallback callback) {
  EnsureInitialized(base::BindOnce(
      [](base::WeakPtr<MdrSyncService> self, DictCallback cb) {
        if (!self) {
          return;
        }
        self->history_.clear();
        self->PersistHistory();
        self->BroadcastState();
        base::DictValue res;
        res.Set("ok", true);
        std::move(cb).Run(std::move(res));
      },
      weak_ptr_factory_.GetWeakPtr(), std::move(callback)));
}

// ── Low-Level SimpleURLLoader (up to 16 MiB) ────────────────────────────────

scoped_refptr<network::SharedURLLoaderFactory>
MdrSyncService::GetUrlLoaderFactory() {
  if (!profile_) {
    return nullptr;
  }
  content::StoragePartition* partition = profile_->GetDefaultStoragePartition();
  return partition ? partition->GetURLLoaderFactoryForBrowserProcess()
                   : nullptr;
}

void MdrSyncService::SendHttpRequest(
    std::string method,
    std::string url,
    std::vector<std::pair<std::string, std::string>> headers,
    std::string body,
    std::string content_type,
    int timeout_ms,
    base::OnceCallback<void(HttpResponse)> callback) {
  auto factory = GetUrlLoaderFactory();
  GURL gurl(url);
  if (!factory || !gurl.is_valid() || !gurl.SchemeIsHTTPOrHTTPS()) {
    HttpResponse resp;
    resp.error = "Invalid HTTP/HTTPS URL: " + url;
    std::move(callback).Run(std::move(resp));
    return;
  }

  auto req = std::make_unique<network::ResourceRequest>();
  req->url = gurl;
  req->method = base::ToUpperASCII(method);
  req->credentials_mode = network::mojom::CredentialsMode::kOmit;
  for (const auto& [k, v] : headers) {
    if (!k.empty()) {
      req->headers.SetHeader(k, v);
    }
  }

  auto loader = network::SimpleURLLoader::Create(std::move(req),
                                                 kMdrSyncTrafficAnnotation);
  loader->SetAllowHttpErrorResults(true);
  loader->SetTimeoutDuration(
      base::Milliseconds(std::clamp(timeout_ms, 2000, 120000)));
  if (!body.empty() || req->method == "PUT" || req->method == "POST") {
    loader->AttachStringForUpload(
        body, content_type.empty() ? "application/octet-stream" : content_type);
  }

  const uint64_t id = next_loader_id_++;
  network::SimpleURLLoader* raw = loader.get();
  active_loaders_.emplace(id, std::move(loader));
  raw->DownloadToString(
      factory.get(),
      base::BindOnce(&MdrSyncService::OnHttpComplete,
                     weak_ptr_factory_.GetWeakPtr(), id, std::move(callback)),
      kMaxVaultBytes);
}

void MdrSyncService::OnHttpComplete(
    uint64_t loader_id,
    base::OnceCallback<void(HttpResponse)> callback,
    std::optional<std::string> body) {
  auto it = active_loaders_.find(loader_id);
  if (it == active_loaders_.end()) {
    return;
  }
  std::unique_ptr<network::SimpleURLLoader> loader = std::move(it->second);
  active_loaders_.erase(it);

  HttpResponse resp;
  if (loader->ResponseInfo() && loader->ResponseInfo()->headers) {
    const net::HttpResponseHeaders* hdrs = loader->ResponseInfo()->headers.get();
    resp.status = hdrs->response_code();
    if (auto etag = hdrs->GetNormalizedHeader("ETag")) {
      resp.etag = *etag;
    }
  }
  if (body.has_value()) {
    resp.body = std::move(*body);
  }
  if (loader->NetError() != net::OK && resp.status == 0) {
    resp.error = net::ErrorToShortString(loader->NetError());
  }
  std::move(callback).Run(std::move(resp));
}

// ── Provider TestConnection ─────────────────────────────────────────────────

void MdrSyncService::TestConnection(base::DictValue config_override,
                                    DictCallback callback) {
  EnsureInitialized(base::BindOnce(
      [](base::WeakPtr<MdrSyncService> self, base::DictValue ov,
         DictCallback cb) {
        if (!self) {
          return;
        }
        const base::DictValue* ov_ptr = ov.empty() ? nullptr : &ov;
        const SyncConfig cfg = self->BuildEffectiveConfig(ov_ptr);
        const ResolvedSecrets sec = self->ResolveSecrets(ov_ptr);
        const int64_t started_ms = NowMs();

        if (cfg.provider_type == "local") {
          base::FilePath dir =
              base::FilePath::FromUTF8Unsafe(cfg.local_folder_path);
          self->io_runner_->PostTaskAndReplyWithResult(
              FROM_HERE, base::BindOnce(&TestLocalFolderBlocking, std::move(dir)),
              base::BindOnce(
                  [](int64_t start, DictCallback done, base::DictValue res) {
                    res.Set("latencyMs", static_cast<int>(NowMs() - start));
                    std::move(done).Run(std::move(res));
                  },
                  started_ms, std::move(cb)));
          return;
        }

        if (cfg.provider_type == "webdav") {
          if (cfg.webdav_url.empty()) {
            base::DictValue res;
            res.Set("ok", false);
            res.Set("provider", "webdav");
            res.Set("message", "WebDAV endpoint URL is required");
            std::move(cb).Run(std::move(res));
            return;
          }
          std::vector<std::pair<std::string, std::string>> headers;
          headers.emplace_back("Depth", "0");
          if (!cfg.webdav_username.empty() || !sec.webdav_password.empty()) {
            headers.emplace_back(
                "Authorization",
                "Basic " + base::Base64Encode(cfg.webdav_username + ":" +
                                              sec.webdav_password));
          }
          const std::string probe_url =
              TrimTrailingSlash(cfg.webdav_url) + "/";
          self->SendHttpRequest(
              "PROPFIND", probe_url, std::move(headers), "",
              "application/xml; charset=utf-8", 20000,
              base::BindOnce(
                  [](int64_t start, DictCallback done, HttpResponse resp) {
                    base::DictValue out;
                    out.Set("provider", "webdav");
                    out.Set("latencyMs", static_cast<int>(NowMs() - start));
                    out.Set("httpStatus", resp.status);
                    if (resp.status == 207 || resp.status == 200 ||
                        resp.status == 204) {
                      out.Set("ok", true);
                      out.Set("message",
                              "WebDAV PROPFIND succeeded (HTTP " +
                                  base::NumberToString(resp.status) + ")");
                    } else if (resp.status == 404) {
                      out.Set("ok", true);
                      out.Set(
                          "message",
                          "WebDAV reachable (target collection will be created "
                          "via MKCOL on first sync)");
                    } else if (resp.status == 401 || resp.status == 403) {
                      out.Set("ok", false);
                      out.Set("message",
                              "WebDAV authentication rejected (HTTP " +
                                  base::NumberToString(resp.status) + ")");
                    } else {
                      out.Set("ok", false);
                      out.Set("message",
                              !resp.error.empty()
                                  ? "Network error: " + resp.error
                                  : "WebDAV error HTTP " +
                                        base::NumberToString(resp.status));
                    }
                    std::move(done).Run(std::move(out));
                  },
                  started_ms, std::move(cb)));
          return;
        }

        if (cfg.provider_type == "github") {
          if (cfg.github_owner.empty() || cfg.github_repo.empty() ||
              sec.github_token.empty()) {
            base::DictValue res;
            res.Set("ok", false);
            res.Set("provider", "github");
            res.Set("message",
                    "GitHub owner, repository name, and PAT are required");
            std::move(cb).Run(std::move(res));
            return;
          }
          const std::string url = TrimTrailingSlash(cfg.github_api_base) +
                                  "/repos/" +
                                  base::EscapeAllExceptUnreserved(
                                      cfg.github_owner) +
                                  "/" +
                                  base::EscapeAllExceptUnreserved(
                                      cfg.github_repo);
          std::vector<std::pair<std::string, std::string>> headers = {
              {"Authorization", "Bearer " + sec.github_token},
              {"Accept", "application/vnd.github+json"},
              {"X-GitHub-Api-Version", "2022-11-28"},
              {"User-Agent", "MDR-Browser-BYOS-Sync/1.0"},
          };
          self->SendHttpRequest(
              "GET", url, std::move(headers), "", "", 20000,
              base::BindOnce(
                  [](int64_t start, DictCallback done, HttpResponse resp) {
                    base::DictValue out;
                    out.Set("provider", "github");
                    out.Set("latencyMs", static_cast<int>(NowMs() - start));
                    out.Set("httpStatus", resp.status);
                    if (resp.status == 200) {
                      bool is_private = false;
                      std::string def_branch;
                      if (auto d = base::JSONReader::ReadDict(
                              resp.body, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
                        is_private = FindBool(*d, "private", false);
                        def_branch = FindStr(*d, "default_branch");
                      }
                      out.Set("ok", true);
                      out.Set("private", is_private);
                      out.Set("defaultBranch", def_branch);
                      out.Set("message",
                              is_private
                                  ? "Connected to private GitHub repository"
                                  : "Connected (warning: repository is public; "
                                    "E2EE ciphertext is still encrypted, but a "
                                    "private repo is recommended)");
                    } else {
                      out.Set("ok", false);
                      out.Set("message",
                              !resp.error.empty()
                                  ? "Network error: " + resp.error
                                  : "GitHub API error HTTP " +
                                        base::NumberToString(resp.status));
                    }
                    std::move(done).Run(std::move(out));
                  },
                  started_ms, std::move(cb)));
          return;
        }

        if (cfg.provider_type == "s3") {
          auto signed_req = BuildAwsSigV4Request(
              "GET", cfg.s3_endpoint, cfg.s3_bucket, cfg.s3_region,
              /*object_key=*/"", "list-type=2&max-keys=1", cfg.s3_access_key_id,
              sec.s3_secret_key, "", cfg.s3_path_style);
          if (!signed_req.ok) {
            base::DictValue res;
            res.Set("ok", false);
            res.Set("provider", "s3");
            res.Set("message", signed_req.error);
            std::move(cb).Run(std::move(res));
            return;
          }
          self->SendHttpRequest(
              "GET", signed_req.url, std::move(signed_req.headers), "", "",
              20000,
              base::BindOnce(
                  [](int64_t start, DictCallback done, HttpResponse resp) {
                    base::DictValue out;
                    out.Set("provider", "s3");
                    out.Set("latencyMs", static_cast<int>(NowMs() - start));
                    out.Set("httpStatus", resp.status);
                    if (resp.status == 200) {
                      out.Set("ok", true);
                      out.Set("message",
                              "S3 / R2 SigV4 authentication & bucket access "
                              "verified");
                    } else if (resp.status == 403) {
                      out.Set("ok", false);
                      out.Set("message",
                              "S3 / R2 SigV4 rejected (HTTP 403 — check Access "
                              "Key, Secret Key, Region, and Bucket policy)");
                    } else {
                      out.Set("ok", false);
                      out.Set("message",
                              !resp.error.empty()
                                  ? "Network error: " + resp.error
                                  : "S3 / R2 error HTTP " +
                                        base::NumberToString(resp.status));
                    }
                    std::move(done).Run(std::move(out));
                  },
                  started_ms, std::move(cb)));
          return;
        }

        base::DictValue res;
        res.Set("ok", false);
        res.Set("provider", cfg.provider_type);
        res.Set("message", "Select a BYOS sync provider first");
        std::move(cb).Run(std::move(res));
      },
      weak_ptr_factory_.GetWeakPtr(), std::move(config_override),
      std::move(callback)));
}

// ── Provider Fetch & Push ───────────────────────────────────────────────────

void MdrSyncService::FetchRemoteEnvelope(
    const SyncConfig& cfg,
    const ResolvedSecrets& secrets,
    base::OnceCallback<void(RemoteFetchResult)> callback) {
  if (cfg.provider_type == "local") {
    const base::FilePath target =
        base::FilePath::FromUTF8Unsafe(cfg.local_folder_path)
            .Append(base::FilePath::FromUTF8Unsafe(SanitizeSafeFileName(
                cfg.local_file_name, "mdr-sync-v1.enc.json")));
    io_runner_->PostTaskAndReplyWithResult(
        FROM_HERE,
        base::BindOnce([](base::FilePath path) {
          RemoteFetchResult res;
          bool not_found = false;
          auto [ok, data] = ReadFileBlocking(path, &not_found);
          if (not_found) {
            res.ok = true;
            res.not_found = true;
          } else if (ok) {
            res.ok = true;
            res.envelope_json = std::move(data);
          } else {
            res.error = std::move(data);
          }
          return res;
        }, target),
        std::move(callback));
    return;
  }

  if (cfg.provider_type == "webdav") {
    const std::string target_url =
        BuildWebDavTargetUrl(cfg.webdav_url, cfg.webdav_remote_path);
    std::vector<std::pair<std::string, std::string>> headers;
    if (!cfg.webdav_username.empty() || !secrets.webdav_password.empty()) {
      headers.emplace_back(
          "Authorization",
          "Basic " + base::Base64Encode(cfg.webdav_username + ":" +
                                        secrets.webdav_password));
    }
    SendHttpRequest(
        "GET", target_url, std::move(headers), "", "", 30000,
        base::BindOnce(
            [](base::OnceCallback<void(RemoteFetchResult)> cb,
               HttpResponse resp) {
              RemoteFetchResult out;
              if (resp.status == 200) {
                out.ok = true;
                out.envelope_json = std::move(resp.body);
              } else if (resp.status == 404) {
                out.ok = true;
                out.not_found = true;
              } else {
                out.error = !resp.error.empty()
                                ? "WebDAV GET failed: " + resp.error
                                : "WebDAV GET HTTP " +
                                      base::NumberToString(resp.status);
              }
              std::move(cb).Run(std::move(out));
            },
            std::move(callback)));
    return;
  }

  if (cfg.provider_type == "github") {
    const std::string clean_path = TrimSlashes(cfg.github_path);
    const std::string url =
        TrimTrailingSlash(cfg.github_api_base) + "/repos/" +
        base::EscapeAllExceptUnreserved(cfg.github_owner) + "/" +
        base::EscapeAllExceptUnreserved(cfg.github_repo) + "/contents" +
        EncodePathSegments(clean_path) + "?ref=" +
        base::EscapeQueryParamValue(cfg.github_branch, /*use_plus=*/false);
    std::vector<std::pair<std::string, std::string>> headers = {
        {"Authorization", "Bearer " + secrets.github_token},
        {"Accept", "application/vnd.github+json"},
        {"X-GitHub-Api-Version", "2022-11-28"},
        {"User-Agent", "MDR-Browser-BYOS-Sync/1.0"},
    };
    SendHttpRequest(
        "GET", url, std::move(headers), "", "", 30000,
        base::BindOnce(
            [](base::OnceCallback<void(RemoteFetchResult)> cb,
               HttpResponse resp) {
              RemoteFetchResult out;
              if (resp.status == 404) {
                out.ok = true;
                out.not_found = true;
              } else if (resp.status == 200) {
                auto d = base::JSONReader::ReadDict(
                    resp.body, base::JSON_PARSE_CHROMIUM_EXTENSIONS);
                if (!d.has_value()) {
                  out.error = "Invalid GitHub Contents API response JSON";
                } else {
                  out.remote_sha = FindStr(*d, "sha");
                  const std::string b64 = FindStr(*d, "content");
                  std::string decoded;
                  if (!base::Base64Decode(
                          b64, &decoded, base::Base64DecodePolicy::kForgiving)) {
                    out.error = "Failed to base64-decode GitHub file content";
                  } else {
                    out.ok = true;
                    out.envelope_json = std::move(decoded);
                  }
                }
              } else {
                out.error = !resp.error.empty()
                                ? "GitHub GET failed: " + resp.error
                                : "GitHub GET HTTP " +
                                      base::NumberToString(resp.status);
              }
              std::move(cb).Run(std::move(out));
            },
            std::move(callback)));
    return;
  }

  if (cfg.provider_type == "s3") {
    auto signed_req = BuildAwsSigV4Request(
        "GET", cfg.s3_endpoint, cfg.s3_bucket, cfg.s3_region, cfg.s3_object_key,
        /*query_string=*/"", cfg.s3_access_key_id, secrets.s3_secret_key, "",
        cfg.s3_path_style);
    if (!signed_req.ok) {
      RemoteFetchResult out;
      out.error = signed_req.error;
      std::move(callback).Run(std::move(out));
      return;
    }
    SendHttpRequest(
        "GET", signed_req.url, std::move(signed_req.headers), "", "", 30000,
        base::BindOnce(
            [](base::OnceCallback<void(RemoteFetchResult)> cb,
               HttpResponse resp) {
              RemoteFetchResult out;
              if (resp.status == 200) {
                out.ok = true;
                out.envelope_json = std::move(resp.body);
              } else if (resp.status == 404) {
                out.ok = true;
                out.not_found = true;
              } else {
                out.error = !resp.error.empty()
                                ? "S3/R2 GET failed: " + resp.error
                                : "S3/R2 GET HTTP " +
                                      base::NumberToString(resp.status);
              }
              std::move(cb).Run(std::move(out));
            },
            std::move(callback)));
    return;
  }

  RemoteFetchResult out;
  out.error = "No BYOS sync provider configured";
  std::move(callback).Run(std::move(out));
}

void MdrSyncService::PushRemoteEnvelope(
    const SyncConfig& cfg,
    const ResolvedSecrets& secrets,
    const std::string& envelope_json,
    const std::string& remote_sha,
    base::OnceCallback<void(RemotePushResult)> callback) {
  if (cfg.provider_type == "local") {
    const base::FilePath target =
        base::FilePath::FromUTF8Unsafe(cfg.local_folder_path)
            .Append(base::FilePath::FromUTF8Unsafe(SanitizeSafeFileName(
                cfg.local_file_name, "mdr-sync-v1.enc.json")));
    io_runner_->PostTaskAndReplyWithResult(
        FROM_HERE,
        base::BindOnce(&WriteFileAtomicallyBlocking, target, envelope_json),
        base::BindOnce(
            [](base::OnceCallback<void(RemotePushResult)> cb,
               std::pair<bool, std::string> wr) {
              RemotePushResult res;
              res.ok = wr.first;
              res.error = std::move(wr.second);
              std::move(cb).Run(std::move(res));
            },
            std::move(callback)));
    return;
  }

  if (cfg.provider_type == "webdav") {
    const std::string target_url =
        BuildWebDavTargetUrl(cfg.webdav_url, cfg.webdav_remote_path);
    std::string auth_header;
    if (!cfg.webdav_username.empty() || !secrets.webdav_password.empty()) {
      auth_header = "Basic " + base::Base64Encode(cfg.webdav_username + ":" +
                                                  secrets.webdav_password);
    }
    WebDavPutWithMkcol(cfg, auth_header, target_url, envelope_json,
                       std::move(callback));
    return;
  }

  if (cfg.provider_type == "github") {
    const std::string clean_path = TrimSlashes(cfg.github_path);
    const std::string url =
        TrimTrailingSlash(cfg.github_api_base) + "/repos/" +
        base::EscapeAllExceptUnreserved(cfg.github_owner) + "/" +
        base::EscapeAllExceptUnreserved(cfg.github_repo) + "/contents" +
        EncodePathSegments(clean_path);
    std::vector<std::pair<std::string, std::string>> headers = {
        {"Authorization", "Bearer " + secrets.github_token},
        {"Accept", "application/vnd.github+json"},
        {"X-GitHub-Api-Version", "2022-11-28"},
        {"User-Agent", "MDR-Browser-BYOS-Sync/1.0"},
    };
    base::DictValue body;
    body.Set("message", "mdr-browser E2EE sync snapshot");
    body.Set("content", base::Base64Encode(envelope_json));
    body.Set("branch", cfg.github_branch);
    if (!remote_sha.empty()) {
      body.Set("sha", remote_sha);
    }
    const std::string json_body = base::WriteJson(body).value_or("{}");
    SendHttpRequest(
        "PUT", url, std::move(headers), json_body,
        "application/json; charset=utf-8", 30000,
        base::BindOnce(
            [](base::OnceCallback<void(RemotePushResult)> cb,
               HttpResponse resp) {
              RemotePushResult out;
              if (resp.status == 200 || resp.status == 201) {
                out.ok = true;
                if (auto d = base::JSONReader::ReadDict(
                        resp.body, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
                  if (const base::DictValue* c = d->FindDict("content")) {
                    out.remote_sha = FindStr(*c, "sha");
                  }
                }
              } else if (resp.status == 409) {
                out.error =
                    "GitHub SHA conflict (another device pushed concurrently; "
                    "please run Sync Now again)";
              } else {
                out.error = !resp.error.empty()
                                ? "GitHub PUT failed: " + resp.error
                                : "GitHub PUT HTTP " +
                                      base::NumberToString(resp.status);
              }
              std::move(cb).Run(std::move(out));
            },
            std::move(callback)));
    return;
  }

  if (cfg.provider_type == "s3") {
    auto signed_req = BuildAwsSigV4Request(
        "PUT", cfg.s3_endpoint, cfg.s3_bucket, cfg.s3_region, cfg.s3_object_key,
        /*query_string=*/"", cfg.s3_access_key_id, secrets.s3_secret_key,
        envelope_json, cfg.s3_path_style);
    if (!signed_req.ok) {
      RemotePushResult out;
      out.error = signed_req.error;
      std::move(callback).Run(std::move(out));
      return;
    }
    SendHttpRequest(
        "PUT", signed_req.url, std::move(signed_req.headers), envelope_json,
        "application/json; charset=utf-8", 30000,
        base::BindOnce(
            [](base::OnceCallback<void(RemotePushResult)> cb,
               HttpResponse resp) {
              RemotePushResult out;
              if (resp.status == 200 || resp.status == 201 ||
                  resp.status == 204) {
                out.ok = true;
              } else {
                out.error = !resp.error.empty()
                                ? "S3/R2 PUT failed: " + resp.error
                                : "S3/R2 PUT HTTP " +
                                      base::NumberToString(resp.status);
              }
              std::move(cb).Run(std::move(out));
            },
            std::move(callback)));
    return;
  }

  RemotePushResult out;
  out.error = "No BYOS sync provider configured";
  std::move(callback).Run(std::move(out));
}

void MdrSyncService::WebDavPutWithMkcol(
    const SyncConfig& cfg,
    const std::string& auth_header,
    const std::string& target_url,
    const std::string& envelope_json,
    base::OnceCallback<void(RemotePushResult)> callback) {
  std::vector<std::pair<std::string, std::string>> headers;
  if (!auth_header.empty()) {
    headers.emplace_back("Authorization", auth_header);
  }
  auto dirs = BuildWebDavParentCollections(cfg.webdav_url, cfg.webdav_remote_path);
  SendHttpRequest(
      "PUT", target_url, std::move(headers), envelope_json,
      "application/json; charset=utf-8", 30000,
      base::BindOnce(
          [](base::WeakPtr<MdrSyncService> self, std::vector<std::string> dirs,
             std::string auth, std::string url, std::string body,
             base::OnceCallback<void(RemotePushResult)> cb,
             HttpResponse resp) {
            if (!self) {
              return;
            }
            if (resp.status == 200 || resp.status == 201 ||
                resp.status == 204) {
              RemotePushResult ok_res;
              ok_res.ok = true;
              std::move(cb).Run(std::move(ok_res));
              return;
            }
            // Many WebDAV servers (Jianguoyun/Nextcloud) return 404/409 when
            // parent collection doesn't exist yet -> create via MKCOL & retry.
            if ((resp.status == 404 || resp.status == 409) && !dirs.empty()) {
              self->WebDavCreateCollectionsThenPut(
                  std::move(dirs), 0, std::move(auth), std::move(url),
                  std::move(body), std::move(cb));
              return;
            }
            RemotePushResult err;
            err.error = !resp.error.empty()
                            ? "WebDAV PUT failed: " + resp.error
                            : "WebDAV PUT HTTP " +
                                  base::NumberToString(resp.status);
            std::move(cb).Run(std::move(err));
          },
          weak_ptr_factory_.GetWeakPtr(), std::move(dirs), auth_header,
          target_url, envelope_json, std::move(callback)));
}

void MdrSyncService::WebDavCreateCollectionsThenPut(
    std::vector<std::string> dir_urls,
    size_t index,
    std::string auth_header,
    std::string target_url,
    std::string envelope_json,
    base::OnceCallback<void(RemotePushResult)> callback) {
  if (index >= dir_urls.size()) {
    std::vector<std::pair<std::string, std::string>> headers;
    if (!auth_header.empty()) {
      headers.emplace_back("Authorization", auth_header);
    }
    SendHttpRequest(
        "PUT", target_url, std::move(headers), envelope_json,
        "application/json; charset=utf-8", 30000,
        base::BindOnce(
            [](base::OnceCallback<void(RemotePushResult)> cb,
               HttpResponse resp) {
              RemotePushResult out;
              if (resp.status == 200 || resp.status == 201 ||
                  resp.status == 204) {
                out.ok = true;
              } else {
                out.error = !resp.error.empty()
                                ? "WebDAV PUT after MKCOL failed: " + resp.error
                                : "WebDAV PUT HTTP " +
                                      base::NumberToString(resp.status);
              }
              std::move(cb).Run(std::move(out));
            },
            std::move(callback)));
    return;
  }

  std::vector<std::pair<std::string, std::string>> headers;
  if (!auth_header.empty()) {
    headers.emplace_back("Authorization", auth_header);
  }
  SendHttpRequest(
      "MKCOL", dir_urls[index], std::move(headers), "", "", 15000,
      base::BindOnce(
          [](base::WeakPtr<MdrSyncService> self, std::vector<std::string> dirs,
             size_t next_idx, std::string auth, std::string url,
             std::string body, base::OnceCallback<void(RemotePushResult)> cb,
             HttpResponse /*resp*/) {
            if (!self) {
              return;
            }
            // Proceed even if 405 Method Not Allowed (collection already exists).
            self->WebDavCreateCollectionsThenPut(
                std::move(dirs), next_idx, std::move(auth), std::move(url),
                std::move(body), std::move(cb));
          },
          weak_ptr_factory_.GetWeakPtr(), std::move(dir_urls), index + 1,
          std::move(auth_header), std::move(target_url),
          std::move(envelope_json), std::move(callback)));
}

// ── Local Entity Snapshot Collection & BookmarkModel Integration ────────────

base::ListValue MdrSyncService::ExportBookmarksSnapshot() const {
  base::ListValue list;
  bookmarks::BookmarkModel* model =
      profile_ ? BookmarkModelFactory::GetForBrowserContext(profile_) : nullptr;
  if (!model || !model->loaded()) {
    return list;
  }

  auto visit = [&](auto& self_fn, const bookmarks::BookmarkNode* node,
                   std::string_view root_name,
                   const std::string& parent_uuid,
                   std::vector<std::string>& folder_path) -> void {
    if (!node) {
      return;
    }
    for (size_t i = 0; i < node->children().size(); ++i) {
      const bookmarks::BookmarkNode* child = node->children()[i].get();
      if (!child || model->is_permanent_node(child)) {
        continue;
      }
      base::DictValue item;
      const std::string uuid = child->uuid().AsLowercaseString();
      item.Set("id", uuid);
      item.Set("root", std::string(root_name));
      item.Set("parentUuid", parent_uuid);
      base::ListValue path_list;
      for (const auto& seg : folder_path) {
        path_list.Append(seg);
      }
      item.Set("parentPath", std::move(path_list));
      item.Set("isFolder", child->is_folder());
      item.Set("title", base::UTF16ToUTF8(child->GetTitle()));
      if (child->is_url()) {
        item.Set("url", child->url().spec());
      }
      item.Set("index", static_cast<int>(i));

      int64_t updated_ms = 0;
      std::string meta_ts;
      if (child->GetMetaInfo(kBookmarkMetaUpdatedAt, &meta_ts)) {
        base::StringToInt64(meta_ts, &updated_ms);
      }
      if (updated_ms <= 0) {
        const int64_t added =
            child->date_added().InMillisecondsSinceUnixEpoch();
        const int64_t mod =
            child->date_folder_modified().InMillisecondsSinceUnixEpoch();
        const int64_t used =
            child->date_last_used().InMillisecondsSinceUnixEpoch();
        updated_ms = std::max({added, mod, used, int64_t{1}});
      }
      item.Set("createdAt",
               static_cast<double>(
                   child->date_added().InMillisecondsSinceUnixEpoch()));
      item.Set("updatedAt", static_cast<double>(updated_ms));
      list.Append(std::move(item));

      if (child->is_folder()) {
        folder_path.push_back(base::UTF16ToUTF8(child->GetTitle()));
        self_fn(self_fn, child, root_name, uuid, folder_path);
        folder_path.pop_back();
      }
    }
  };

  std::vector<std::string> path;
  visit(visit, model->bookmark_bar_node(), "bookmark_bar", "", path);
  path.clear();
  visit(visit, model->other_node(), "other", "", path);
  path.clear();
  visit(visit, model->mobile_node(), "mobile", "", path);
  return list;
}

void MdrSyncService::ApplyBookmarksDelta(
    const base::ListValue& items_to_upsert,
    const base::flat_set<std::string>& deleted_ids,
    int* added_or_updated_out,
    int* removed_out) {
  bookmarks::BookmarkModel* model =
      profile_ ? BookmarkModelFactory::GetForBrowserContext(profile_) : nullptr;
  if (!model || !model->loaded()) {
    return;
  }

  model->BeginExtensiveChanges();

  // 1. Remove tombstoned bookmarks/folders first (skip permanent nodes).
  for (const std::string& id : deleted_ids) {
    base::Uuid uuid = base::Uuid::ParseCaseInsensitive(id);
    if (!uuid.is_valid()) {
      continue;
    }
    const bookmarks::BookmarkNode* node = model->GetNodeByUuid(
        uuid, bookmarks::BookmarkModel::NodeTypeForUuidLookup::
                  kLocalOrSyncableNodes);
    if (node && !model->is_permanent_node(node)) {
      model->Remove(node, bookmarks::metrics::BookmarkEditSource::kOther,
                    FROM_HERE);
      if (removed_out) {
        ++(*removed_out);
      }
    }
  }

  auto resolve_root = [&](std::string_view root) -> const bookmarks::BookmarkNode* {
    if (root == "other") {
      return model->other_node();
    }
    if (root == "mobile") {
      return model->mobile_node();
    }
    return model->bookmark_bar_node();
  };

  // 2. Sort upserts so folders come before URLs and shallower paths come first.
  std::vector<const base::DictValue*> ordered;
  for (const auto& v : items_to_upsert) {
    if (const base::DictValue* d = v.GetIfDict()) {
      ordered.push_back(d);
    }
  }
  std::sort(ordered.begin(), ordered.end(),
            [](const base::DictValue* a, const base::DictValue* b) {
              const bool af = FindBool(*a, "isFolder", false);
              const bool bf = FindBool(*b, "isFolder", false);
              if (af != bf) {
                return af > bf;
              }
              const size_t ad =
                  a->FindList("parentPath") ? a->FindList("parentPath")->size() : 0;
              const size_t bd =
                  b->FindList("parentPath") ? b->FindList("parentPath")->size() : 0;
              if (ad != bd) {
                return ad < bd;
              }
              return FindInt64(*a, "index", 0) < FindInt64(*b, "index", 0);
            });

  for (const base::DictValue* item : ordered) {
    const std::string id_str = FindStr(*item, "id");
    base::Uuid uuid = base::Uuid::ParseCaseInsensitive(id_str);
    if (!uuid.is_valid()) {
      uuid = base::Uuid::GenerateRandomV4();
    }
    const bool is_folder = FindBool(*item, "isFolder", false);
    const std::u16string title = base::UTF8ToUTF16(FindStr(*item, "title"));
    const GURL url(FindStr(*item, "url"));
    if (!is_folder && !url.is_valid()) {
      continue;
    }

    const bookmarks::BookmarkNode* parent = nullptr;
    const std::string parent_uuid_str = FindStr(*item, "parentUuid");
    if (!parent_uuid_str.empty()) {
      base::Uuid pu = base::Uuid::ParseCaseInsensitive(parent_uuid_str);
      if (pu.is_valid()) {
        parent = model->GetNodeByUuid(
            pu, bookmarks::BookmarkModel::NodeTypeForUuidLookup::
                    kLocalOrSyncableNodes);
      }
    }
    if (!parent || !parent->is_folder()) {
      parent = resolve_root(FindStr(*item, "root", "bookmark_bar"));
      // Walk/create parentPath fallback if available.
      if (parent) {
        if (const base::ListValue* ppath = item->FindList("parentPath")) {
          for (const auto& seg_val : *ppath) {
            if (!seg_val.is_string() || seg_val.GetString().empty()) {
              continue;
            }
            const std::u16string seg16 =
                base::UTF8ToUTF16(seg_val.GetString());
            const bookmarks::BookmarkNode* found = nullptr;
            for (const auto& ch : parent->children()) {
              if (ch->is_folder() && ch->GetTitle() == seg16) {
                found = ch.get();
                break;
              }
            }
            if (!found) {
              found = model->AddFolder(parent, parent->children().size(), seg16);
            }
            parent = found;
          }
        }
      }
    }
    if (!parent) {
      continue;
    }

    const int64_t updated_ms = FindInt64(*item, "updatedAt", NowMs());
    const int64_t created_ms = FindInt64(*item, "createdAt", updated_ms);
    const base::Time creation_time =
        base::Time::FromMillisecondsSinceUnixEpoch(created_ms);
    bookmarks::BookmarkNode::MetaInfoMap meta;
    meta[kBookmarkMetaUpdatedAt] = base::NumberToString(updated_ms);

    const bookmarks::BookmarkNode* existing = model->GetNodeByUuid(
        uuid, bookmarks::BookmarkModel::NodeTypeForUuidLookup::
                  kLocalOrSyncableNodes);
    if (existing && !model->is_permanent_node(existing)) {
      if (existing->GetTitle() != title) {
        model->SetTitle(existing, title,
                        bookmarks::metrics::BookmarkEditSource::kOther);
      }
      if (!is_folder && existing->is_url() && existing->url() != url) {
        model->SetURL(existing, url,
                      bookmarks::metrics::BookmarkEditSource::kOther);
      }
      if (existing->parent() != parent && !parent->HasAncestor(existing)) {
        const size_t idx = std::min<size_t>(
            static_cast<size_t>(std::max<int64_t>(0, FindInt64(*item, "index", 0))),
            parent->children().size());
        model->Move(existing, parent, idx);
      }
      model->SetNodeMetaInfo(existing, kBookmarkMetaUpdatedAt,
                             base::NumberToString(updated_ms));
      if (added_or_updated_out) {
        ++(*added_or_updated_out);
      }
    } else if (!existing) {
      const size_t idx = std::min<size_t>(
          static_cast<size_t>(std::max<int64_t>(0, FindInt64(*item, "index", 0))),
          parent->children().size());
      const bookmarks::BookmarkNode* created =
          is_folder
              ? model->AddFolder(parent, idx, title, &meta, creation_time, uuid)
              : model->AddURL(parent, idx, title, url, &meta, creation_time,
                              uuid, /*added_by_user=*/false);
      if (created && added_or_updated_out) {
        ++(*added_or_updated_out);
      }
    }
  }

  model->EndExtensiveChanges();
}

void MdrSyncService::CollectLocalSnapshot(
    const SyncEntitiesConfig& scope,
    base::OnceCallback<void(LocalSnapshot)> callback) {
  auto snap = std::make_shared<LocalSnapshot>();
  if (scope.bookmarks) {
    snap->bookmarks = ExportBookmarksSnapshot();
  }
  if (scope.settings && profile_) {
    snap->settings = prefs::GetSettingsSnapshot(profile_->GetPrefs());
    // Strip machine-local custom font file paths from synced settings.
    snap->settings.Remove("customFonts");
  }

  if (!core_) {
    std::move(callback).Run(std::move(*snap));
    return;
  }

  int pending = 0;
  if (scope.workspaces) ++pending;
  if (scope.userscripts) ++pending;
  if (scope.reading_progress) ++pending;
  if (scope.annotations) ++pending;
  if (scope.clippings) ++pending;

  if (pending == 0) {
    std::move(callback).Run(std::move(*snap));
    return;
  }

  base::RepeatingClosure barrier = base::BarrierClosure(
      pending,
      base::BindOnce(
          [](std::shared_ptr<LocalSnapshot> s,
             base::OnceCallback<void(LocalSnapshot)> cb) {
            std::move(cb).Run(std::move(*s));
          },
          snap, std::move(callback)));

  if (scope.workspaces) {
    core_->db().AsyncCall(&MdrDatabase::ListWorkspaces)
        .Then(base::BindOnce(
            [](std::shared_ptr<LocalSnapshot> s, base::RepeatingClosure done,
               base::ListValue list) {
              s->workspaces = std::move(list);
              done.Run();
            },
            snap, barrier));
  }
  if (scope.userscripts) {
    core_->db().AsyncCall(&MdrDatabase::ListScripts)
        .Then(base::BindOnce(
            [](std::shared_ptr<LocalSnapshot> s, base::RepeatingClosure done,
               base::ListValue list) {
              s->userscripts = std::move(list);
              done.Run();
            },
            snap, barrier));
  }
  if (scope.reading_progress) {
    core_->db().AsyncCall(&MdrDatabase::ListBooks)
        .Then(base::BindOnce(
            [](std::shared_ptr<LocalSnapshot> s, base::RepeatingClosure done,
               base::ListValue list) {
              // Omit heavy cover blobs (> 64 KB) to keep E2EE sync lean.
              for (auto& v : list) {
                if (base::DictValue* d = v.GetIfDict()) {
                  if (const std::string* cover = d->FindString("cover");
                      cover && cover->size() > kMaxBookCoverBytes) {
                    d->Remove("cover");
                  }
                }
              }
              s->reading_progress = std::move(list);
              done.Run();
            },
            snap, barrier));
  }
  if (scope.annotations) {
    core_->db().AsyncCall(&MdrDatabase::ListAnnotations)
        .WithArgs(std::string())
        .Then(base::BindOnce(
            [](std::shared_ptr<LocalSnapshot> s, base::RepeatingClosure done,
               base::ListValue list) {
              s->annotations = std::move(list);
              done.Run();
            },
            snap, barrier));
  }
  if (scope.clippings) {
    core_->db().AsyncCall(&MdrDatabase::ListClippings)
        .Then(base::BindOnce(
            [](std::shared_ptr<LocalSnapshot> s, base::RepeatingClosure done,
               base::ListValue list) {
              for (auto& v : list) {
                if (base::DictValue* d = v.GetIfDict()) {
                  if (const std::string* shot =
                          d->FindString("screenshotDataUrl");
                      shot && shot->size() > kMaxClippingScreenshotBytes) {
                    d->Remove("screenshotDataUrl");
                  }
                  if (!d->Find("updatedAt")) {
                    d->Set("updatedAt",
                           static_cast<double>(FindInt64(*d, "createdAt", NowMs())));
                  }
                }
              }
              s->clippings = std::move(list);
              done.Run();
            },
            snap, barrier));
  }
}

// ── Full E2EE Sync Pipeline ─────────────────────────────────────────────────

void MdrSyncService::SyncNow(base::DictValue params, DictCallback callback) {
  EnsureInitialized(base::BindOnce(
      [](base::WeakPtr<MdrSyncService> self, base::DictValue p,
         DictCallback cb) {
        if (!self) {
          return;
        }
        auto fail_fast = [&](const std::string& msg) {
          base::DictValue out;
          out.Set("ok", false);
          out.Set("error", msg);
          std::move(cb).Run(std::move(out));
        };

        if (self->sync_in_progress_) {
          fail_fast("A sync operation is already in progress");
          return;
        }
        if (self->config_.provider_type == "none") {
          fail_fast("Configure a BYOS sync provider before syncing");
          return;
        }

        const std::string pass =
            self->GetActivePassphrase(FindStr(p, "passphrase"));
        if (pass.empty()) {
          fail_fast(
              "E2EE vault is locked — enter your master passphrase to unlock "
              "sync");
          return;
        }

        self->sync_in_progress_ = true;
        self->BroadcastState();

        auto session = std::make_unique<SyncSession>();
        session->cfg = self->config_;
        session->secrets = self->ResolveSecrets(nullptr);
        session->passphrase = pass;
        session->dry_run = FindBool(p, "dryRun", false);
        session->is_auto = FindBool(p, "auto", false);
        session->started_at = NowMs();
        session->vault_salt_b64 = self->config_.vault_salt_b64;
        session->callback = std::move(cb);

        SyncSession* raw = session.get();
        self->FetchRemoteEnvelope(
            raw->cfg, raw->secrets,
            base::BindOnce(&MdrSyncService::RunSyncStepFetchDone,
                           self->weak_ptr_factory_.GetWeakPtr(),
                           std::move(session)));
      },
      weak_ptr_factory_.GetWeakPtr(), std::move(params), std::move(callback)));
}

void MdrSyncService::RunSyncStepFetchDone(std::unique_ptr<SyncSession> session,
                                          RemoteFetchResult fetch_res) {
  if (!fetch_res.ok) {
    CompleteSyncSession(std::move(session), false, fetch_res.error);
    return;
  }
  session->remote_sha = std::move(fetch_res.remote_sha);

  if (fetch_res.not_found || fetch_res.envelope_json.empty()) {
    session->remote_existed = false;
    const SyncEntitiesConfig scope = session->cfg.entities;
    CollectLocalSnapshot(
        scope, base::BindOnce(&MdrSyncService::RunSyncStepLocalCollected,
                              weak_ptr_factory_.GetWeakPtr(),
                              std::move(session)));
    return;
  }

  session->remote_existed = true;
  std::string env = std::move(fetch_res.envelope_json);
  std::string pass = session->passphrase;
  io_runner_->PostTaskAndReplyWithResult(
      FROM_HERE,
      base::BindOnce(
          [](std::string envelope, std::string passphrase) {
            auto r = MdrSyncService::DecryptEnvelope(envelope, passphrase);
            WipeString(passphrase);
            return r;
          },
          std::move(env), std::move(pass)),
      base::BindOnce(&MdrSyncService::RunSyncStepDecryptDone,
                     weak_ptr_factory_.GetWeakPtr(), std::move(session)));
}

void MdrSyncService::RunSyncStepDecryptDone(
    std::unique_ptr<SyncSession> session,
    CryptoResult decrypt_res) {
  if (!decrypt_res.ok) {
    CompleteSyncSession(std::move(session), false, decrypt_res.error);
    return;
  }

  auto parsed = base::JSONReader::ReadDict(
      decrypt_res.data, base::JSON_PARSE_CHROMIUM_EXTENSIONS);
  if (!parsed.has_value() || FindStr(*parsed, "format") != kPayloadFormat) {
    CompleteSyncSession(std::move(session), false,
                        "Decrypted sync payload is malformed");
    return;
  }

  if (!decrypt_res.vault_id.empty()) {
    config_.vault_id = decrypt_res.vault_id;
  }
  if (!decrypt_res.salt_b64.empty()) {
    session->vault_salt_b64 = decrypt_res.salt_b64;
    config_.vault_salt_b64 = decrypt_res.salt_b64;
  }
  session->remote_payload = std::move(*parsed);

  const SyncEntitiesConfig scope = session->cfg.entities;
  CollectLocalSnapshot(
      scope, base::BindOnce(&MdrSyncService::RunSyncStepLocalCollected,
                            weak_ptr_factory_.GetWeakPtr(),
                            std::move(session)));
}

void MdrSyncService::RunSyncStepLocalCollected(
    std::unique_ptr<SyncSession> session,
    LocalSnapshot local) {
  RunSyncStepMergeAndApply(std::move(session), std::move(local));
}

void MdrSyncService::RunSyncStepMergeAndApply(
    std::unique_ptr<SyncSession> session,
    LocalSnapshot local) {
  const int64_t now_ms = NowMs();
  const int64_t last_sync_at = config_.last_sync_at;
  const SyncEntitiesConfig& scope = session->cfg.entities;
  const base::DictValue* remote_entities =
      session->remote_payload.FindDict("entities");
  const base::DictValue* remote_tombstones =
      session->remote_payload.FindDict("tombstones");

  // Preserve any disabled entity sections from remote so toggling an entity
  // off on one device does not erase it from the vault for other devices.
  base::DictValue merged_entities =
      remote_entities ? remote_entities->Clone() : base::DictValue();
  base::DictValue merged_tombstones =
      remote_tombstones ? remote_tombstones->Clone() : base::DictValue();

  auto record_stats = [&](std::string_view key, int pulled, int pushed,
                          int deleted, int conflicts, size_t total) {
    session->total_pulled += pulled;
    session->total_pushed += pushed;
    session->total_deleted += deleted;
    session->total_conflicts += conflicts;
    base::DictValue st;
    st.Set("pulled", pulled);
    st.Set("pushed", pushed);
    st.Set("deleted", deleted);
    st.Set("conflicts", conflicts);
    st.Set("total", static_cast<int>(total));
    session->entity_stats.Set(key, std::move(st));
  };

  // 1. Bookmarks (Chromium BookmarkModel).
  if (scope.bookmarks) {
    auto m = MergeIdKeyedEntity(
        local.bookmarks,
        remote_entities ? remote_entities->FindList("bookmarks") : nullptr,
        remote_tombstones ? remote_tombstones->FindList("bookmarks") : nullptr,
        known_ids_["bookmarks"], tombstones_["bookmarks"], "id", "updatedAt",
        "createdAt", last_sync_at, now_ms, /*replace_mode=*/false);
    if (!session->dry_run &&
        (!m.to_upsert_locally.empty() || !m.to_delete_locally.empty())) {
      int upserted = 0;
      int removed = 0;
      ApplyBookmarksDelta(m.to_upsert_locally, m.to_delete_locally, &upserted,
                          &removed);
    }
    if (!session->dry_run) {
      known_ids_["bookmarks"] = std::move(m.next_known_ids);
      tombstones_["bookmarks"] = std::move(m.next_tombstones);
    }
    record_stats("bookmarks", m.pulled, m.pushed, m.deleted, m.conflicts,
                 m.merged_active.size());
    merged_entities.Set("bookmarks", std::move(m.merged_active));
    merged_tombstones.Set("bookmarks", std::move(m.tombstones_list));
  }

  // 2. MDR Settings Snapshot (per-key granular timestamp merge).
  if (scope.settings) {
    base::DictValue remote_settings;
    if (const base::DictValue* rs =
            remote_entities ? remote_entities->FindDict("settings") : nullptr) {
      remote_settings = rs->Clone();
    }
    base::DictValue merged_settings;
    base::DictValue local_patch;
    int s_pulled = 0;
    int s_pushed = 0;
    int s_conflicts = 0;

    base::flat_set<std::string> all_keys;
    for (const auto [k, _] : local.settings) {
      all_keys.insert(k);
    }
    for (const auto [k, _] : remote_settings) {
      all_keys.insert(k);
    }

    for (const std::string& key : all_keys) {
      const base::Value* lv = local.settings.Find(key);
      const base::DictValue* rentry = remote_settings.FindDict(key);
      const base::Value* rv = rentry ? rentry->Find("value") : nullptr;
      const int64_t r_ts = rentry ? FindInt64(*rentry, "updatedAt", 0) : 0;

      const std::string l_json = lv ? base::WriteJson(*lv).value_or("") : "";
      int64_t l_ts = setting_timestamps_.contains(key)
                         ? setting_timestamps_[key]
                         : 0;
      if (lv && (!setting_hashes_.contains(key) ||
                 setting_hashes_[key] != l_json)) {
        l_ts = now_ms;
      }
      if (lv && l_ts <= 0) {
        l_ts = now_ms;
      }

      if (lv && !rv) {
        base::DictValue entry;
        entry.Set("value", lv->Clone());
        entry.Set("updatedAt", static_cast<double>(l_ts));
        merged_settings.Set(key, std::move(entry));
        if (!session->dry_run) {
          setting_timestamps_[key] = l_ts;
          setting_hashes_[key] = l_json;
        }
        ++s_pushed;
      } else if (!lv && rv) {
        base::DictValue entry;
        entry.Set("value", rv->Clone());
        entry.Set("updatedAt", static_cast<double>(r_ts));
        merged_settings.Set(key, std::move(entry));
        local_patch.Set(key, rv->Clone());
        if (!session->dry_run) {
          setting_timestamps_[key] = r_ts;
          setting_hashes_[key] = base::WriteJson(*rv).value_or("");
        }
        ++s_pulled;
      } else if (lv && rv) {
        const std::string r_json = base::WriteJson(*rv).value_or("");
        if (l_json == r_json) {
          const int64_t keep_ts = std::max(l_ts, r_ts);
          base::DictValue entry;
          entry.Set("value", lv->Clone());
          entry.Set("updatedAt", static_cast<double>(keep_ts));
          merged_settings.Set(key, std::move(entry));
          if (!session->dry_run) {
            setting_timestamps_[key] = keep_ts;
            setting_hashes_[key] = l_json;
          }
        } else {
          if (last_sync_at > 0 && l_ts > last_sync_at && r_ts > last_sync_at) {
            ++s_conflicts;
          }
          if (r_ts > l_ts) {
            base::DictValue entry;
            entry.Set("value", rv->Clone());
            entry.Set("updatedAt", static_cast<double>(r_ts));
            merged_settings.Set(key, std::move(entry));
            local_patch.Set(key, rv->Clone());
            if (!session->dry_run) {
              setting_timestamps_[key] = r_ts;
              setting_hashes_[key] = r_json;
            }
            ++s_pulled;
          } else {
            base::DictValue entry;
            entry.Set("value", lv->Clone());
            entry.Set("updatedAt", static_cast<double>(l_ts));
            merged_settings.Set(key, std::move(entry));
            if (!session->dry_run) {
              setting_timestamps_[key] = l_ts;
              setting_hashes_[key] = l_json;
            }
            ++s_pushed;
          }
        }
      }
    }

    if (!session->dry_run && !local_patch.empty() && profile_) {
      base::DictValue updated =
          prefs::UpdateSettingsSnapshot(profile_->GetPrefs(), local_patch);
      if (core_) {
        core_->BroadcastEvent("settings:changed",
                              base::Value(std::move(updated)));
      }
    }
    record_stats("settings", s_pulled, s_pushed, 0, s_conflicts,
                 merged_settings.size());
    merged_entities.Set("settings", std::move(merged_settings));
  }

  // Queue SQLite mutations across workspaces, userscripts, readingProgress,
  // annotations, and clippings using a BarrierClosure.
  struct DbMutationBatch {
    base::ListValue upsert_workspaces;
    base::flat_set<std::string> del_workspaces;
    base::ListValue upsert_scripts;
    base::flat_set<std::string> del_scripts;
    base::ListValue upsert_books;
    base::flat_set<std::string> del_books;
    base::ListValue upsert_annotations;
    base::flat_set<std::string> del_annotations;
    base::ListValue upsert_clippings;
    base::flat_set<std::string> del_clippings;
  };
  DbMutationBatch batch;

  // 3. Workspaces.
  if (scope.workspaces) {
    auto m = MergeIdKeyedEntity(
        local.workspaces,
        remote_entities ? remote_entities->FindList("workspaces") : nullptr,
        remote_tombstones ? remote_tombstones->FindList("workspaces") : nullptr,
        known_ids_["workspaces"], tombstones_["workspaces"], "id", "updatedAt",
        "", last_sync_at, now_ms, false);
    batch.upsert_workspaces = std::move(m.to_upsert_locally);
    batch.del_workspaces = std::move(m.to_delete_locally);
    if (!session->dry_run) {
      known_ids_["workspaces"] = std::move(m.next_known_ids);
      tombstones_["workspaces"] = std::move(m.next_tombstones);
    }
    record_stats("workspaces", m.pulled, m.pushed, m.deleted, m.conflicts,
                 m.merged_active.size());
    merged_entities.Set("workspaces", std::move(m.merged_active));
    merged_tombstones.Set("workspaces", std::move(m.tombstones_list));
  }

  // 4. UserScripts.
  if (scope.userscripts) {
    auto m = MergeIdKeyedEntity(
        local.userscripts,
        remote_entities ? remote_entities->FindList("userscripts") : nullptr,
        remote_tombstones ? remote_tombstones->FindList("userscripts") : nullptr,
        known_ids_["userscripts"], tombstones_["userscripts"], "id",
        "updatedAt", "", last_sync_at, now_ms, false);
    session->scripts_changed =
        !m.to_upsert_locally.empty() || !m.to_delete_locally.empty();
    batch.upsert_scripts = std::move(m.to_upsert_locally);
    batch.del_scripts = std::move(m.to_delete_locally);
    if (!session->dry_run) {
      known_ids_["userscripts"] = std::move(m.next_known_ids);
      tombstones_["userscripts"] = std::move(m.next_tombstones);
    }
    record_stats("userscripts", m.pulled, m.pushed, m.deleted, m.conflicts,
                 m.merged_active.size());
    merged_entities.Set("userscripts", std::move(m.merged_active));
    merged_tombstones.Set("userscripts", std::move(m.tombstones_list));
  }

  // 5. Reading Progress.
  if (scope.reading_progress) {
    auto m = MergeIdKeyedEntity(
        local.reading_progress,
        remote_entities ? remote_entities->FindList("readingProgress") : nullptr,
        remote_tombstones ? remote_tombstones->FindList("readingProgress")
                          : nullptr,
        known_ids_["readingProgress"], tombstones_["readingProgress"], "path",
        "lastRead", "", last_sync_at, now_ms, false);
    batch.upsert_books = std::move(m.to_upsert_locally);
    batch.del_books = std::move(m.to_delete_locally);
    if (!session->dry_run) {
      known_ids_["readingProgress"] = std::move(m.next_known_ids);
      tombstones_["readingProgress"] = std::move(m.next_tombstones);
    }
    record_stats("readingProgress", m.pulled, m.pushed, m.deleted, m.conflicts,
                 m.merged_active.size());
    merged_entities.Set("readingProgress", std::move(m.merged_active));
    merged_tombstones.Set("readingProgress", std::move(m.tombstones_list));
  }

  // 6. Annotations.
  if (scope.annotations) {
    auto m = MergeIdKeyedEntity(
        local.annotations,
        remote_entities ? remote_entities->FindList("annotations") : nullptr,
        remote_tombstones ? remote_tombstones->FindList("annotations")
                          : nullptr,
        known_ids_["annotations"], tombstones_["annotations"], "id",
        "updatedAt", "createdAt", last_sync_at, now_ms, false);
    batch.upsert_annotations = std::move(m.to_upsert_locally);
    batch.del_annotations = std::move(m.to_delete_locally);
    if (!session->dry_run) {
      known_ids_["annotations"] = std::move(m.next_known_ids);
      tombstones_["annotations"] = std::move(m.next_tombstones);
    }
    record_stats("annotations", m.pulled, m.pushed, m.deleted, m.conflicts,
                 m.merged_active.size());
    merged_entities.Set("annotations", std::move(m.merged_active));
    merged_tombstones.Set("annotations", std::move(m.tombstones_list));
  }

  // 7. Clippings.
  if (scope.clippings) {
    auto m = MergeIdKeyedEntity(
        local.clippings,
        remote_entities ? remote_entities->FindList("clippings") : nullptr,
        remote_tombstones ? remote_tombstones->FindList("clippings") : nullptr,
        known_ids_["clippings"], tombstones_["clippings"], "id", "updatedAt",
        "createdAt", last_sync_at, now_ms, false);
    batch.upsert_clippings = std::move(m.to_upsert_locally);
    batch.del_clippings = std::move(m.to_delete_locally);
    if (!session->dry_run) {
      known_ids_["clippings"] = std::move(m.next_known_ids);
      tombstones_["clippings"] = std::move(m.next_tombstones);
    }
    record_stats("clippings", m.pulled, m.pushed, m.deleted, m.conflicts,
                 m.merged_active.size());
    merged_entities.Set("clippings", std::move(m.merged_active));
    merged_tombstones.Set("clippings", std::move(m.tombstones_list));
  }

  base::DictValue merged_payload;
  merged_payload.Set("format", kPayloadFormat);
  merged_payload.Set("version", kPayloadVersion);
  merged_payload.Set("updatedAt", static_cast<double>(now_ms));
  merged_payload.Set("deviceId", config_.device_id);
  merged_payload.Set("entities", std::move(merged_entities));
  merged_payload.Set("tombstones", std::move(merged_tombstones));

  std::string merged_json = base::WriteJson(merged_payload).value_or("{}");

  if (session->dry_run || !core_) {
    RunSyncStepLocalApplied(std::move(session), std::move(merged_json));
    return;
  }

  const size_t total_ops =
      batch.upsert_workspaces.size() + batch.del_workspaces.size() +
      batch.upsert_scripts.size() + batch.del_scripts.size() +
      batch.upsert_books.size() + batch.del_books.size() +
      batch.upsert_annotations.size() + batch.del_annotations.size() +
      batch.upsert_clippings.size() + batch.del_clippings.size();

  if (total_ops == 0) {
    RunSyncStepLocalApplied(std::move(session), std::move(merged_json));
    return;
  }

  base::RepeatingClosure barrier = base::BarrierClosure(
      total_ops,
      base::BindOnce(&MdrSyncService::RunSyncStepLocalApplied,
                     weak_ptr_factory_.GetWeakPtr(), std::move(session),
                     std::move(merged_json)));

  auto ignore_dict = [](base::RepeatingClosure done, base::DictValue) {
    done.Run();
  };
  auto ignore_bool = [](base::RepeatingClosure done, bool) { done.Run(); };

  for (const auto& v : batch.upsert_workspaces) {
    core_->db().AsyncCall(&MdrDatabase::SaveWorkspace)
        .WithArgs(v.GetDict().Clone())
        .Then(base::BindOnce(ignore_dict, barrier));
  }
  for (const auto& id : batch.del_workspaces) {
    core_->db().AsyncCall(&MdrDatabase::RemoveWorkspace)
        .WithArgs(id)
        .Then(base::BindOnce(ignore_bool, barrier));
  }
  for (const auto& v : batch.upsert_scripts) {
    core_->db().AsyncCall(&MdrDatabase::UpsertScript)
        .WithArgs(v.GetDict().Clone())
        .Then(base::BindOnce(ignore_dict, barrier));
  }
  for (const auto& id : batch.del_scripts) {
    core_->db().AsyncCall(&MdrDatabase::RemoveScript)
        .WithArgs(id)
        .Then(base::BindOnce(ignore_bool, barrier));
  }
  for (const auto& v : batch.upsert_books) {
    core_->db().AsyncCall(&MdrDatabase::UpsertBook)
        .WithArgs(v.GetDict().Clone())
        .Then(base::BindOnce(ignore_dict, barrier));
  }
  for (const auto& path : batch.del_books) {
    core_->db().AsyncCall(&MdrDatabase::RemoveBook)
        .WithArgs(path)
        .Then(base::BindOnce(ignore_bool, barrier));
  }
  for (const auto& v : batch.upsert_annotations) {
    core_->db().AsyncCall(&MdrDatabase::UpsertAnnotation)
        .WithArgs(v.GetDict().Clone())
        .Then(base::BindOnce(ignore_dict, barrier));
  }
  for (const auto& id : batch.del_annotations) {
    core_->db().AsyncCall(&MdrDatabase::RemoveAnnotation)
        .WithArgs(id)
        .Then(base::BindOnce(ignore_bool, barrier));
  }
  for (const auto& v : batch.upsert_clippings) {
    core_->db().AsyncCall(&MdrDatabase::AddClipping)
        .WithArgs(v.GetDict().Clone())
        .Then(base::BindOnce(ignore_dict, barrier));
  }
  for (const auto& id : batch.del_clippings) {
    core_->db().AsyncCall(&MdrDatabase::RemoveClipping)
        .WithArgs(id)
        .Then(base::BindOnce(ignore_bool, barrier));
  }
}

void MdrSyncService::RunSyncStepLocalApplied(
    std::unique_ptr<SyncSession> session,
    std::string merged_plaintext_json) {
  if (session->scripts_changed && core_ && !session->dry_run) {
    core_->RefreshRuntimeRules();
  }
  if (session->dry_run) {
    CompleteSyncSession(std::move(session), true,
                        "Dry-run completed (no remote write)");
    return;
  }

  // Avoid redundant remote writes (e.g., empty GitHub commits during periodic
  // auto-sync) when remote already holds the exact merged state.
  if (session->remote_existed && session->total_pushed == 0 &&
      session->total_deleted == 0 && session->total_conflicts == 0) {
    const std::string summary =
        session->total_pulled > 0
            ? "Synced +" + base::NumberToString(session->total_pulled) +
                  " pulled (already up to date remotely)"
            : "Already up to date (0 changes)";
    CompleteSyncSession(std::move(session), true, summary);
    return;
  }

  std::string pass = session->passphrase;
  std::string vault_id = config_.vault_id;
  std::string device_id = config_.device_id;
  std::string salt_b64 = session->vault_salt_b64;
  io_runner_->PostTaskAndReplyWithResult(
      FROM_HERE,
      base::BindOnce(
          [](std::string plain, std::string passphrase, std::string vid,
             std::string did, std::string salt) {
            auto r = MdrSyncService::EncryptEnvelope(plain, passphrase, vid,
                                                     did, salt);
            WipeString(passphrase);
            return r;
          },
          std::move(merged_plaintext_json), std::move(pass),
          std::move(vault_id), std::move(device_id), std::move(salt_b64)),
      base::BindOnce(&MdrSyncService::RunSyncStepEncryptDone,
                     weak_ptr_factory_.GetWeakPtr(), std::move(session)));
}

void MdrSyncService::RunSyncStepEncryptDone(
    std::unique_ptr<SyncSession> session,
    CryptoResult encrypt_res) {
  if (!encrypt_res.ok) {
    CompleteSyncSession(std::move(session), false, encrypt_res.error);
    return;
  }
  config_.vault_id = encrypt_res.vault_id;
  config_.vault_salt_b64 = encrypt_res.salt_b64;

  SyncSession* raw = session.get();
  PushRemoteEnvelope(
      raw->cfg, raw->secrets, encrypt_res.data, raw->remote_sha,
      base::BindOnce(&MdrSyncService::RunSyncStepPushDone,
                     weak_ptr_factory_.GetWeakPtr(), std::move(session)));
}

void MdrSyncService::RunSyncStepPushDone(std::unique_ptr<SyncSession> session,
                                         RemotePushResult push_res) {
  if (!push_res.ok) {
    CompleteSyncSession(std::move(session), false, push_res.error);
    return;
  }

  const std::string summary =
      "Synced +" + base::NumberToString(session->total_pulled) + " pulled, +" +
      base::NumberToString(session->total_pushed) + " pushed, -" +
      base::NumberToString(session->total_deleted) + " removed" +
      (session->total_conflicts > 0
           ? " (" + base::NumberToString(session->total_conflicts) +
                 " LWW conflicts)"
           : "");
  CompleteSyncSession(std::move(session), true, summary);
}

void MdrSyncService::CompleteSyncSession(std::unique_ptr<SyncSession> session,
                                         bool ok,
                                         const std::string& message) {
  sync_in_progress_ = false;
  WipeString(session->passphrase);
  WipeString(session->secrets.passphrase);
  WipeString(session->secrets.webdav_password);
  WipeString(session->secrets.github_token);
  WipeString(session->secrets.s3_secret_key);

  const int64_t duration_ms = std::max<int64_t>(0, NowMs() - session->started_at);
  if (!session->dry_run) {
    if (ok) {
      config_.last_sync_at = NowMs();
      config_.last_sync_status = "ok";
    } else {
      config_.last_sync_status = "error";
    }
    config_.last_sync_message = message;
    PersistConfig();
    if (ok) {
      PersistSyncMetadata();
    }
    AppendHistoryEntry(session->is_auto ? "auto-sync" : "sync", ok, message,
                       session->total_conflicts, session->entity_stats.Clone());
  }

  BroadcastState();

  if (session->callback) {
    base::DictValue res;
    res.Set("ok", ok);
    res.Set("dryRun", session->dry_run);
    res.Set("message", message);
    if (!ok) {
      res.Set("error", message);
    }
    res.Set("durationMs", static_cast<int>(duration_ms));
    res.Set("pulled", session->total_pulled);
    res.Set("pushed", session->total_pushed);
    res.Set("deleted", session->total_deleted);
    res.Set("conflicts", session->total_conflicts);
    res.Set("entities", std::move(session->entity_stats));
    res.Set("status", BuildStatusDict());
    std::move(session->callback).Run(std::move(res));
  }
}

// ── Recovery Backup Export & Import ─────────────────────────────────────────

void MdrSyncService::ExportBackup(base::DictValue params,
                                  DictCallback callback) {
  EnsureInitialized(base::BindOnce(
      [](base::WeakPtr<MdrSyncService> self, base::DictValue p,
         DictCallback cb) {
        if (!self) {
          return;
        }
        const bool encrypted = FindBool(p, "encrypted", true);
        const std::string pass =
            encrypted ? self->GetActivePassphrase(FindStr(p, "passphrase"))
                      : std::string();
        if (encrypted && pass.empty()) {
          base::DictValue out;
          out.Set("ok", false);
          out.Set("error",
                  "Enter or unlock your master passphrase to export an "
                  "encrypted recovery backup");
          std::move(cb).Run(std::move(out));
          return;
        }
        SyncEntitiesConfig all_scope;
        self->CollectLocalSnapshot(
            all_scope,
            base::BindOnce(&MdrSyncService::OnExportBackupSnapshotCollected,
                           self->weak_ptr_factory_.GetWeakPtr(), encrypted,
                           pass, FindStr(p, "filePath"), std::move(cb)));
      },
      weak_ptr_factory_.GetWeakPtr(), std::move(params), std::move(callback)));
}

void MdrSyncService::OnExportBackupSnapshotCollected(
    bool encrypted,
    std::string passphrase,
    std::string file_path,
    DictCallback callback,
    LocalSnapshot snapshot) {
  const int64_t now_ms = NowMs();
  base::DictValue entities;
  base::DictValue counts;

  counts.Set("bookmarks", static_cast<int>(snapshot.bookmarks.size()));
  entities.Set("bookmarks", std::move(snapshot.bookmarks));

  base::DictValue settings_wrapped;
  for (const auto [k, v] : snapshot.settings) {
    base::DictValue entry;
    entry.Set("value", v.Clone());
    entry.Set("updatedAt", static_cast<double>(now_ms));
    settings_wrapped.Set(k, std::move(entry));
  }
  counts.Set("settings", static_cast<int>(settings_wrapped.size()));
  entities.Set("settings", std::move(settings_wrapped));

  counts.Set("workspaces", static_cast<int>(snapshot.workspaces.size()));
  entities.Set("workspaces", std::move(snapshot.workspaces));

  counts.Set("userscripts", static_cast<int>(snapshot.userscripts.size()));
  entities.Set("userscripts", std::move(snapshot.userscripts));

  counts.Set("readingProgress",
             static_cast<int>(snapshot.reading_progress.size()));
  entities.Set("readingProgress", std::move(snapshot.reading_progress));

  counts.Set("annotations", static_cast<int>(snapshot.annotations.size()));
  entities.Set("annotations", std::move(snapshot.annotations));

  counts.Set("clippings", static_cast<int>(snapshot.clippings.size()));
  entities.Set("clippings", std::move(snapshot.clippings));

  base::DictValue payload;
  payload.Set("format", kPayloadFormat);
  payload.Set("version", kPayloadVersion);
  payload.Set("exportedAt", static_cast<double>(now_ms));
  payload.Set("deviceId", config_.device_id);
  payload.Set("entities", std::move(entities));

  const std::string plaintext =
      base::WriteJsonWithOptions(payload, base::OPTIONS_PRETTY_PRINT)
          .value_or("{}");
  const std::string filename =
      "mdr-recovery-backup-" + base::NumberToString(now_ms) +
      (encrypted ? ".enc.json" : ".json");

  io_runner_->PostTaskAndReplyWithResult(
      FROM_HERE,
      base::BindOnce(
          [](bool enc, std::string plain, std::string pass, std::string vid,
             std::string did, std::string salt, std::string out_path) {
            base::DictValue r;
            std::string final_content;
            if (enc) {
              auto c = MdrSyncService::EncryptEnvelope(plain, pass, vid, did,
                                                       salt);
              WipeString(pass);
              if (!c.ok) {
                r.Set("ok", false);
                r.Set("error", c.error);
                return r;
              }
              final_content = std::move(c.data);
            } else {
              WipeString(pass);
              final_content = std::move(plain);
            }
            if (!out_path.empty()) {
              auto [ok, err] = WriteFileAtomicallyBlocking(
                  base::FilePath::FromUTF8Unsafe(out_path), final_content);
              if (!ok) {
                r.Set("ok", false);
                r.Set("error", err);
                return r;
              }
              r.Set("savedPath", out_path);
            }
            r.Set("ok", true);
            r.Set("content", std::move(final_content));
            return r;
          },
          encrypted, plaintext, std::move(passphrase), config_.vault_id,
          config_.device_id, config_.vault_salt_b64, std::move(file_path)),
      base::BindOnce(
          [](bool enc, std::string fname, base::DictValue entity_counts,
             DictCallback cb, base::DictValue res) {
            res.Set("encrypted", enc);
            res.Set("filename", std::move(fname));
            res.Set("entityCounts", std::move(entity_counts));
            std::move(cb).Run(std::move(res));
          },
          encrypted, filename, std::move(counts), std::move(callback)));
}

void MdrSyncService::ImportBackup(base::DictValue params,
                                  DictCallback callback) {
  EnsureInitialized(base::BindOnce(
      [](base::WeakPtr<MdrSyncService> self, base::DictValue p,
         DictCallback cb) {
        if (!self) {
          return;
        }
        const std::string content = FindStr(p, "content");
        const std::string file_path = FindStr(p, "filePath");
        const std::string pass =
            self->GetActivePassphrase(FindStr(p, "passphrase"));
        const bool replace_mode =
            base::ToLowerASCII(FindStr(p, "mode", "merge")) == "replace";

        if (!content.empty()) {
          self->OnImportBackupLoaded(content, pass, replace_mode, std::move(cb));
          return;
        }
        if (file_path.empty()) {
          base::DictValue out;
          out.Set("ok", false);
          out.Set("error", "Provide backup JSON content or filePath");
          std::move(cb).Run(std::move(out));
          return;
        }
        self->io_runner_->PostTaskAndReplyWithResult(
            FROM_HERE,
            base::BindOnce(
                [](base::FilePath fp) {
                  return ReadFileBlocking(fp, nullptr);
                },
                base::FilePath::FromUTF8Unsafe(file_path)),
            base::BindOnce(
                [](base::WeakPtr<MdrSyncService> s, std::string passphrase,
                   bool replace, DictCallback done,
                   std::pair<bool, std::string> rd) {
                  if (!s) {
                    return;
                  }
                  if (!rd.first) {
                    base::DictValue out;
                    out.Set("ok", false);
                    out.Set("error", rd.second);
                    std::move(done).Run(std::move(out));
                    return;
                  }
                  s->OnImportBackupLoaded(std::move(rd.second),
                                          std::move(passphrase), replace,
                                          std::move(done));
                },
                self->weak_ptr_factory_.GetWeakPtr(), pass, replace_mode,
                std::move(cb)));
      },
      weak_ptr_factory_.GetWeakPtr(), std::move(params), std::move(callback)));
}

void MdrSyncService::OnImportBackupLoaded(std::string content,
                                          std::string passphrase,
                                          bool replace_mode,
                                          DictCallback callback) {
  auto parsed =
      base::JSONReader::ReadDict(content, base::JSON_PARSE_CHROMIUM_EXTENSIONS);
  if (!parsed.has_value()) {
    base::DictValue out;
    out.Set("ok", false);
    out.Set("error", "Backup file is not valid JSON");
    std::move(callback).Run(std::move(out));
    return;
  }

  const std::string fmt = FindStr(*parsed, "format");
  if (fmt == kPayloadFormat) {
    OnImportBackupDecrypted(replace_mode, std::move(callback),
                            std::move(*parsed));
    return;
  }
  if (fmt == kEnvelopeFormat) {
    if (passphrase.empty()) {
      base::DictValue out;
      out.Set("ok", false);
      out.Set("error",
              "Encrypted backup requires your E2EE master passphrase");
      std::move(callback).Run(std::move(out));
      return;
    }
    io_runner_->PostTaskAndReplyWithResult(
        FROM_HERE,
        base::BindOnce(
            [](std::string env, std::string pass) {
              auto r = MdrSyncService::DecryptEnvelope(env, pass);
              WipeString(pass);
              return r;
            },
            std::move(content), std::move(passphrase)),
        base::BindOnce(
            [](base::WeakPtr<MdrSyncService> self, bool replace,
               DictCallback done, CryptoResult dec) {
              if (!self) {
                return;
              }
              if (!dec.ok) {
                base::DictValue out;
                out.Set("ok", false);
                out.Set("error", dec.error);
                std::move(done).Run(std::move(out));
                return;
              }
              auto payload = base::JSONReader::ReadDict(
                  dec.data, base::JSON_PARSE_CHROMIUM_EXTENSIONS);
              if (!payload.has_value() ||
                  FindStr(*payload, "format") != kPayloadFormat) {
                base::DictValue out;
                out.Set("ok", false);
                out.Set("error", "Decrypted backup payload is invalid");
                std::move(done).Run(std::move(out));
                return;
              }
              self->OnImportBackupDecrypted(replace, std::move(done),
                                            std::move(*payload));
            },
            weak_ptr_factory_.GetWeakPtr(), replace_mode, std::move(callback)));
    return;
  }

  base::DictValue out;
  out.Set("ok", false);
  out.Set("error", "Unrecognized backup format (expected mdr-byos-e2ee or "
                   "mdr-sync-payload)");
  std::move(callback).Run(std::move(out));
}

void MdrSyncService::OnImportBackupDecrypted(bool replace_mode,
                                             DictCallback callback,
                                             base::DictValue remote_payload) {
  SyncEntitiesConfig all_scope;
  CollectLocalSnapshot(
      all_scope,
      base::BindOnce(
          [](base::WeakPtr<MdrSyncService> self, bool replace,
             base::DictValue payload, DictCallback cb, LocalSnapshot local) {
            if (!self) {
              return;
            }
            const int64_t now_ms = NowMs();
            const base::DictValue* entities = payload.FindDict("entities");
            if (!entities) {
              base::DictValue out;
              out.Set("ok", false);
              out.Set("error", "Backup payload has no entities section");
              std::move(cb).Run(std::move(out));
              return;
            }

            base::DictValue merged_counts;
            int total_conflicts = 0;

            if (const base::ListValue* bm = entities->FindList("bookmarks")) {
              auto m = MergeIdKeyedEntity(
                  local.bookmarks, bm, nullptr, self->known_ids_["bookmarks"],
                  {}, "id", "updatedAt", "createdAt", self->config_.last_sync_at,
                  now_ms, replace);
              int up = 0;
              int rem = 0;
              self->ApplyBookmarksDelta(m.to_upsert_locally,
                                        m.to_delete_locally, &up, &rem);
              merged_counts.Set("bookmarks", up);
              total_conflicts += m.conflicts;
            }

            if (const base::DictValue* st = entities->FindDict("settings")) {
              base::DictValue patch;
              for (const auto [k, v] : *st) {
                if (const base::DictValue* entry = v.GetIfDict();
                    entry && entry->Find("value")) {
                  patch.Set(k, entry->Find("value")->Clone());
                } else {
                  patch.Set(k, v.Clone());
                }
              }
              if (!patch.empty() && self->profile_) {
                base::DictValue updated = prefs::UpdateSettingsSnapshot(
                    self->profile_->GetPrefs(), patch);
                if (self->core_) {
                  self->core_->BroadcastEvent("settings:changed",
                                              base::Value(std::move(updated)));
                }
              }
              merged_counts.Set("settings", static_cast<int>(patch.size()));
            }

            if (!self->core_) {
              base::DictValue out;
              out.Set("ok", true);
              out.Set("mergedCounts", std::move(merged_counts));
              out.Set("conflicts", total_conflicts);
              std::move(cb).Run(std::move(out));
              return;
            }

            auto m_ws = MergeIdKeyedEntity(
                local.workspaces, entities->FindList("workspaces"), nullptr,
                self->known_ids_["workspaces"], {}, "id", "updatedAt", "",
                self->config_.last_sync_at, now_ms, replace);
            auto m_sc = MergeIdKeyedEntity(
                local.userscripts, entities->FindList("userscripts"), nullptr,
                self->known_ids_["userscripts"], {}, "id", "updatedAt", "",
                self->config_.last_sync_at, now_ms, replace);
            auto m_bk = MergeIdKeyedEntity(
                local.reading_progress, entities->FindList("readingProgress"),
                nullptr, self->known_ids_["readingProgress"], {}, "path",
                "lastRead", "", self->config_.last_sync_at, now_ms, replace);
            auto m_an = MergeIdKeyedEntity(
                local.annotations, entities->FindList("annotations"), nullptr,
                self->known_ids_["annotations"], {}, "id", "updatedAt",
                "createdAt", self->config_.last_sync_at, now_ms, replace);
            auto m_cl = MergeIdKeyedEntity(
                local.clippings, entities->FindList("clippings"), nullptr,
                self->known_ids_["clippings"], {}, "id", "updatedAt",
                "createdAt", self->config_.last_sync_at, now_ms, replace);

            merged_counts.Set("workspaces",
                              static_cast<int>(m_ws.to_upsert_locally.size()));
            merged_counts.Set("userscripts",
                              static_cast<int>(m_sc.to_upsert_locally.size()));
            merged_counts.Set("readingProgress",
                              static_cast<int>(m_bk.to_upsert_locally.size()));
            merged_counts.Set("annotations",
                              static_cast<int>(m_an.to_upsert_locally.size()));
            merged_counts.Set("clippings",
                              static_cast<int>(m_cl.to_upsert_locally.size()));
            total_conflicts += m_ws.conflicts + m_sc.conflicts + m_bk.conflicts +
                               m_an.conflicts + m_cl.conflicts;

            const bool scripts_changed = !m_sc.to_upsert_locally.empty() ||
                                         !m_sc.to_delete_locally.empty();
            const size_t total_ops =
                m_ws.to_upsert_locally.size() + m_ws.to_delete_locally.size() +
                m_sc.to_upsert_locally.size() + m_sc.to_delete_locally.size() +
                m_bk.to_upsert_locally.size() + m_bk.to_delete_locally.size() +
                m_an.to_upsert_locally.size() + m_an.to_delete_locally.size() +
                m_cl.to_upsert_locally.size() + m_cl.to_delete_locally.size();

            auto finish = base::BindOnce(
                [](base::WeakPtr<MdrSyncService> s, bool refresh_scripts,
                   base::DictValue counts, int conflicts, DictCallback done) {
                  if (!s) {
                    return;
                  }
                  if (refresh_scripts && s->core_) {
                    s->core_->RefreshRuntimeRules();
                  }
                  s->AppendHistoryEntry("backup-import", true,
                                        "Imported recovery backup", conflicts,
                                        counts.Clone());
                  s->BroadcastState();
                  base::DictValue out;
                  out.Set("ok", true);
                  out.Set("mergedCounts", std::move(counts));
                  out.Set("conflicts", conflicts);
                  std::move(done).Run(std::move(out));
                },
                self->weak_ptr_factory_.GetWeakPtr(), scripts_changed,
                std::move(merged_counts), total_conflicts, std::move(cb));

            if (total_ops == 0) {
              std::move(finish).Run();
              return;
            }
            base::RepeatingClosure barrier =
                base::BarrierClosure(total_ops, std::move(finish));
            auto ig_d = [](base::RepeatingClosure d, base::DictValue) {
              d.Run();
            };
            auto ig_b = [](base::RepeatingClosure d, bool) { d.Run(); };

            for (const auto& v : m_ws.to_upsert_locally) {
              self->core_->db().AsyncCall(&MdrDatabase::SaveWorkspace)
                  .WithArgs(v.GetDict().Clone())
                  .Then(base::BindOnce(ig_d, barrier));
            }
            for (const auto& id : m_ws.to_delete_locally) {
              self->core_->db().AsyncCall(&MdrDatabase::RemoveWorkspace)
                  .WithArgs(id)
                  .Then(base::BindOnce(ig_b, barrier));
            }
            for (const auto& v : m_sc.to_upsert_locally) {
              self->core_->db().AsyncCall(&MdrDatabase::UpsertScript)
                  .WithArgs(v.GetDict().Clone())
                  .Then(base::BindOnce(ig_d, barrier));
            }
            for (const auto& id : m_sc.to_delete_locally) {
              self->core_->db().AsyncCall(&MdrDatabase::RemoveScript)
                  .WithArgs(id)
                  .Then(base::BindOnce(ig_b, barrier));
            }
            for (const auto& v : m_bk.to_upsert_locally) {
              self->core_->db().AsyncCall(&MdrDatabase::UpsertBook)
                  .WithArgs(v.GetDict().Clone())
                  .Then(base::BindOnce(ig_d, barrier));
            }
            for (const auto& path : m_bk.to_delete_locally) {
              self->core_->db().AsyncCall(&MdrDatabase::RemoveBook)
                  .WithArgs(path)
                  .Then(base::BindOnce(ig_b, barrier));
            }
            for (const auto& v : m_an.to_upsert_locally) {
              self->core_->db().AsyncCall(&MdrDatabase::UpsertAnnotation)
                  .WithArgs(v.GetDict().Clone())
                  .Then(base::BindOnce(ig_d, barrier));
            }
            for (const auto& id : m_an.to_delete_locally) {
              self->core_->db().AsyncCall(&MdrDatabase::RemoveAnnotation)
                  .WithArgs(id)
                  .Then(base::BindOnce(ig_b, barrier));
            }
            for (const auto& v : m_cl.to_upsert_locally) {
              self->core_->db().AsyncCall(&MdrDatabase::AddClipping)
                  .WithArgs(v.GetDict().Clone())
                  .Then(base::BindOnce(ig_d, barrier));
            }
            for (const auto& id : m_cl.to_delete_locally) {
              self->core_->db().AsyncCall(&MdrDatabase::RemoveClipping)
                  .WithArgs(id)
                  .Then(base::BindOnce(ig_b, barrier));
            }
          },
          weak_ptr_factory_.GetWeakPtr(), replace_mode,
          std::move(remote_payload), std::move(callback)));
}

// ── Markdown Vault Bidirectional Sync ───────────────────────────────────────

void MdrSyncService::SyncMarkdownVault(base::DictValue params,
                                       DictCallback callback) {
  EnsureInitialized(base::BindOnce(
      [](base::WeakPtr<MdrSyncService> self, base::DictValue p,
         DictCallback cb) {
        if (!self) {
          return;
        }
        std::string vault_path = FindStr(p, "vaultPath");
        if (vault_path.empty()) {
          vault_path = self->config_.markdown_vault_path;
        } else {
          self->config_.markdown_vault_path = vault_path;
          self->PersistConfig();
        }
        if (vault_path.empty()) {
          base::DictValue out;
          out.Set("ok", false);
          out.Set("error", "Choose a local Markdown vault directory first");
          std::move(cb).Run(std::move(out));
          return;
        }
        std::string direction =
            base::ToLowerASCII(FindStr(p, "direction", "bidirectional"));
        if (direction != "bidirectional" && direction != "export" &&
            direction != "import") {
          direction = "bidirectional";
        }
        if (!self->core_) {
          base::DictValue out;
          out.Set("ok", false);
          out.Set("error", "Database unavailable");
          std::move(cb).Run(std::move(out));
          return;
        }

        auto lists =
            std::make_shared<std::pair<base::ListValue, base::ListValue>>();
        base::RepeatingClosure barrier = base::BarrierClosure(
            2, base::BindOnce(
                   [](base::WeakPtr<MdrSyncService> s, std::string vp,
                      std::string dir, DictCallback done,
                      std::shared_ptr<std::pair<base::ListValue, base::ListValue>>
                          data) {
                     if (s) {
                       s->OnVaultDbLoaded(std::move(vp), std::move(dir),
                                          std::move(done),
                                          std::move(data->first),
                                          std::move(data->second));
                     }
                   },
                   self->weak_ptr_factory_.GetWeakPtr(), vault_path, direction,
                   std::move(cb), lists));

        self->core_->db().AsyncCall(&MdrDatabase::ListAnnotations)
            .WithArgs(std::string())
            .Then(base::BindOnce(
                [](std::shared_ptr<std::pair<base::ListValue, base::ListValue>>
                       data,
                   base::RepeatingClosure done, base::ListValue list) {
                  data->first = std::move(list);
                  done.Run();
                },
                lists, barrier));
        self->core_->db().AsyncCall(&MdrDatabase::ListClippings)
            .Then(base::BindOnce(
                [](std::shared_ptr<std::pair<base::ListValue, base::ListValue>>
                       data,
                   base::RepeatingClosure done, base::ListValue list) {
                  data->second = std::move(list);
                  done.Run();
                },
                lists, barrier));
      },
      weak_ptr_factory_.GetWeakPtr(), std::move(params), std::move(callback)));
}

void MdrSyncService::OnVaultDbLoaded(std::string vault_path,
                                     std::string direction,
                                     DictCallback callback,
                                     base::ListValue annotations,
                                     base::ListValue clippings) {
  base::FilePath dir = base::FilePath::FromUTF8Unsafe(vault_path);
  io_runner_->PostTaskAndReplyWithResult(
      FROM_HERE,
      base::BindOnce(&RunMarkdownVaultDiskSyncBlocking, std::move(dir),
                     std::move(direction), std::move(annotations),
                     std::move(clippings)),
      base::BindOnce(&MdrSyncService::OnVaultDiskMerged,
                     weak_ptr_factory_.GetWeakPtr(), std::move(vault_path),
                     std::move(callback)));
}

void MdrSyncService::OnVaultDiskMerged(std::string vault_path,
                                       DictCallback callback,
                                       base::DictValue result) {
  if (!FindBool(result, "ok", false)) {
    std::move(callback).Run(std::move(result));
    return;
  }

  base::ListValue import_ann;
  if (auto v = result.Extract("_importAnnotations"); v && v->is_list()) {
    import_ann = std::move(v->GetList());
  }
  base::ListValue import_clip;
  if (auto v = result.Extract("_importClippings"); v && v->is_list()) {
    import_clip = std::move(v->GetList());
  }

  auto finish = base::BindOnce(
      [](base::WeakPtr<MdrSyncService> self, base::DictValue res,
         DictCallback cb) {
        if (!self) {
          return;
        }
        self->config_.last_vault_sync_at = NowMs();
        self->PersistConfig();
        const std::string summary =
            "Markdown Vault: exported " +
            base::NumberToString(res.FindInt("exportedAnnotations").value_or(0) +
                                 res.FindInt("exportedClippings").value_or(0)) +
            ", imported " +
            base::NumberToString(res.FindInt("importedAnnotations").value_or(0) +
                                 res.FindInt("importedClippings").value_or(0));
        self->AppendHistoryEntry("vault", true, summary, 0, res.Clone());
        self->BroadcastState();
        std::move(cb).Run(std::move(res));
      },
      weak_ptr_factory_.GetWeakPtr(), std::move(result), std::move(callback));

  const size_t total_imports = import_ann.size() + import_clip.size();
  if (total_imports == 0 || !core_) {
    std::move(finish).Run();
    return;
  }

  base::RepeatingClosure barrier =
      base::BarrierClosure(total_imports, std::move(finish));
  auto ig_d = [](base::RepeatingClosure d, base::DictValue) { d.Run(); };
  for (const auto& v : import_ann) {
    core_->db().AsyncCall(&MdrDatabase::UpsertAnnotation)
        .WithArgs(v.GetDict().Clone())
        .Then(base::BindOnce(ig_d, barrier));
  }
  for (const auto& v : import_clip) {
    core_->db().AsyncCall(&MdrDatabase::AddClipping)
        .WithArgs(v.GetDict().Clone())
        .Then(base::BindOnce(ig_d, barrier));
  }
}

// ── Ephemeral LAN QR Handoff ────────────────────────────────────────────────

void MdrSyncService::StartLanHandoff(base::DictValue params,
                                     DictCallback callback) {
  EnsureInitialized(base::BindOnce(
      [](base::WeakPtr<MdrSyncService> self, base::DictValue p,
         DictCallback cb) {
        if (!self) {
          return;
        }
        std::string target_url = FindStr(p, "url");
        std::string title = FindStr(p, "title");
        std::string content = FindStr(p, "content");
        const int ttl_seconds = std::clamp(
            static_cast<int>(
                FindInt64(p, "ttlSeconds", kDefaultHandoffTtlSeconds)),
            kMinHandoffTtlSeconds, kMaxHandoffTtlSeconds);
        const bool loopback_only = FindBool(p, "loopbackOnly", false);

        // If caller omitted URL/content, automatically pull the active HTTP(S)
        // tab from the current profile window for one-click handoff.
        if (target_url.empty() && content.empty() && self->profile_) {
          if (ProfileBrowserCollection* col =
                  ProfileBrowserCollection::GetForProfile(self->profile_)) {
            col->ForEach(
                [&](BrowserWindowInterface* browser) {
                  TabStripModel* model =
                      browser ? browser->GetTabStripModel() : nullptr;
                  if (!model) {
                    return true;
                  }
                  if (content::WebContents* wc = model->GetActiveWebContents()) {
                    const GURL& u = wc->GetLastCommittedURL();
                    if (u.is_valid() && u.SchemeIsHTTPOrHTTPS()) {
                      target_url = u.spec();
                      if (title.empty()) {
                        title = base::UTF16ToUTF8(wc->GetTitle());
                      }
                      return false;
                    }
                  }
                  return true;
                },
                BrowserCollection::Order::kActivation);
          }
        }

        if (target_url.empty() && content.empty()) {
          base::DictValue out;
          out.Set("ok", false);
          out.Set("active", false);
          out.Set("error",
                  "Provide a URL or reader text excerpt for LAN QR Handoff");
          std::move(cb).Run(std::move(out));
          return;
        }

        self->io_runner_->PostTaskAndReplyWithResult(
            FROM_HERE, base::BindOnce(&DiscoverLanIpsBlocking, loopback_only),
            base::BindOnce(&MdrSyncService::OnLanInterfacesDiscovered,
                           self->weak_ptr_factory_.GetWeakPtr(),
                           std::move(target_url), std::move(title),
                           std::move(content), ttl_seconds, loopback_only,
                           std::move(cb)));
      },
      weak_ptr_factory_.GetWeakPtr(), std::move(params), std::move(callback)));
}

void MdrSyncService::OnLanInterfacesDiscovered(
    std::string target_url,
    std::string title,
    std::string content,
    int ttl_seconds,
    bool loopback_only,
    DictCallback callback,
    std::vector<std::string> candidate_ips) {
  if (shutdown_) {
    return;
  }

  std::array<uint8_t, 16> raw_token{};
  RAND_bytes(raw_token.data(), raw_token.size());
  const std::string token = base::HexEncodeLower(raw_token);
  const std::string expected_path = "/handoff/" + token;
  const std::string html =
      BuildLanHandoffHtml(target_url, title, content, ttl_seconds);

  if (!lan_server_) {
    lan_server_ = base::SequenceBound<LanHandoffServer>(
        content::GetIOThreadTaskRunner({}));
  }

  lan_server_.AsyncCall(&LanHandoffServer::Start)
      .WithArgs(loopback_only, expected_path, html)
      .Then(base::BindOnce(
          [](base::WeakPtr<MdrSyncService> self, std::string url,
             std::string ttl_title, std::string tok, int ttl_sec,
             std::vector<std::string> ips, DictCallback cb,
             std::pair<uint16_t, std::string> started) {
            if (self) {
              self->OnLanServerStarted(std::move(url), std::move(ttl_title),
                                       std::move(tok), ttl_sec, std::move(ips),
                                       std::move(cb), started.first,
                                       std::move(started.second));
            }
          },
          weak_ptr_factory_.GetWeakPtr(), std::move(target_url),
          std::move(title), token, ttl_seconds, std::move(candidate_ips),
          std::move(callback)));
}

void MdrSyncService::OnLanServerStarted(std::string target_url,
                                        std::string title,
                                        std::string token,
                                        int ttl_seconds,
                                        std::vector<std::string> candidate_ips,
                                        DictCallback callback,
                                        uint16_t bound_port,
                                        std::string error) {
  if (!error.empty() || bound_port == 0) {
    StopLanHandoffInternal();
    base::DictValue out = BuildLanHandoffStatusDict();
    out.Set("ok", false);
    out.Set("error", error.empty() ? "Failed to start LAN handoff server"
                                   : error);
    std::move(callback).Run(std::move(out));
    return;
  }

  lan_active_ = true;
  lan_port_ = bound_port;
  lan_token_ = std::move(token);
  lan_candidate_ips_ = std::move(candidate_ips);
  lan_primary_ip_ =
      lan_candidate_ips_.empty() ? "127.0.0.1" : lan_candidate_ips_.front();
  lan_title_ = std::move(title);
  lan_target_url_ = std::move(target_url);
  lan_expires_at_ms_ = NowMs() + static_cast<int64_t>(ttl_seconds) * 1000LL;

  lan_expiry_timer_.Start(FROM_HERE, base::Seconds(ttl_seconds),
                          base::BindOnce(&MdrSyncService::OnLanHandoffExpired,
                                         weak_ptr_factory_.GetWeakPtr()));

  BroadcastHandoffState();
  base::DictValue out = BuildLanHandoffStatusDict();
  out.Set("ok", true);
  std::move(callback).Run(std::move(out));
}

void MdrSyncService::OnLanHandoffExpired() {
  StopLanHandoffInternal();
  BroadcastHandoffState();
}

void MdrSyncService::StopLanHandoffInternal() {
  lan_expiry_timer_.Stop();
  if (lan_server_) {
    lan_server_.AsyncCall(&LanHandoffServer::Stop);
  }
  lan_active_ = false;
  lan_port_ = 0;
  lan_token_.clear();
  lan_expires_at_ms_ = 0;
}

void MdrSyncService::StopLanHandoff(DictCallback callback) {
  EnsureInitialized(base::BindOnce(
      [](base::WeakPtr<MdrSyncService> self, DictCallback cb) {
        if (!self) {
          return;
        }
        self->StopLanHandoffInternal();
        self->BroadcastHandoffState();
        base::DictValue out = self->BuildLanHandoffStatusDict();
        out.Set("ok", true);
        std::move(cb).Run(std::move(out));
      },
      weak_ptr_factory_.GetWeakPtr(), std::move(callback)));
}

void MdrSyncService::GetLanHandoffStatus(DictCallback callback) {
  EnsureInitialized(base::BindOnce(
      [](base::WeakPtr<MdrSyncService> self, DictCallback cb) {
        if (!self) {
          return;
        }
        base::DictValue out = self->BuildLanHandoffStatusDict();
        out.Set("ok", true);
        std::move(cb).Run(std::move(out));
      },
      weak_ptr_factory_.GetWeakPtr(), std::move(callback)));
}

}  // namespace mdr
