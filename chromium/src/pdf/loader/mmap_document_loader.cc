// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "pdf/loader/mmap_document_loader.h"

#include <limits>
#include <utility>

#include "base/functional/bind.h"
#include "base/numerics/safe_conversions.h"
#include "base/task/sequenced_task_runner.h"
#include "net/base/filename_util.h"
#include "pdf/loader/url_loader_wrapper.h"
#include "url/gurl.h"

namespace chrome_pdf {

MmapDocumentLoader::MmapDocumentLoader(Client* client) : client_(client) {}

MmapDocumentLoader::~MmapDocumentLoader() = default;

// static
std::unique_ptr<MmapDocumentLoader> MmapDocumentLoader::TryCreateForFileUrl(
    Client* client,
    const std::string& original_url) {
  GURL gurl(original_url);
  if (!gurl.is_valid() || !gurl.SchemeIsFile()) {
    return nullptr;
  }
  base::FilePath file_path;
  if (!net::FileURLToFilePath(gurl, &file_path) || file_path.empty()) {
    return nullptr;
  }
  auto loader = std::make_unique<MmapDocumentLoader>(client);
  if (!loader->InitFromFilePath(file_path)) {
    return nullptr;
  }
  return loader;
}

bool MmapDocumentLoader::InitFromFile(base::File file,
                                      const std::string& file_name) {
  if (!file.IsValid()) {
    return false;
  }
  if (!mapped_file_.Initialize(std::move(file))) {
    return false;
  }
  if (mapped_file_.length() == 0 ||
      mapped_file_.length() > std::numeric_limits<uint32_t>::max()) {
    return false;
  }
  file_name_ = file_name;
  return true;
}

bool MmapDocumentLoader::InitFromFilePath(const base::FilePath& path) {
  base::File file(path, base::File::FLAG_OPEN | base::File::FLAG_READ |
                            base::File::FLAG_WIN_SHARE_DELETE);
  if (!file.IsValid()) {
    return false;
  }
  return InitFromFile(std::move(file), path.BaseName().AsUTF8Unsafe());
}

bool MmapDocumentLoader::Init(std::unique_ptr<URLLoaderWrapper> loader,
                              const std::string& url) {
  if (mapped_file_.IsValid()) {
    return true;
  }
  GURL gurl(url);
  base::FilePath file_path;
  if (!gurl.is_valid() || !gurl.SchemeIsFile() ||
      !net::FileURLToFilePath(gurl, &file_path)) {
    return false;
  }
  return InitFromFilePath(file_path);
}

bool MmapDocumentLoader::GetBlock(uint32_t position,
                                  base::span<uint8_t> buf) const {
  if (!IsDataAvailable(position, base::checked_cast<uint32_t>(buf.size()))) {
    return false;
  }
  buf.copy_from(mapped_file_.bytes().subspan(position, buf.size()));
  return true;
}

bool MmapDocumentLoader::IsDataAvailable(uint32_t position,
                                         uint32_t size) const {
  if (!mapped_file_.IsValid()) {
    return false;
  }
  const uint32_t doc_size = GetDocumentSize();
  return position <= doc_size && size <= (doc_size - position);
}

void MmapDocumentLoader::RequestData(uint32_t position, uint32_t size) {
  if (!completion_notified_ && mapped_file_.IsValid() && client_) {
    completion_notified_ = true;
    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
        FROM_HERE, base::BindOnce(&MmapDocumentLoader::NotifyDocumentComplete,
                                  weak_factory_.GetWeakPtr()));
  }
}

bool MmapDocumentLoader::IsDocumentComplete() const {
  return mapped_file_.IsValid();
}

uint32_t MmapDocumentLoader::GetDocumentSize() const {
  return mapped_file_.IsValid()
             ? base::checked_cast<uint32_t>(mapped_file_.length())
             : 0u;
}

uint32_t MmapDocumentLoader::BytesReceived() const {
  return GetDocumentSize();
}

void MmapDocumentLoader::ClearPendingRequests() {}

std::string MmapDocumentLoader::GetFileNameFromContentDisposition() const {
  return file_name_;
}

void MmapDocumentLoader::NotifyDocumentComplete() {
  if (client_) {
    client_->OnNewDataReceived();
    client_->OnDocumentComplete();
  }
}

}  // namespace chrome_pdf
