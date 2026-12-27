// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/services/mdr_file_watcher_service.h"

#include <memory>
#include <utility>

#include "base/containers/flat_map.h"
#include "base/files/file.h"
#include "base/files/file_path_watcher.h"
#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/logging.h"
#include "base/strings/string_number_conversions.h"
#include "base/task/sequenced_task_runner.h"
#include "base/task/thread_pool.h"
#include "base/time/time.h"
#include "base/timer/timer.h"

namespace mdr {

namespace {
constexpr base::TimeDelta kDebounceDelay = base::Milliseconds(200);
}

class MdrFileWatcherService::Backend {
 public:
  Backend(scoped_refptr<base::SequencedTaskRunner> ui_runner,
          FileChangedCallback callback)
      : ui_runner_(std::move(ui_runner)), callback_(std::move(callback)) {}

  ~Backend() = default;

  void AddWatch(const std::string& watch_id, const base::FilePath& file_path) {
    if (file_path.empty()) {
      return;
    }
    const base::FilePath normalized = file_path.NormalizePathSeparators();
    auto entry = std::make_unique<WatchEntry>();
    entry->watch_id = watch_id;
    entry->target_path = normalized;

    base::File::Info info;
    if (base::GetFileInfo(normalized, &info)) {
      entry->last_mtime = info.last_modified;
      entry->last_size = info.size;
    }

    // Watch the parent directory non-recursively so atomic-replace writes
    // (write temp -> rename over target) are reliably detected on Windows.
    base::FilePath watch_dir = normalized.DirName();
    if (watch_dir.empty()) {
      watch_dir = normalized;
    }

    entry->watcher = std::make_unique<base::FilePathWatcher>();
    if (!entry->watcher->Watch(
            watch_dir, base::FilePathWatcher::Type::kNonRecursive,
            base::BindRepeating(&Backend::OnDirectoryChanged,
                                base::Unretained(this), watch_id))) {
      LOG(WARNING) << "[MDR] FilePathWatcher::Watch failed for " << watch_dir;
    }
    entries_.emplace(watch_id, std::move(entry));
  }

  void RemoveWatch(const std::string& watch_id) { entries_.erase(watch_id); }

  void ClearAll() { entries_.clear(); }

 private:
  struct WatchEntry {
    std::string watch_id;
    base::FilePath target_path;
    base::Time last_mtime;
    int64_t last_size = -1;
    std::unique_ptr<base::FilePathWatcher> watcher;
    base::OneShotTimer debounce_timer;
  };

  void OnDirectoryChanged(const std::string& watch_id,
                          const base::FilePath& /*changed_dir*/,
                          bool error) {
    if (error) {
      return;
    }
    auto it = entries_.find(watch_id);
    if (it == entries_.end()) {
      return;
    }
    it->second->debounce_timer.Start(
        FROM_HERE, kDebounceDelay,
        base::BindOnce(&Backend::OnDebounceFired, base::Unretained(this),
                       watch_id));
  }

  void OnDebounceFired(const std::string& watch_id) {
    auto it = entries_.find(watch_id);
    if (it == entries_.end()) {
      return;
    }
    WatchEntry& entry = *it->second;
    base::File::Info info;
    if (!base::GetFileInfo(entry.target_path, &info)) {
      return;
    }
    if (info.last_modified == entry.last_mtime &&
        info.size == entry.last_size && !entry.last_mtime.is_null()) {
      return;
    }
    entry.last_mtime = info.last_modified;
    entry.last_size = info.size;
    const int64_t mtime_ms = info.last_modified.InMillisecondsSinceUnixEpoch();
    ui_runner_->PostTask(
        FROM_HERE, base::BindOnce(callback_, watch_id, entry.target_path, mtime_ms));
  }

  scoped_refptr<base::SequencedTaskRunner> ui_runner_;
  FileChangedCallback callback_;
  base::flat_map<std::string, std::unique_ptr<WatchEntry>> entries_;
};

MdrFileWatcherService::MdrFileWatcherService(FileChangedCallback callback)
    : io_runner_(base::ThreadPool::CreateSequencedTaskRunner(
          {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
           base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN})),
      backend_(io_runner_,
               base::SequencedTaskRunner::GetCurrentDefault(),
               std::move(callback)) {}

MdrFileWatcherService::~MdrFileWatcherService() = default;

std::string MdrFileWatcherService::WatchFile(const base::FilePath& file_path) {
  const std::string watch_id = "watch_" + base::NumberToString(next_id_++);
  backend_.AsyncCall(&Backend::AddWatch).WithArgs(watch_id, file_path);
  return watch_id;
}

void MdrFileWatcherService::UnwatchFile(const std::string& watch_id) {
  backend_.AsyncCall(&Backend::RemoveWatch).WithArgs(watch_id);
}

void MdrFileWatcherService::Shutdown() {
  backend_.AsyncCall(&Backend::ClearAll);
}

}  // namespace mdr
