// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/services/mdr_local_runner.h"

#include <algorithm>
#include <array>
#include <thread>
#include <utility>
#include <vector>

#include "base/command_line.h"
#include "base/files/file_path.h"
#include "base/files/file_util.h"
#include "base/files/scoped_temp_dir.h"
#include "base/functional/bind.h"
#include "base/process/launch.h"
#include "base/process/process.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/thread_pool.h"
#include "base/time/time.h"
#include "build/build_config.h"

#if BUILDFLAG(IS_WIN)
#include <windows.h>
#include "base/win/scoped_handle.h"
#endif

namespace mdr {

namespace {

constexpr size_t kMaxOutputBytes = 256 * 1024;

#if BUILDFLAG(IS_WIN)

struct ExecOutput {
  std::string stdout_text;
  std::string stderr_text;
  int exit_code = -1;
  bool timed_out = false;
  std::string launch_error;
};

void ReadPipeFully(HANDLE pipe, std::string* out) {
  std::array<char, 4096> buf;
  DWORD bytes_read = 0;
  while (::ReadFile(pipe, buf.data(), static_cast<DWORD>(buf.size()),
                    &bytes_read, nullptr) &&
         bytes_read > 0) {
    if (out->size() < kMaxOutputBytes) {
      const size_t take =
          std::min<size_t>(bytes_read, kMaxOutputBytes - out->size());
      out->append(buf.data(), take);
    }
  }
}

ExecOutput RunSandboxedProcessWin(const base::CommandLine& cmd,
                                  const base::FilePath& work_dir,
                                  const std::string& stdin_data,
                                  int timeout_ms) {
  ExecOutput out;

  SECURITY_ATTRIBUTES sa = {};
  sa.nLength = sizeof(sa);
  sa.bInheritHandle = TRUE;

  HANDLE stdin_r = nullptr, stdin_w = nullptr;
  HANDLE stdout_r = nullptr, stdout_w = nullptr;
  HANDLE stderr_r = nullptr, stderr_w = nullptr;

  if (!::CreatePipe(&stdin_r, &stdin_w, &sa, 0) ||
      !::CreatePipe(&stdout_r, &stdout_w, &sa, 0) ||
      !::CreatePipe(&stderr_r, &stderr_w, &sa, 0)) {
    out.launch_error = "Failed to create process pipes";
    return out;
  }

  base::win::ScopedHandle stdin_read(stdin_r);
  base::win::ScopedHandle stdin_write(stdin_w);
  base::win::ScopedHandle stdout_read(stdout_r);
  base::win::ScopedHandle stdout_write(stdout_w);
  base::win::ScopedHandle stderr_read(stderr_r);
  base::win::ScopedHandle stderr_write(stderr_w);

  ::SetHandleInformation(stdin_write.Get(), HANDLE_FLAG_INHERIT, 0);
  ::SetHandleInformation(stdout_read.Get(), HANDLE_FLAG_INHERIT, 0);
  ::SetHandleInformation(stderr_read.Get(), HANDLE_FLAG_INHERIT, 0);

  // Create Windows Job Object enforcing memory cap (512 MB), max 16 processes,
  // and automatic termination on timeout or close.
  base::win::ScopedHandle job(::CreateJobObjectW(nullptr, nullptr));
  if (job.is_valid()) {
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli = {};
    jeli.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE |
                                            JOB_OBJECT_LIMIT_ACTIVE_PROCESS |
                                            JOB_OBJECT_LIMIT_JOB_MEMORY;
    jeli.BasicLimitInformation.ActiveProcessLimit = 16;
    jeli.JobMemoryLimit = static_cast<SIZE_T>(512ULL * 1024ULL * 1024ULL);
    ::SetInformationJobObject(job.Get(), JobObjectExtendedLimitInformation,
                              &jeli, sizeof(jeli));
  }

  base::LaunchOptions options;
  options.current_directory = work_dir;
  options.start_hidden = true;
  options.stdin_handle = stdin_read.Get();
  options.stdout_handle = stdout_write.Get();
  options.stderr_handle = stderr_write.Get();
  options.handles_to_inherit = {stdin_read.Get(), stdout_write.Get(),
                                stderr_write.Get()};
  options.inherit_mode = base::LaunchOptions::Inherit::kSpecific;
  if (job.is_valid()) {
    options.job_handle = job.Get();
  }

  base::Process proc = base::LaunchProcess(cmd, options);

  // Close child-side pipe ends in parent immediately so EOF is delivered.
  stdin_read.Close();
  stdout_write.Close();
  stderr_write.Close();

  if (!proc.IsValid()) {
    out.launch_error = "Executable not found or failed to launch: " +
                       cmd.GetProgram().AsUTF8Unsafe();
    return out;
  }

  if (!stdin_data.empty()) {
    DWORD written = 0;
    ::WriteFile(stdin_write.Get(), stdin_data.data(),
                static_cast<DWORD>(stdin_data.size()), &written, nullptr);
  }
  stdin_write.Close();

  std::thread t_out(&ReadPipeFully, stdout_read.Get(), &out.stdout_text);
  std::thread t_err(&ReadPipeFully, stderr_read.Get(), &out.stderr_text);

  int exit_code = -1;
  const bool exited = proc.WaitForExitWithTimeout(
      base::Milliseconds(std::clamp(timeout_ms, 1000, 30000)), &exit_code);
  if (!exited) {
    out.timed_out = true;
    if (job.is_valid()) {
      ::TerminateJobObject(job.Get(), 124);
    }
    proc.Terminate(124, /*wait=*/true);
    exit_code = 124;
  }

  // Ensure job and pipes close before joining reader threads.
  job.Close();
  t_out.join();
  t_err.join();

  out.exit_code = exit_code;
  return out;
}

bool ToolExistsOnPath(const std::wstring& exe_name) {
  wchar_t found[MAX_PATH] = {};
  return ::SearchPathW(nullptr, exe_name.c_str(), L".exe", MAX_PATH, found,
                       nullptr) > 0;
}

#endif  // BUILDFLAG(IS_WIN)

MdrCodeRunResult ExecuteCodeOnWorker(MdrCodeRunRequest req) {
  const base::TimeTicks start = base::TimeTicks::Now();
  MdrCodeRunResult result;
  result.engine = "native";

#if !BUILDFLAG(IS_WIN)
  result.stderr_text = "Native runner currently supports Windows hosts.";
  result.exit_code = 1;
  return result;
#else
  base::ScopedTempDir temp_dir;
  if (!temp_dir.CreateUniqueTempDir()) {
    result.stderr_text = "Failed to create isolated temporary directory.";
    result.exit_code = 1;
    return result;
  }

  const base::FilePath work_dir = temp_dir.GetPath();
  const std::string lang = base::ToLowerASCII(req.language);
  const int timeout_ms = std::clamp(req.timeout_ms, 1000, 30000);

  if (lang == "python" || lang == "py") {
    const base::FilePath src = work_dir.Append(FILE_PATH_LITERAL("main.py"));
    base::WriteFile(src, req.code);

    std::wstring python_exe = ToolExistsOnPath(L"python") ? L"python"
                              : ToolExistsOnPath(L"py")   ? L"py"
                                                          : L"python3";
    base::CommandLine cmd((base::FilePath(python_exe)));
    cmd.AppendArg("-I");
    cmd.AppendArgPath(src);
    ExecOutput run =
        RunSandboxedProcessWin(cmd, work_dir, req.stdin_data, timeout_ms);
    result.stdout_text = std::move(run.stdout_text);
    result.stderr_text =
        !run.launch_error.empty() ? run.launch_error : std::move(run.stderr_text);
    if (run.timed_out) {
      result.stderr_text.append("\n[MDR Runner] Execution timed out.");
    }
    result.exit_code = run.exit_code;
  } else if (lang == "cpp" || lang == "c++" || lang == "c") {
    const bool is_c = (lang == "c");
    const base::FilePath src = work_dir.Append(
        is_c ? FILE_PATH_LITERAL("main.c") : FILE_PATH_LITERAL("main.cpp"));
    const base::FilePath bin = work_dir.Append(FILE_PATH_LITERAL("main.exe"));
    base::WriteFile(src, req.code);

    base::CommandLine compile(base::CommandLine::NO_PROGRAM);
    if (ToolExistsOnPath(is_c ? L"clang" : L"clang++")) {
      compile.SetProgram(base::FilePath(is_c ? L"clang" : L"clang++"));
      compile.AppendArg(is_c ? "-std=c17" : "-std=c++20");
      compile.AppendArg("-O2");
      compile.AppendArgPath(src);
      compile.AppendArg("-o");
      compile.AppendArgPath(bin);
    } else if (ToolExistsOnPath(is_c ? L"gcc" : L"g++")) {
      compile.SetProgram(base::FilePath(is_c ? L"gcc" : L"g++"));
      compile.AppendArg(is_c ? "-std=c17" : "-std=c++20");
      compile.AppendArg("-O2");
      compile.AppendArgPath(src);
      compile.AppendArg("-o");
      compile.AppendArgPath(bin);
    } else if (ToolExistsOnPath(L"cl")) {
      compile.SetProgram(base::FilePath(L"cl"));
      compile.AppendArg("/nologo");
      compile.AppendArg("/EHsc");
      compile.AppendArg("/O2");
      compile.AppendArgPath(src);
      compile.AppendArg("/Fe:" + bin.AsUTF8Unsafe());
    } else {
      result.stderr_text =
          "No C/C++ compiler found on PATH (tried clang++, g++, cl).";
      result.exit_code = 127;
      result.duration_ms =
          static_cast<int>((base::TimeTicks::Now() - start).InMilliseconds());
      return result;
    }

    ExecOutput comp =
        RunSandboxedProcessWin(compile, work_dir, "", timeout_ms);
    if (comp.exit_code != 0) {
      result.stdout_text = std::move(comp.stdout_text);
      result.stderr_text = !comp.launch_error.empty()
                               ? comp.launch_error
                               : std::move(comp.stderr_text);
      result.exit_code = comp.exit_code;
    } else {
      base::CommandLine run_cmd(bin);
      ExecOutput run =
          RunSandboxedProcessWin(run_cmd, work_dir, req.stdin_data, timeout_ms);
      result.stdout_text = std::move(run.stdout_text);
      result.stderr_text = !run.launch_error.empty()
                               ? run.launch_error
                               : std::move(run.stderr_text);
      if (run.timed_out) {
        result.stderr_text.append("\n[MDR Runner] Execution timed out.");
      }
      result.exit_code = run.exit_code;
    }
  } else if (lang == "rust" || lang == "rs") {
    const base::FilePath src = work_dir.Append(FILE_PATH_LITERAL("main.rs"));
    const base::FilePath bin = work_dir.Append(FILE_PATH_LITERAL("main.exe"));
    base::WriteFile(src, req.code);

    if (!ToolExistsOnPath(L"rustc")) {
      result.stderr_text = "rustc not found on PATH.";
      result.exit_code = 127;
      result.duration_ms =
          static_cast<int>((base::TimeTicks::Now() - start).InMilliseconds());
      return result;
    }

    base::CommandLine compile((base::FilePath(L"rustc")));
    compile.AppendArg("-O");
    compile.AppendArgPath(src);
    compile.AppendArg("-o");
    compile.AppendArgPath(bin);
    ExecOutput comp =
        RunSandboxedProcessWin(compile, work_dir, "", timeout_ms);
    if (comp.exit_code != 0) {
      result.stdout_text = std::move(comp.stdout_text);
      result.stderr_text = !comp.launch_error.empty()
                               ? comp.launch_error
                               : std::move(comp.stderr_text);
      result.exit_code = comp.exit_code;
    } else {
      base::CommandLine run_cmd(bin);
      ExecOutput run =
          RunSandboxedProcessWin(run_cmd, work_dir, req.stdin_data, timeout_ms);
      result.stdout_text = std::move(run.stdout_text);
      result.stderr_text = !run.launch_error.empty()
                               ? run.launch_error
                               : std::move(run.stderr_text);
      if (run.timed_out) {
        result.stderr_text.append("\n[MDR Runner] Execution timed out.");
      }
      result.exit_code = run.exit_code;
    }
  } else {
    result.stderr_text = "Unsupported native language: " + req.language +
                         " (supported: cpp, c, rust, python)";
    result.exit_code = 2;
  }

  result.duration_ms =
      static_cast<int>((base::TimeTicks::Now() - start).InMilliseconds());
  return result;
#endif  // BUILDFLAG(IS_WIN)
}

}  // namespace

MdrLocalRunner::MdrLocalRunner() = default;
MdrLocalRunner::~MdrLocalRunner() = default;

void MdrLocalRunner::RunCode(MdrCodeRunRequest request, RunCallback callback) {
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE,
      {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
       base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
      base::BindOnce(&ExecuteCodeOnWorker, std::move(request)),
      std::move(callback));
}

}  // namespace mdr
