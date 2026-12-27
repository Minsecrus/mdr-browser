// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_SERVICES_MDR_FILE_WATCHER_SERVICE_H_
#define CHROME_BROWSER_MDR_SERVICES_MDR_FILE_WATCHER_SERVICE_H_

#include <cstdint>
#include <string>

#include "base/files/file_path.h"
#include "base/functional/callback.h"
#include "base/memory/scoped_refptr.h"
#include "base/task/sequenced_task_runner.h"
#include "base/threading/sequence_bound.h"

namespace mdr {

// Watches local files via base::FilePathWatcher on a MayBlock sequence using
// parent-directory non-recursive watching + 200ms debounce so atomic-save
// editors and LaTeX/Typst/Markdown compilers trigger clean live reloads.
class MdrFileWatcherService {
 public:
  using FileChangedCallback =
      base::RepeatingCallback<void(const std::string& watch_id,
                                   const base::FilePath& file_path,
                                   int64_t mtime_ms)>;

  explicit MdrFileWatcherService(FileChangedCallback callback);
  MdrFileWatcherService(const MdrFileWatcherService&) = delete;
  MdrFileWatcherService& operator=(const MdrFileWatcherService&) = delete;
  ~MdrFileWatcherService();

  // Starts watching |file_path| and returns a unique watch ID immediately.
  std::string WatchFile(const base::FilePath& file_path);

  // Stops watching |watch_id|.
  void UnwatchFile(const std::string& watch_id);

  void Shutdown();

 private:
  class Backend;

  scoped_refptr<base::SequencedTaskRunner> io_runner_;
  base::SequenceBound<Backend> backend_;
  uint64_t next_id_ = 1;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_SERVICES_MDR_FILE_WATCHER_SERVICE_H_
