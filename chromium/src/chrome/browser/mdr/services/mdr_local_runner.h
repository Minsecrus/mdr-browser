// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_SERVICES_MDR_LOCAL_RUNNER_H_
#define CHROME_BROWSER_MDR_SERVICES_MDR_LOCAL_RUNNER_H_

#include <string>

#include "base/functional/callback.h"

namespace mdr {

struct MdrCodeRunRequest {
  std::string language;  // "cpp", "c", "rust", "python"
  std::string code;
  std::string stdin_data;
  int timeout_ms = 10000;
};

struct MdrCodeRunResult {
  std::string stdout_text;
  std::string stderr_text;
  int exit_code = -1;
  int duration_ms = 0;
  std::string engine = "native";
};

// Explicit-click local code execution service for mdr://lab and mdr://reader.
// Runs compilers/interpreters in an isolated temporary directory inside a
// Windows Job Object (kill-on-close, process limit, memory cap) with a hard
// timeout so runaway or hostile snippets can never hang the browser.
class MdrLocalRunner {
 public:
  using RunCallback = base::OnceCallback<void(MdrCodeRunResult)>;

  MdrLocalRunner();
  MdrLocalRunner(const MdrLocalRunner&) = delete;
  MdrLocalRunner& operator=(const MdrLocalRunner&) = delete;
  ~MdrLocalRunner();

  void RunCode(MdrCodeRunRequest request, RunCallback callback);
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_SERVICES_MDR_LOCAL_RUNNER_H_
