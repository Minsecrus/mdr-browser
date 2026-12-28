// Copyright 2026 MDR Browser Authors
// SPDX-License-Identifier: MIT
// See the LICENSE file at the root of the MDR Browser repository.

#ifndef CHROME_COMMON_MDR_MDR_FILE_EXTENSIONS_H_
#define CHROME_COMMON_MDR_MDR_FILE_EXTENSIONS_H_

#include <string>
#include <string_view>

namespace base {
class FilePath;
}

namespace mdr {

// Extracts a normalized lowercase extension without leading dot from |path|
// (handles compound extensions like ".tar.gz" -> "tar.gz").
std::string ExtractNormalizedExtension(const base::FilePath& path);

// Extracts a normalized lowercase extension without leading dot from a URL path
// segment (e.g. "/docs/paper.tar.gz" -> "tar.gz").
std::string ExtractNormalizedExtensionFromPath(std::string_view url_path);

// Returns true if a local file:// navigation with this normalized extension
// (without leading dot) should be intercepted and opened in mdr://reader.
// Note: PDF is intentionally left to Chromium's native PDFium viewer unless
// explicitly opened inside mdr://reader.
bool IsMdrLocalInterceptExtension(std::string_view normalized_ext);

// Returns true for saved web pages (.mht, .mhtml). Chromium shows local ones
// itself and downloads the rest, so they never go to mdr://reader.
bool IsWebArchiveExtension(std::string_view normalized_ext);

// Returns true if an online download/navigation response with this extension
// should be previewed in mdr://reader instead of directly polluting Downloads.
bool IsMdrOnlinePreviewExtension(std::string_view normalized_ext);

// Returns true if an HTTP Content-Type MIME string maps to a format previewable
// in mdr://reader when the server marks it as attachment or non-renderable.
bool IsMdrOnlinePreviewMimeType(std::string_view mime_type);

// Classifies an extension into a canonical reader engine group ("epub",
// "markdown", "notebook", "table", "sqlite", "parquet", "archive", "pcap",
// "binary", "ml", "office", "subtitle", "diff", "image", "font", "media3d",
// "music", "text", etc.).
std::string_view ClassifyMdrFormat(std::string_view normalized_ext);

// Returns a standards-compliant MIME type for serving WebUI assets or local
// files via MdrAssetsDataSource / MdrFileURLLoaderFactory.
std::string_view GetMimeTypeForExtension(std::string_view normalized_ext);

}  // namespace mdr

#endif  // CHROME_COMMON_MDR_MDR_FILE_EXTENSIONS_H_
