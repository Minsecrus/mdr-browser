// Copyright 2026 The Chromium Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef PDF_LOADER_MMAP_DOCUMENT_LOADER_H_
#define PDF_LOADER_MMAP_DOCUMENT_LOADER_H_

#include <stdint.h>

#include <memory>
#include <string>

#include "base/containers/span.h"
#include "base/files/file.h"
#include "base/files/file_path.h"
#include "base/files/memory_mapped_file.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "pdf/loader/document_loader.h"

namespace chrome_pdf {

// Zero-copy local PDF DocumentLoader backed by base::MemoryMappedFile.
// Eliminates 64KB chunk-stream latency for large local PDF textbooks/papers.
class MmapDocumentLoader : public DocumentLoader {
 public:
  explicit MmapDocumentLoader(Client* client);
  MmapDocumentLoader(const MmapDocumentLoader&) = delete;
  MmapDocumentLoader& operator=(const MmapDocumentLoader&) = delete;
  ~MmapDocumentLoader() override;

  // Attempts to map a local file:// URL directly. Returns nullptr if the URL is
  // not a readable local file (e.g. remote HTTP or sandbox-blocked path).
  static std::unique_ptr<MmapDocumentLoader> TryCreateForFileUrl(
      Client* client,
      const std::string& original_url);

  // Maps an already-opened read-only base::File handle.
  bool InitFromFile(base::File file, const std::string& file_name);

  // Maps a local filesystem path read-only.
  bool InitFromFilePath(const base::FilePath& path);

  // DocumentLoader:
  bool Init(std::unique_ptr<URLLoaderWrapper> loader,
            const std::string& url) override;
  bool GetBlock(uint32_t position, base::span<uint8_t> buf) const override;
  bool IsDataAvailable(uint32_t position, uint32_t size) const override;
  void RequestData(uint32_t position, uint32_t size) override;
  bool IsDocumentComplete() const override;
  uint32_t GetDocumentSize() const override;
  uint32_t BytesReceived() const override;
  void ClearPendingRequests() override;
  std::string GetFileNameFromContentDisposition() const override;

 private:
  void NotifyDocumentComplete();

  const raw_ptr<Client> client_;
  base::MemoryMappedFile mapped_file_;
  std::string file_name_;
  bool completion_notified_ = false;
  base::WeakPtrFactory<MmapDocumentLoader> weak_factory_{this};
};

}  // namespace chrome_pdf

#endif  // PDF_LOADER_MMAP_DOCUMENT_LOADER_H_
