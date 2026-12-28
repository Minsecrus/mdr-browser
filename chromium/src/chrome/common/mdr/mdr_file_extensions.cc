// Copyright 2026 MDR Browser Authors
// SPDX-License-Identifier: MIT
// See the LICENSE file at the root of the MDR Browser repository.

#include "chrome/common/mdr/mdr_file_extensions.h"

#include "base/containers/fixed_flat_map.h"
#include "base/containers/fixed_flat_set.h"
#include "base/files/file_path.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"

namespace mdr {

namespace {

constexpr auto kLocalInterceptExtensions =
    base::MakeFixedFlatSet<std::string_view>({
        // E-books & long-form documents
        "epub", "mobi", "azw3", "txt", "cbz", "md", "mdx", "djvu", "tex", "bib",
        // Notebooks, structured & scientific raster/array data
        "ipynb", "csv", "tsv", "json", "jsonl", "sqlite", "sqlite3", "db",
        "parquet", "arrow", "feather", "yaml", "yml", "toml",
        "nc", "nc4", "cdf", "h5", "hdf5", "he5", "tif", "tiff", "geotiff",
        "gtiff",
        // Archives
        "zip", "tar", "tar.gz", "tgz", "gz",
        // Systems, networking, binary & ML artifacts
        "pcap", "pcapng", "har", "elf", "wasm", "vcd", "onnx", "safetensors",
        "gguf", "proto", "graphql", "gql",
        // Office & email
        "docx", "xlsx", "pptx", "odp", "eml", "msg",
        // Subtitles, diffs & logs
        "srt", "vtt", "ass", "diff", "patch", "log",
        // Specialized graphics, fonts, 3D & music
        "psd", "heic", "dds", "tga", "ttf", "otf", "woff", "woff2", "glb",
        "gltf", "stl", "mid", "midi", "musicxml", "mxl",
    });

constexpr auto kOnlinePreviewExtensions =
    base::MakeFixedFlatSet<std::string_view>({
        "epub", "mobi", "azw3", "cbz", "md", "mdx", "ipynb", "csv", "tsv",
        "jsonl", "sqlite", "sqlite3", "parquet", "arrow", "feather",
        "nc", "nc4", "cdf", "h5", "hdf5", "he5", "tif", "tiff", "geotiff",
        "gtiff", "djvu",
        "tex", "bib", "pcap", "pcapng", "har", "vcd", "onnx", "safetensors",
        "gguf", "proto", "graphql", "docx", "xlsx", "pptx", "odp", "eml", "msg",
        "srt", "vtt", "ass", "diff", "patch", "psd", "heic", "dds", "tga",
        "glb", "stl", "mid", "musicxml",
    });

constexpr auto kOnlinePreviewMimeTypes =
    base::MakeFixedFlatSet<std::string_view>({
        "application/epub+zip",
        "application/x-mobipocket-ebook",
        "application/vnd.amazon.ebook",
        "application/vnd.comicbook+zip",
        "text/markdown",
        "text/x-markdown",
        "application/x-ipynb+json",
        "text/csv",
        "text/tab-separated-values",
        "application/x-sqlite3",
        "application/vnd.sqlite3",
        "application/vnd.apache.parquet",
        "application/vnd.apache.arrow.file",
        "application/x-netcdf",
        "application/netcdf",
        "application/x-hdf",
        "application/x-hdf5",
        "application/hdf5",
        "image/tiff",
        "image/geotiff",
        "image/vnd.djvu",
        "application/x-tex",
        "application/vnd.tcpdump.pcap",
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "application/vnd.oasis.opendocument.presentation",
        "message/rfc822",
        "text/x-diff",
        "text/x-patch",
        "model/gltf-binary",
        "model/stl",
        "audio/midi",
        "application/vnd.recordare.musicxml+xml",
    });

constexpr auto kFormatMap =
    base::MakeFixedFlatMap<std::string_view, std::string_view>({
        {"epub", "epub"},         {"mobi", "mobi"},
        {"azw3", "azw3"},         {"cbz", "cbz"},
        {"pdf", "pdf"},           {"djvu", "djvu"},
        {"md", "markdown"},       {"mdx", "markdown"},
        {"tex", "latex"},         {"bib", "bibtex"},
        {"ipynb", "notebook"},    {"csv", "table"},
        {"tsv", "table"},         {"json", "json"},
        {"jsonl", "jsonl"},       {"yaml", "yaml"},
        {"yml", "yaml"},          {"toml", "toml"},
        {"sqlite", "sqlite"},     {"sqlite3", "sqlite"},
        {"db", "sqlite"},         {"parquet", "parquet"},
        {"arrow", "parquet"},     {"feather", "parquet"},
        {"nc", "netcdf"},         {"nc4", "netcdf"},
        {"cdf", "netcdf"},        {"h5", "hdf5"},
        {"hdf5", "hdf5"},         {"he5", "hdf5"},
        {"tif", "geotiff"},       {"tiff", "geotiff"},
        {"geotiff", "geotiff"},   {"gtiff", "geotiff"},
        {"zip", "archive"},       {"tar", "archive"},
        {"tar.gz", "archive"},    {"tgz", "archive"},
        {"gz", "archive"},        {"pcap", "pcap"},
        {"pcapng", "pcap"},       {"har", "har"},
        {"elf", "binary"},        {"wasm", "wasm"},
        {"vcd", "waveform"},      {"onnx", "ml"},
        {"safetensors", "ml"},    {"gguf", "ml"},
        {"proto", "schema"},      {"graphql", "schema"},
        {"gql", "schema"},        {"docx", "docx"},
        {"xlsx", "xlsx"},         {"pptx", "pptx"},
        {"odp", "pptx"},          {"eml", "email"},
        {"msg", "email"},         {"srt", "subtitle"},
        {"vtt", "subtitle"},      {"ass", "subtitle"},
        {"diff", "diff"},         {"patch", "diff"},
        {"log", "log"},           {"txt", "txt"},
        {"psd", "image"},         {"heic", "image"},
        {"dds", "image"},         {"tga", "image"},
        {"ttf", "font"},          {"otf", "font"},
        {"woff", "font"},         {"woff2", "font"},
        {"glb", "media3d"},       {"gltf", "media3d"},
        {"stl", "media3d"},       {"mid", "music"},
        {"midi", "music"},        {"musicxml", "music"},
        {"mxl", "music"},
    });

constexpr auto kMimeMap =
    base::MakeFixedFlatMap<std::string_view, std::string_view>({
        {"html", "text/html; charset=utf-8"},
        {"htm", "text/html; charset=utf-8"},
        {"js", "application/javascript; charset=utf-8"},
        {"mjs", "application/javascript; charset=utf-8"},
        {"css", "text/css; charset=utf-8"},
        {"json", "application/json; charset=utf-8"},
        {"map", "application/json; charset=utf-8"},
        {"wasm", "application/wasm"},
        {"svg", "image/svg+xml"},
        {"png", "image/png"},
        {"jpg", "image/jpeg"},
        {"jpeg", "image/jpeg"},
        {"gif", "image/gif"},
        {"webp", "image/webp"},
        {"avif", "image/avif"},
        {"ico", "image/x-icon"},
        {"ttf", "font/ttf"},
        {"otf", "font/otf"},
        {"woff", "font/woff"},
        {"woff2", "font/woff2"},
        {"pdf", "application/pdf"},
        {"epub", "application/epub+zip"},
        {"zip", "application/zip"},
        {"txt", "text/plain; charset=utf-8"},
        {"md", "text/markdown; charset=utf-8"},
        {"mdx", "text/markdown; charset=utf-8"},
        {"csv", "text/csv; charset=utf-8"},
        {"tsv", "text/tab-separated-values; charset=utf-8"},
        {"xml", "application/xml; charset=utf-8"},
        {"mp3", "audio/mpeg"},
        {"wav", "audio/wav"},
        {"ogg", "audio/ogg"},
        {"mp4", "video/mp4"},
        {"webm", "video/webm"},
        {"glb", "model/gltf-binary"},
        {"nc", "application/x-netcdf"},
        {"nc4", "application/x-netcdf"},
        {"h5", "application/x-hdf5"},
        {"hdf5", "application/x-hdf5"},
        {"tif", "image/tiff"},
        {"tiff", "image/tiff"},
    });

}  // namespace

std::string ExtractNormalizedExtensionFromPath(std::string_view url_path) {
  if (url_path.empty()) {
    return {};
  }
  // Drop query/fragment if a caller passes a full path+query string.
  const size_t qpos = url_path.find_first_of("?#");
  if (qpos != std::string_view::npos) {
    url_path = url_path.substr(0, qpos);
  }
  const size_t slash = url_path.find_last_of("/\\");
  const std::string_view filename =
      slash == std::string_view::npos ? url_path : url_path.substr(slash + 1);
  if (filename.empty()) {
    return {};
  }

  const std::string lower = base::ToLowerASCII(filename);
  if (lower.ends_with(".tar.gz")) {
    return "tar.gz";
  }
  const size_t dot = lower.rfind('.');
  if (dot == std::string::npos || dot + 1 >= lower.size()) {
    return {};
  }
  return lower.substr(dot + 1);
}

std::string ExtractNormalizedExtension(const base::FilePath& path) {
  return ExtractNormalizedExtensionFromPath(path.AsUTF8Unsafe());
}

bool IsWebArchiveExtension(std::string_view normalized_ext) {
  return normalized_ext == "mht" || normalized_ext == "mhtml";
}

bool IsMdrLocalInterceptExtension(std::string_view normalized_ext) {
  return kLocalInterceptExtensions.contains(base::ToLowerASCII(normalized_ext));
}

bool IsMdrOnlinePreviewExtension(std::string_view normalized_ext) {
  return kOnlinePreviewExtensions.contains(base::ToLowerASCII(normalized_ext));
}

bool IsMdrOnlinePreviewMimeType(std::string_view mime_type) {
  const size_t semi = mime_type.find(';');
  const std::string_view base_mime = base::TrimWhitespaceASCII(
      semi == std::string_view::npos ? mime_type : mime_type.substr(0, semi),
      base::TRIM_ALL);
  return kOnlinePreviewMimeTypes.contains(base::ToLowerASCII(base_mime));
}

std::string_view ClassifyMdrFormat(std::string_view normalized_ext) {
  const std::string lower = base::ToLowerASCII(normalized_ext);
  auto it = kFormatMap.find(lower);
  if (it != kFormatMap.end()) {
    return it->second;
  }
  return "binary";
}

std::string_view GetMimeTypeForExtension(std::string_view normalized_ext) {
  const std::string lower = base::ToLowerASCII(normalized_ext);
  auto it = kMimeMap.find(lower);
  if (it != kMimeMap.end()) {
    return it->second;
  }
  return "application/octet-stream";
}

}  // namespace mdr
