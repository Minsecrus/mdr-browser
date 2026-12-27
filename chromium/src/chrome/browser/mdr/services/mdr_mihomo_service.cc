// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/services/mdr_mihomo_service.h"

#include <algorithm>
#include <cctype>
#include <cstdint>
#include <sstream>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

#include "base/base_paths.h"
#include "base/command_line.h"
#include "base/containers/span.h"
#include "base/files/file.h"
#include "base/files/file_util.h"
#include "base/functional/bind.h"
#include "base/functional/callback_helpers.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/logging.h"
#include "base/path_service.h"
#include "base/process/launch.h"
#include "base/strings/escape.h"
#include "base/strings/string_number_conversions.h"
#if BUILDFLAG(IS_WIN)
#include "base/strings/string_number_conversions_win.h"
#endif
#include "base/strings/string_split.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"
#include "base/task/sequenced_task_runner.h"
#include "base/task/thread_pool.h"
#include "base/time/time.h"
#include "base/unguessable_token.h"
#include "build/build_config.h"
#include "chrome/browser/lifetime/termination_notification.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_prefs.h"
#include "chrome/browser/mdr/mdr_shell_delegate.h"
#include "chrome/browser/mdr/services/mdr_http_gateway.h"
#include "chrome/browser/profiles/profile.h"
#include "components/prefs/pref_service.h"
#include "components/prefs/scoped_user_pref_update.h"
#include "components/proxy_config/proxy_config_dictionary.h"
#include "components/proxy_config/proxy_config_pref_names.h"
#include "ui/base/clipboard/clipboard_buffer.h"
#include "ui/base/clipboard/scoped_clipboard_writer.h"

#if BUILDFLAG(IS_WIN)
#include <winsock2.h>
#include <ws2tcpip.h>
#include <windows.h>
#include <shellapi.h>
#include <wininet.h>
#endif

namespace mdr {

namespace {

constexpr int kDefaultMixedPort = 17890;
constexpr int kDefaultControllerPort = 19090;
constexpr int kMaxReadinessAttempts = 28;
constexpr size_t kMaxQuickNodes = 48;

constexpr char kDefaultBypassList[] =
    "localhost;127.*;10.*;172.16.*;172.17.*;172.18.*;172.19.*;172.20.*;"
    "172.21.*;172.22.*;172.23.*;172.24.*;172.25.*;172.26.*;172.27.*;"
    "172.28.*;172.29.*;172.30.*;172.31.*;192.168.*;<local>";

constexpr char kMinimalDefaultYaml[] = R"(mode: rule
log-level: info
geodata-mode: false
geo-auto-update: false
proxies: []
proxy-groups:
  - name: Proxy
    type: select
    proxies:
      - DIRECT
rules:
  - MATCH,DIRECT
)";

std::string TrimTrailingSlash(std::string url) {
  while (!url.empty() && url.back() == '/') {
    url.pop_back();
  }
  return url;
}

std::string ExtractTopLevelKey(std::string_view line) {
  if (line.empty() || line[0] == ' ' || line[0] == '\t' || line[0] == '#' ||
      line[0] == '-') {
    return {};
  }
  size_t colon = line.find(':');
  if (colon == std::string_view::npos || colon == 0) {
    return {};
  }
  std::string_view key =
      base::TrimWhitespaceASCII(line.substr(0, colon), base::TRIM_ALL);
  if (key.size() >= 2 &&
      ((key.front() == '"' && key.back() == '"') ||
       (key.front() == '\'' && key.back() == '\''))) {
    key = key.substr(1, key.size() - 2);
  }
  return base::ToLowerASCII(key);
}

bool IsValidProxyMode(std::string_view mode) {
  return mode == "rule" || mode == "global" || mode == "direct";
}

bool IsGroupProxyType(std::string_view type) {
  return type == "Selector" || type == "URLTest" || type == "Fallback" ||
         type == "LoadBalance" || type == "Relay";
}

bool IsBuiltinDirectOrReject(std::string_view name) {
  return name == "DIRECT" || name == "REJECT" || name == "REJECT-DROP" ||
         name == "PASS" || name == "COMPATIBLE";
}

bool ContainsAnySubstring(std::string_view haystack,
                          std::initializer_list<std::string_view> needles) {
  for (std::string_view needle : needles) {
    if (haystack.find(needle) != std::string_view::npos) {
      return true;
    }
  }
  return false;
}

bool HasCjkUtf8Bytes(std::string_view s) {
  for (size_t i = 0; i + 2 < s.size(); ++i) {
    const unsigned char b0 = static_cast<unsigned char>(s[i]);
    const unsigned char b1 = static_cast<unsigned char>(s[i + 1]);
    const unsigned char b2 = static_cast<unsigned char>(s[i + 2]);
    // U+4E00..U+9FFF encodes as E4 B8 80 .. E9 BF BF.
    if (b0 >= 0xE4 && b0 <= 0xE9 && (b1 & 0xC0) == 0x80 &&
        (b2 & 0xC0) == 0x80) {
      return true;
    }
  }
  return false;
}

std::vector<std::string> ExtractLowerAsciiTokens(std::string_view s) {
  std::vector<std::string> tokens;
  std::string cur;
  for (unsigned char ch : s) {
    if (std::isalnum(ch)) {
      cur.push_back(static_cast<char>(std::tolower(ch)));
    } else if (!cur.empty()) {
      tokens.push_back(std::move(cur));
      cur.clear();
    }
  }
  if (!cur.empty()) {
    tokens.push_back(std::move(cur));
  }
  return tokens;
}

bool HasAnyToken(const std::vector<std::string>& tokens,
                 std::initializer_list<std::string_view> targets) {
  for (const std::string& tok : tokens) {
    for (std::string_view target : targets) {
      if (tok == target) {
        return true;
      }
    }
  }
  return false;
}

bool LineSetsStoreFakeIpFalse(std::string_view text) {
  const std::string lower = base::ToLowerASCII(text);
  const size_t pos = lower.find("store-fake-ip");
  if (pos == std::string::npos) {
    return false;
  }
  const size_t colon = lower.find(':', pos + 13);
  if (colon == std::string::npos) {
    return false;
  }
  std::string_view rest = std::string_view(lower).substr(colon + 1);
  if (const size_t hash = rest.find('#'); hash != std::string_view::npos) {
    rest = rest.substr(0, hash);
  }
  if (const size_t comma = rest.find(','); comma != std::string_view::npos) {
    rest = rest.substr(0, comma);
  }
  if (const size_t brace = rest.find('}'); brace != std::string_view::npos) {
    rest = rest.substr(0, brace);
  }
  return base::TrimWhitespaceASCII(rest, base::TRIM_ALL) == "false";
}

// Safely injects MDR-managed controller, mixed-port, allow-lan, ipv6, profile
// selection persistence, optional mode override, and TUN settings into
// arbitrary Mihomo YAML without corrupting proxy/rule blocks.
std::string BuildRuntimeYaml(std::string_view raw_base_yaml,
                             int mixed_port,
                             int controller_port,
                             const std::string& secret,
                             bool allow_lan,
                             bool ipv6_enabled,
                             bool tun_enabled,
                             std::string_view preferred_mode) {
  std::string_view source = raw_base_yaml;
  // Strip UTF-8 BOM if present.
  if (source.size() >= 3 && static_cast<unsigned char>(source[0]) == 0xEF &&
      static_cast<unsigned char>(source[1]) == 0xBB &&
      static_cast<unsigned char>(source[2]) == 0xBF) {
    source.remove_prefix(3);
  }
  source = base::TrimWhitespaceASCII(source, base::TRIM_ALL);
  if (source.empty()) {
    source = kMinimalDefaultYaml;
  }

  std::vector<std::string_view> lines = base::SplitStringPiece(
      source, "\n", base::KEEP_WHITESPACE, base::SPLIT_WANT_ALL);

  const std::string mode_override =
      IsValidProxyMode(preferred_mode) ? std::string(preferred_mode) : "";
  bool skipping_block = false;
  bool skipping_profile_block = false;
  bool store_fake_ip = true;
  bool has_dns_section = false;
  std::string filtered;
  filtered.reserve(source.size() + 512);

  for (std::string_view raw_line : lines) {
    std::string_view line = raw_line;
    if (!line.empty() && line.back() == '\r') {
      line.remove_suffix(1);
    }

    const bool is_blank =
        base::TrimWhitespaceASCII(line, base::TRIM_ALL).empty();
    const bool is_indented =
        !line.empty() && (line[0] == ' ' || line[0] == '\t');
    const bool is_comment = !line.empty() && line[0] == '#';

    if (skipping_block) {
      if (is_blank || is_indented || is_comment) {
        if (skipping_profile_block && is_indented &&
            LineSetsStoreFakeIpFalse(line)) {
          store_fake_ip = false;
        }
        continue;
      }
      skipping_block = false;
      skipping_profile_block = false;
    }

    if (!is_blank && !is_indented && !is_comment) {
      const std::string key = ExtractTopLevelKey(line);
      if (key == "port" || key == "socks-port" || key == "mixed-port" ||
          key == "external-controller" || key == "secret" ||
          key == "allow-lan" || key == "ipv6" || key == "external-ui" ||
          key == "external-controller-pipe" ||
          key == "external-controller-unix" ||
          (!mode_override.empty() && key == "mode")) {
        continue;
      }
      if (key == "tun") {
        skipping_block = true;
        skipping_profile_block = false;
        continue;
      }
      if (key == "profile") {
        if (LineSetsStoreFakeIpFalse(line)) {
          store_fake_ip = false;
        }
        skipping_block = true;
        skipping_profile_block = true;
        continue;
      }
      if (key == "dns") {
        has_dns_section = true;
      }
    }

    filtered.append(line.data(), line.size());
    filtered.push_back('\n');
  }

  std::ostringstream out;
  out << "# Generated by MDR Browser Built-in Mihomo Service\n";
  out << "mixed-port: " << mixed_port << "\n";
  out << "allow-lan: " << (allow_lan ? "true" : "false") << "\n";
  out << "ipv6: " << (ipv6_enabled ? "true" : "false") << "\n";
  out << "external-controller: 127.0.0.1:" << controller_port << "\n";
  out << "secret: \"" << secret << "\"\n";
  if (!mode_override.empty()) {
    out << "mode: " << mode_override << "\n";
  }
  out << "profile:\n";
  out << "  store-selected: true\n";
  out << "  store-fake-ip: " << (store_fake_ip ? "true" : "false") << "\n";
  out << "tun:\n";
  out << "  enable: " << (tun_enabled ? "true" : "false") << "\n";
  out << "  stack: mixed\n";
  out << "  auto-route: true\n";
  out << "  auto-detect-interface: true\n";
  out << "  dns-hijack:\n";
  out << "    - any:53\n";
  out << "    - tcp://any:53\n";
  if (ipv6_enabled) {
    out << "  inet6-address:\n";
    out << "    - fdfe:dcba:9876::1/126\n";
  }
  if (tun_enabled && !has_dns_section) {
    out << "dns:\n";
    out << "  enable: true\n";
    out << "  ipv6: " << (ipv6_enabled ? "true" : "false") << "\n";
    out << "  enhanced-mode: fake-ip\n";
    out << "  fake-ip-range: 198.18.0.1/16\n";
    out << "  default-nameserver:\n";
    out << "    - 223.5.5.5\n";
    out << "    - 119.29.29.29\n";
    out << "  nameserver:\n";
    out << "    - https://doh.pub/dns-query\n";
    out << "    - https://dns.alidns.com/dns-query\n";
  }
  out << "\n";
  out << filtered;
  return out.str();
}

#if BUILDFLAG(IS_WIN)

bool IsCurrentProcessElevated() {
  HANDLE token = nullptr;
  if (!::OpenProcessToken(::GetCurrentProcess(), TOKEN_QUERY, &token)) {
    return false;
  }
  base::win::ScopedHandle scoped_token(token);
  TOKEN_ELEVATION elevation = {};
  DWORD size = 0;
  if (!::GetTokenInformation(scoped_token.Get(), TokenElevation, &elevation,
                             sizeof(elevation), &size)) {
    return false;
  }
  return elevation.TokenIsElevated != 0;
}

bool TryBindLocalTcpPort(int port, int* bound_port) {
  SOCKET sock = ::socket(AF_INET, SOCK_STREAM, IPPROTO_TCP);
  if (sock == INVALID_SOCKET) {
    return false;
  }
  BOOL exclusive = TRUE;
  ::setsockopt(sock, SOL_SOCKET, SO_EXCLUSIVEADDRUSE,
               reinterpret_cast<const char*>(&exclusive), sizeof(exclusive));

  sockaddr_in addr = {};
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = ::htonl(INADDR_LOOPBACK);
  addr.sin_port = ::htons(static_cast<u_short>(port));

  bool ok = (::bind(sock, reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) == 0);
  if (ok && bound_port) {
    sockaddr_in actual = {};
    int len = sizeof(actual);
    if (::getsockname(sock, reinterpret_cast<sockaddr*>(&actual), &len) == 0) {
      *bound_port = static_cast<int>(::ntohs(actual.sin_port));
    } else {
      *bound_port = port;
    }
  }
  ::closesocket(sock);
  return ok;
}

int AllocateAvailablePort(int preferred, int avoid_port) {
  WSADATA wsa = {};
  const bool wsa_ok = (::WSAStartup(MAKEWORD(2, 2), &wsa) == 0);
  int chosen = preferred;
  if (wsa_ok) {
    bool found = false;
    const int base_port = std::clamp(preferred, 1024, 65000);
    for (int offset = 0; offset <= 32; ++offset) {
      const int candidate = base_port + offset;
      if (candidate == avoid_port || candidate > 65500) {
        continue;
      }
      int actual = 0;
      if (TryBindLocalTcpPort(candidate, &actual)) {
        chosen = actual;
        found = true;
        break;
      }
    }
    if (!found) {
      int ephemeral = 0;
      if (TryBindLocalTcpPort(0, &ephemeral) && ephemeral > 0 &&
          ephemeral != avoid_port) {
        chosen = ephemeral;
      }
    }
    ::WSACleanup();
  }
  return chosen;
}

void CopyAssetIfNeeded(const base::FilePath& src, const base::FilePath& dst) {
  if (!base::PathExists(src)) {
    return;
  }
  base::File::Info src_info;
  if (!base::GetFileInfo(src, &src_info)) {
    return;
  }
  base::File::Info dst_info;
  if (base::PathExists(dst) && base::GetFileInfo(dst, &dst_info) &&
      dst_info.size == src_info.size) {
    return;
  }
  base::CopyFile(src, dst);
}

struct LaunchConfig {
  base::FilePath bundled_dir;
  base::FilePath mihomo_exe;
  base::FilePath home_dir;
  base::FilePath active_profile_path;
  base::FilePath runtime_config_path;
  base::FilePath log_file_path;
  std::optional<std::string> yaml_override;
  std::string secret;
  std::string preferred_mode;
  int preferred_mixed_port = kDefaultMixedPort;
  int preferred_controller_port = kDefaultControllerPort;
  bool allow_lan = false;
  bool ipv6_enabled = false;
  bool tun_enabled = false;
};

struct AssetDiscovery {
  base::FilePath bundled_dir;
  base::FilePath mihomo_exe;
  base::FilePath wintun_dll;
};

AssetDiscovery FindBundledMihomoAssets() {
  AssetDiscovery out;
  auto probe_dir = [&](const base::FilePath& base_dir) -> bool {
    if (base_dir.empty()) {
      return false;
    }
    base::FilePath dir = base_dir.Append(FILE_PATH_LITERAL("mihomo"));
    base::FilePath exe = dir.Append(FILE_PATH_LITERAL("mihomo.exe"));
    if (base::PathExists(exe)) {
      out.bundled_dir = dir;
      out.mihomo_exe = exe;
      base::FilePath wintun = dir.Append(FILE_PATH_LITERAL("wintun.dll"));
      if (base::PathExists(wintun)) {
        out.wintun_dll = wintun;
      }
      return true;
    }
    return false;
  };

  base::FilePath module_dir;
  if (base::PathService::Get(base::DIR_MODULE, &module_dir) &&
      probe_dir(module_dir)) {
    return out;
  }

  base::FilePath exe_dir;
  const bool has_exe_dir = base::PathService::Get(base::DIR_EXE, &exe_dir);
  if (has_exe_dir && probe_dir(exe_dir)) {
    return out;
  }

  // Dev repository fallback: out/Release -> ../../../.. -> downloads/mihomo.
  if (has_exe_dir) {
    base::FilePath dev_downloads = exe_dir.DirName()
                                       .DirName()
                                       .DirName()
                                       .DirName()
                                       .Append(FILE_PATH_LITERAL("downloads"));
    if (probe_dir(dev_downloads)) {
      return out;
    }
  }

  probe_dir(base::FilePath(FILE_PATH_LITERAL("d:\\Projects\\mdr-browser\\downloads")));
  return out;
}

#endif  // BUILDFLAG(IS_WIN)

std::string ReadTailOfFileBlocking(const base::FilePath& path,
                                   size_t max_bytes,
                                   size_t max_lines) {
  std::string content;
  if (!base::PathExists(path)) {
    return {};
  }
  base::File file(path, base::File::FLAG_OPEN | base::File::FLAG_READ |
                            base::File::FLAG_WIN_SHARE_DELETE);
  if (!file.IsValid()) {
    return {};
  }
  const int64_t file_len = file.GetLength();
  if (file_len <= 0) {
    return {};
  }
  const int64_t read_len =
      std::min<int64_t>(file_len, static_cast<int64_t>(max_bytes));
  const int64_t offset = file_len - read_len;
  content.resize(static_cast<size_t>(read_len));
  std::optional<size_t> actual =
      file.Read(offset, base::as_writable_byte_span(content));
  if (!actual.has_value()) {
    return {};
  }
  content.resize(*actual);
  if (offset > 0) {
    // Skip any partial UTF-8 bytes at the start of the tail window.
    const size_t first_nl = content.find('\n');
    if (first_nl != std::string::npos) {
      content.erase(0, first_nl + 1);
    }
  }

  std::vector<std::string_view> lines = base::SplitStringPiece(
      content, "\n", base::KEEP_WHITESPACE, base::SPLIT_WANT_ALL);
  if (lines.size() > max_lines) {
    lines.erase(lines.begin(), lines.end() - max_lines);
  }
  return base::JoinString(lines, "\n");
}

}  // namespace

MdrMihomoRuntimeSnapshot::MdrMihomoRuntimeSnapshot() = default;
MdrMihomoRuntimeSnapshot::MdrMihomoRuntimeSnapshot(
    const MdrMihomoRuntimeSnapshot&) = default;
MdrMihomoRuntimeSnapshot& MdrMihomoRuntimeSnapshot::operator=(
    const MdrMihomoRuntimeSnapshot&) = default;
MdrMihomoRuntimeSnapshot::MdrMihomoRuntimeSnapshot(
    MdrMihomoRuntimeSnapshot&&) = default;
MdrMihomoRuntimeSnapshot& MdrMihomoRuntimeSnapshot::operator=(
    MdrMihomoRuntimeSnapshot&&) = default;
MdrMihomoRuntimeSnapshot::~MdrMihomoRuntimeSnapshot() = default;

MdrMihomoService::LaunchResult::LaunchResult() = default;
MdrMihomoService::LaunchResult::LaunchResult(LaunchResult&&) = default;
MdrMihomoService::LaunchResult& MdrMihomoService::LaunchResult::operator=(
    LaunchResult&&) = default;
MdrMihomoService::LaunchResult::~LaunchResult() = default;

MdrMihomoService::MdrMihomoService(Profile* profile, MdrCoreService* core)
    : profile_(profile),
      core_(core),
      home_dir_(profile->GetPath()
                    .Append(FILE_PATH_LITERAL("MDR"))
                    .Append(FILE_PATH_LITERAL("mihomo"))),
      active_profile_path_(
          home_dir_.Append(FILE_PATH_LITERAL("profile_active.yaml"))),
      runtime_config_path_(
          home_dir_.Append(FILE_PATH_LITERAL("runtime_config.yaml"))),
      log_file_path_(home_dir_.Append(FILE_PATH_LITERAL("mihomo.log"))),
      runtime_secret_(base::UnguessableToken::Create().ToString()) {
  snapshot_.home_dir = home_dir_.AsUTF8Unsafe();
  LoadPrefsIntoSnapshot();
  app_terminating_sub_ = browser_shutdown::AddAppTerminatingCallback(
      base::BindOnce(&MdrMihomoService::OnAppTerminating,
                     weak_ptr_factory_.GetWeakPtr()));
}

MdrMihomoService::~MdrMihomoService() {
  Shutdown();
}

void MdrMihomoService::Initialize() {
  DiscoverBundledAssets();
  if (IsBuiltinMode() && snapshot_.auto_start && snapshot_.binary_found) {
    Start(std::nullopt, std::nullopt, base::DoNothing());
  } else if (!IsBuiltinMode()) {
    UpdatePollingTimer();
    PollControllerOnce();
  }
}

void MdrMihomoService::Shutdown() {
  if (shutting_down_) {
    return;
  }
  shutting_down_ = true;
  ++launch_generation_;
  poll_timer_.Stop();
  ApplyBrowserProxyPref(false);
  RestoreWindowsSystemProxy();
  // During browser shutdown, terminate non-elevated child cleanly without
  // popping a blocking UAC dialog; if an elevated TUN process was running,
  // best-effort disable TUN or let OS clean up.
  TerminateManagedProcess(/*allow_uac_kill=*/false);
  snapshot_.running = false;
  snapshot_.starting = false;
  snapshot_.connected = false;
  snapshot_.pid = 0;
  snapshot_.upload_bps = 0;
  snapshot_.download_bps = 0;
}

void MdrMihomoService::OnAppTerminating() {
  Shutdown();
}

base::CallbackListSubscription MdrMihomoService::AddStateListener(
    StateChangedCallback cb) {
  return state_listeners_.Add(std::move(cb));
}

void MdrMihomoService::LoadPrefsIntoSnapshot() {
  const PrefService* prefs = profile_ ? profile_->GetPrefs() : nullptr;
  if (!prefs) {
    return;
  }
  std::string mode = prefs->GetString(prefs::kMdrProxyCoreMode);
  if (mode != "builtin" && mode != "external") {
    mode = "builtin";
  }
  snapshot_.core_mode = mode;
  snapshot_.mixed_port =
      std::clamp(prefs->GetInteger(prefs::kMdrProxyMixedPort), 1024, 65500);
  snapshot_.controller_port = std::clamp(
      prefs->GetInteger(prefs::kMdrProxyControllerPort), 1024, 65500);
  snapshot_.browser_proxy = prefs->GetBoolean(prefs::kMdrProxyBrowserProxy);
  snapshot_.system_proxy = prefs->GetBoolean(prefs::kMdrProxySystemProxy);
  snapshot_.tun_enabled = prefs->GetBoolean(prefs::kMdrProxyTunEnabled);
  snapshot_.allow_lan = prefs->GetBoolean(prefs::kMdrProxyAllowLan);
  snapshot_.ipv6 = prefs->GetBoolean(prefs::kMdrProxyIpv6);
  snapshot_.auto_start = prefs->GetBoolean(prefs::kMdrProxyAutoStart);
  snapshot_.keep_alive = prefs->GetBoolean(prefs::kMdrProxyKeepAlive);
  const std::string saved_mode =
      base::ToLowerASCII(prefs->GetString(prefs::kMdrProxyMode));
  if (IsValidProxyMode(saved_mode)) {
    preferred_mode_ = saved_mode;
    snapshot_.mode = saved_mode;
  } else {
    preferred_mode_.clear();
  }
  snapshot_.endpoint = GetEffectiveEndpoint();
}

void MdrMihomoService::DiscoverBundledAssets() {
#if BUILDFLAG(IS_WIN)
  AssetDiscovery found = FindBundledMihomoAssets();
  bundled_dir_ = found.bundled_dir;
  mihomo_exe_ = found.mihomo_exe;
  wintun_dll_ = found.wintun_dll;
  snapshot_.binary_found = !mihomo_exe_.empty();
  snapshot_.wintun_found = !wintun_dll_.empty();
  snapshot_.binary_path = mihomo_exe_.AsUTF8Unsafe();
#else
  snapshot_.binary_found = false;
  snapshot_.wintun_found = false;
#endif
}

bool MdrMihomoService::IsBuiltinMode() const {
  return snapshot_.core_mode != "external";
}

std::string MdrMihomoService::GetEffectiveEndpoint() const {
  if (IsBuiltinMode()) {
    return "http://127.0.0.1:" +
           base::NumberToString(snapshot_.controller_port);
  }
  const PrefService* prefs = profile_ ? profile_->GetPrefs() : nullptr;
  std::string ep = prefs ? prefs->GetString(prefs::kMdrProxyEndpoint) : "";
  if (ep.empty()) {
    ep = "http://127.0.0.1:9090";
  }
  return TrimTrailingSlash(ep);
}

std::string MdrMihomoService::GetEffectiveSecret() const {
  if (IsBuiltinMode()) {
    return runtime_secret_;
  }
  const PrefService* prefs = profile_ ? profile_->GetPrefs() : nullptr;
  return prefs ? prefs->GetString(prefs::kMdrProxySecret) : "";
}

base::DictValue MdrMihomoService::BuildStatusDict() const {
  base::DictValue d;
  d.Set("coreMode", snapshot_.core_mode);
  d.Set("binaryFound", snapshot_.binary_found);
  d.Set("wintunFound", snapshot_.wintun_found);
  d.Set("binaryPath", snapshot_.binary_path);
  d.Set("homeDir", snapshot_.home_dir);
  d.Set("running", snapshot_.running);
  d.Set("starting", snapshot_.starting);
  d.Set("connected", snapshot_.connected);
  d.Set("elevated", snapshot_.elevated);
  d.Set("pid", static_cast<double>(snapshot_.pid));
  d.Set("version", snapshot_.version);
  d.Set("mode", snapshot_.mode);
  d.Set("mixedPort", snapshot_.mixed_port);
  d.Set("controllerPort", snapshot_.controller_port);
  d.Set("endpoint", GetEffectiveEndpoint());
  d.Set("browserProxy", snapshot_.browser_proxy);
  d.Set("systemProxy", snapshot_.system_proxy);
  d.Set("tunEnabled", snapshot_.tun_enabled);
  d.Set("allowLan", snapshot_.allow_lan);
  d.Set("ipv6", snapshot_.ipv6);
  d.Set("autoStart", snapshot_.auto_start);
  d.Set("keepAlive", snapshot_.keep_alive);
  d.Set("activeGroup", snapshot_.active_group);
  d.Set("activeGroupNow", snapshot_.active_group_now);
  d.Set("activeNode", snapshot_.active_node);
  d.Set("activeNodeDelayMs", snapshot_.active_node_delay_ms);
  d.Set("uploadBps", static_cast<double>(snapshot_.upload_bps));
  d.Set("downloadBps", static_cast<double>(snapshot_.download_bps));
  d.Set("uploadTotal", static_cast<double>(snapshot_.upload_total));
  d.Set("downloadTotal", static_cast<double>(snapshot_.download_total));
  d.Set("connectionCount", snapshot_.connection_count);
  if (!snapshot_.last_error.empty()) {
    d.Set("lastError", snapshot_.last_error);
  }
  return d;
}

void MdrMihomoService::Start(std::optional<std::string> yaml_override,
                             std::optional<bool> tun_override,
                             StatusCallback callback) {
  if (shutting_down_) {
    if (callback) {
      std::move(callback).Run(BuildStatusDict());
    }
    return;
  }

  DiscoverBundledAssets();
  if (!snapshot_.binary_found) {
    snapshot_.last_error = "未找到内置 mihomo.exe，请重新打包或检查 mihomo 目录";
    NotifyStateChanged();
    if (callback) {
      std::move(callback).Run(BuildStatusDict());
    }
    return;
  }

  if (PrefService* prefs = profile_ ? profile_->GetPrefs() : nullptr) {
    prefs->SetString(prefs::kMdrProxyCoreMode, "builtin");
    snapshot_.core_mode = "builtin";
    if (tun_override.has_value()) {
      prefs->SetBoolean(prefs::kMdrProxyTunEnabled, *tun_override);
      snapshot_.tun_enabled = *tun_override;
    }
  }

  // Stop any prior managed instance cleanly before launching fresh.
  TerminateManagedProcess(/*allow_uac_kill=*/true);

  const uint64_t launch_gen = ++launch_generation_;
  runtime_secret_ = base::UnguessableToken::Create().ToString();
  snapshot_.starting = true;
  snapshot_.running = false;
  snapshot_.connected = false;
  snapshot_.last_error.clear();
  NotifyStateChanged();

#if BUILDFLAG(IS_WIN)
  LaunchConfig cfg;
  cfg.bundled_dir = bundled_dir_;
  cfg.mihomo_exe = mihomo_exe_;
  cfg.home_dir = home_dir_;
  cfg.active_profile_path = active_profile_path_;
  cfg.runtime_config_path = runtime_config_path_;
  cfg.log_file_path = log_file_path_;
  cfg.yaml_override = std::move(yaml_override);
  cfg.secret = runtime_secret_;
  cfg.preferred_mode = preferred_mode_;
  cfg.preferred_mixed_port = snapshot_.mixed_port;
  cfg.preferred_controller_port = snapshot_.controller_port;
  cfg.allow_lan = snapshot_.allow_lan;
  cfg.ipv6_enabled = snapshot_.ipv6;
  cfg.tun_enabled = snapshot_.tun_enabled;

  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE,
      {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
       base::TaskShutdownBehavior::SKIP_ON_SHUTDOWN},
      base::BindOnce([](LaunchConfig cfg) -> LaunchResult {
        LaunchResult res;
        if (!base::CreateDirectory(cfg.home_dir)) {
          res.error = "无法创建 Mihomo 数据目录";
          return res;
        }

        // Ensure bundled GeoIP/GeoSite and Wintun exist in the Mihomo home dir
        // so startup works completely offline and under UAC elevation.
        CopyAssetIfNeeded(
            cfg.bundled_dir.Append(FILE_PATH_LITERAL("geoip.metadb")),
            cfg.home_dir.Append(FILE_PATH_LITERAL("geoip.metadb")));
        CopyAssetIfNeeded(
            cfg.bundled_dir.Append(FILE_PATH_LITERAL("geosite.dat")),
            cfg.home_dir.Append(FILE_PATH_LITERAL("geosite.dat")));
        CopyAssetIfNeeded(
            cfg.bundled_dir.Append(FILE_PATH_LITERAL("wintun.dll")),
            cfg.home_dir.Append(FILE_PATH_LITERAL("wintun.dll")));

        std::string base_yaml;
        if (cfg.yaml_override.has_value() && !cfg.yaml_override->empty()) {
          base_yaml = *cfg.yaml_override;
          base::WriteFile(cfg.active_profile_path, base_yaml);
        } else if (base::PathExists(cfg.active_profile_path)) {
          base::ReadFileToString(cfg.active_profile_path, &base_yaml);
        }

        const int controller_port =
            AllocateAvailablePort(cfg.preferred_controller_port, 0);
        const int mixed_port =
            AllocateAvailablePort(cfg.preferred_mixed_port, controller_port);
        res.controller_port = controller_port;
        res.mixed_port = mixed_port;

        const std::string runtime_yaml = BuildRuntimeYaml(
            base_yaml, mixed_port, controller_port, cfg.secret, cfg.allow_lan,
            cfg.ipv6_enabled, cfg.tun_enabled, cfg.preferred_mode);
        if (!base::WriteFile(cfg.runtime_config_path, runtime_yaml)) {
          res.error = "写入 Mihomo 运行配置失败";
          return res;
        }

        const bool already_elevated = IsCurrentProcessElevated();
        if (cfg.tun_enabled && !already_elevated) {
          // Elevate via UAC ShellExecuteExW("runas") so Mihomo can open Wintun.
          std::wstring params = L"-d \"" + cfg.home_dir.value() + L"\" -f \"" +
                                cfg.runtime_config_path.value() + L"\"";
          SHELLEXECUTEINFOW sei = {};
          sei.cbSize = sizeof(sei);
          sei.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_FLAG_NO_UI;
          sei.lpVerb = L"runas";
          sei.lpFile = cfg.mihomo_exe.value().c_str();
          sei.lpParameters = params.c_str();
          sei.lpDirectory = cfg.home_dir.value().c_str();
          sei.nShow = SW_HIDE;

          if (!::ShellExecuteExW(&sei)) {
            const DWORD err = ::GetLastError();
            if (err == ERROR_CANCELLED) {
              res.error = "已取消 UAC 管理员授权，未开启 TUN 模式";
            } else {
              res.error = "UAC 提权启动 Mihomo 失败 (Win32 error " +
                          base::NumberToString(err) + ")";
            }
            return res;
          }
          res.ok = true;
          res.elevated = true;
          if (sei.hProcess) {
            res.pid = static_cast<int64_t>(::GetProcessId(sei.hProcess));
            res.elevated_process_handle.Set(sei.hProcess);
          }
          return res;
        }

        // Standard (non-UAC) child process attached to a Kill-on-Close Job
        // Object with stdout/stderr routed to mihomo.log.
        SECURITY_ATTRIBUTES sa = {};
        sa.nLength = sizeof(sa);
        sa.bInheritHandle = TRUE;

        HANDLE log_raw = ::CreateFileW(
            cfg.log_file_path.value().c_str(), GENERIC_WRITE,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, &sa,
            CREATE_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
        base::win::ScopedHandle log_handle(
            log_raw != INVALID_HANDLE_VALUE ? log_raw : nullptr);

        HANDLE nul_raw = ::CreateFileW(
            L"NUL", GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, &sa,
            OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
        base::win::ScopedHandle nul_handle(
            nul_raw != INVALID_HANDLE_VALUE ? nul_raw : nullptr);

        base::win::ScopedHandle job(::CreateJobObjectW(nullptr, nullptr));
        if (job.is_valid()) {
          JOBOBJECT_EXTENDED_LIMIT_INFORMATION jeli = {};
          jeli.BasicLimitInformation.LimitFlags =
              JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
          ::SetInformationJobObject(job.Get(),
                                    JobObjectExtendedLimitInformation, &jeli,
                                    sizeof(jeli));
        }

        base::CommandLine cmd(cfg.mihomo_exe);
        cmd.AppendArg("-d");
        cmd.AppendArgPath(cfg.home_dir);
        cmd.AppendArg("-f");
        cmd.AppendArgPath(cfg.runtime_config_path);

        base::LaunchOptions options;
        options.current_directory = cfg.home_dir;
        options.start_hidden = true;
        if (job.is_valid()) {
          options.job_handle = job.Get();
        }
        if (nul_handle.is_valid() && log_handle.is_valid()) {
          options.stdin_handle = nul_handle.Get();
          options.stdout_handle = log_handle.Get();
          options.stderr_handle = log_handle.Get();
          options.handles_to_inherit = {nul_handle.Get(), log_handle.Get()};
          options.inherit_mode = base::LaunchOptions::Inherit::kSpecific;
        }

        base::Process proc = base::LaunchProcess(cmd, options);
        if (!proc.IsValid()) {
          res.error = "启动内置 Mihomo 进程失败";
          return res;
        }

        res.ok = true;
        res.elevated = already_elevated;
        res.pid = static_cast<int64_t>(proc.Pid());
        res.process = std::move(proc);
        res.job_handle = std::move(job);
        return res;
      }, std::move(cfg)),
      base::BindOnce(&MdrMihomoService::OnLaunchComplete,
                     weak_ptr_factory_.GetWeakPtr(), launch_gen,
                     std::move(callback)));
#else
  snapshot_.starting = false;
  snapshot_.last_error = "内置 Mihomo 托管目前仅支持 Windows";
  NotifyStateChanged();
  if (callback) {
    std::move(callback).Run(BuildStatusDict());
  }
#endif
}

void MdrMihomoService::OnLaunchComplete(uint64_t launch_gen,
                                        StatusCallback callback,
                                        LaunchResult result) {
  if (shutting_down_ || launch_gen != launch_generation_) {
    if (result.process.IsValid()) {
      result.process.Terminate(0, /*wait=*/false);
    }
    if (callback) {
      std::move(callback).Run(BuildStatusDict());
    }
    return;
  }

  if (!result.ok) {
    snapshot_.starting = false;
    snapshot_.running = false;
    snapshot_.connected = false;
    snapshot_.elevated = false;
    snapshot_.pid = 0;
    snapshot_.last_error = result.error;
    // If UAC elevation for TUN failed/cancelled, reset TUN toggle so UI stays honest.
    if (snapshot_.tun_enabled) {
      snapshot_.tun_enabled = false;
      if (PrefService* prefs = profile_ ? profile_->GetPrefs() : nullptr) {
        prefs->SetBoolean(prefs::kMdrProxyTunEnabled, false);
      }
    }
    NotifyStateChanged();
    if (callback) {
      std::move(callback).Run(BuildStatusDict());
    }
    return;
  }

  child_process_ = std::move(result.process);
#if BUILDFLAG(IS_WIN)
  job_handle_ = std::move(result.job_handle);
  elevated_process_handle_ = std::move(result.elevated_process_handle);
#endif

  snapshot_.mixed_port = result.mixed_port;
  snapshot_.controller_port = result.controller_port;
  snapshot_.endpoint = GetEffectiveEndpoint();
  snapshot_.running = true;
  snapshot_.starting = true;
  snapshot_.elevated = result.elevated;
  snapshot_.pid = result.pid;
  snapshot_.last_error.clear();
  last_upload_total_ = -1;
  last_download_total_ = -1;
  last_traffic_ts_ = base::TimeTicks();

  // Apply configured Browser Proxy / System Proxy immediately once port is known.
  ApplyBrowserProxyPref(snapshot_.browser_proxy);
  if (snapshot_.system_proxy) {
    ApplyWindowsSystemProxy(true);
  }

  NotifyStateChanged();
  StartReadinessProbe(launch_gen, 0);

  if (callback) {
    std::move(callback).Run(BuildStatusDict());
  }
}

void MdrMihomoService::StartReadinessProbe(uint64_t launch_gen, int attempt) {
  if (shutting_down_ || launch_gen != launch_generation_ || !snapshot_.running) {
    return;
  }
  CheckProcessAlive();
  if (!snapshot_.running) {
    return;
  }

  MdrHttpGateway* gateway = core_ ? core_->http_gateway() : nullptr;
  if (!gateway) {
    return;
  }

  MdrHttpRequest req;
  req.method = "GET";
  req.url = GetEffectiveEndpoint() + "/version";
  req.timeout_ms = 1200;
  const std::string sec = GetEffectiveSecret();
  if (!sec.empty()) {
    req.headers.emplace_back("Authorization", "Bearer " + sec);
  }

  gateway->SendRequest(
      std::move(req),
      base::BindOnce(&MdrMihomoService::OnReadinessResponse,
                     weak_ptr_factory_.GetWeakPtr(), launch_gen, attempt));
}

void MdrMihomoService::OnReadinessResponse(uint64_t launch_gen,
                                           int attempt,
                                           MdrHttpResponse resp) {
  if (shutting_down_ || launch_gen != launch_generation_ || !snapshot_.running) {
    return;
  }

  if (resp.status >= 200 && resp.status < 300) {
    snapshot_.starting = false;
    snapshot_.connected = true;
    snapshot_.last_error.clear();
    if (auto parsed = base::JSONReader::ReadDict(
            resp.body, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
      if (const std::string* ver = parsed->FindString("version")) {
        snapshot_.version = *ver;
      }
    }
    UpdatePollingTimer();
    pending_selection_restore_ = true;
    PollControllerOnce();
    NotifyStateChanged();
    return;
  }

  if (attempt + 1 < kMaxReadinessAttempts) {
    base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(
        FROM_HERE,
        base::BindOnce(&MdrMihomoService::StartReadinessProbe,
                       weak_ptr_factory_.GetWeakPtr(), launch_gen, attempt + 1),
        base::Milliseconds(220));
    return;
  }

  snapshot_.starting = false;
  snapshot_.connected = false;
  snapshot_.last_error = "内置 Mihomo 启动后控制器无响应，请查看内核日志";
  UpdatePollingTimer();
  NotifyStateChanged();
}

void MdrMihomoService::CheckProcessAlive() {
  if (!IsBuiltinMode() || !snapshot_.running) {
    return;
  }
  bool alive = false;
#if BUILDFLAG(IS_WIN)
  if (child_process_.IsValid()) {
    alive = (::WaitForSingleObject(child_process_.Handle(), 0) == WAIT_TIMEOUT);
  } else if (elevated_process_handle_.is_valid()) {
    alive = (::WaitForSingleObject(elevated_process_handle_.Get(), 0) ==
             WAIT_TIMEOUT);
  }
#else
  alive = child_process_.IsValid();
#endif

  if (!alive) {
    child_process_.Close();
#if BUILDFLAG(IS_WIN)
    job_handle_.Close();
    elevated_process_handle_.Close();
#endif
    snapshot_.running = false;
    snapshot_.starting = false;
    snapshot_.connected = false;
    snapshot_.elevated = false;
    snapshot_.pid = 0;
    snapshot_.upload_bps = 0;
    snapshot_.download_bps = 0;
    if (snapshot_.last_error.empty()) {
      snapshot_.last_error = "内置 Mihomo 进程已意外退出，请检查 YAML 配置或日志";
    }
    ApplyBrowserProxyPref(false);
    RestoreWindowsSystemProxy();
    UpdatePollingTimer();
    NotifyStateChanged();
  }
}

void MdrMihomoService::TerminateManagedProcess(bool allow_uac_kill) {
#if BUILDFLAG(IS_WIN)
  if (job_handle_.is_valid()) {
    ::TerminateJobObject(job_handle_.Get(), 0);
    job_handle_.Close();
  }
  if (child_process_.IsValid()) {
    child_process_.Terminate(0, /*wait=*/false);
    child_process_.Close();
  }
  if (elevated_process_handle_.is_valid()) {
    const DWORD pid = ::GetProcessId(elevated_process_handle_.Get());
    const bool still_running =
        (::WaitForSingleObject(elevated_process_handle_.Get(), 0) ==
         WAIT_TIMEOUT);
    if (still_running) {
      if (!::TerminateProcess(elevated_process_handle_.Get(), 0) &&
          allow_uac_kill && pid > 0) {
        std::wstring args = L"/F /PID " + base::NumberToWString(pid);
        SHELLEXECUTEINFOW sei = {};
        sei.cbSize = sizeof(sei);
        sei.fMask = SEE_MASK_FLAG_NO_UI;
        sei.lpVerb = L"runas";
        sei.lpFile = L"taskkill.exe";
        sei.lpParameters = args.c_str();
        sei.nShow = SW_HIDE;
        ::ShellExecuteExW(&sei);
      }
    }
    elevated_process_handle_.Close();
  }
#else
  if (child_process_.IsValid()) {
    child_process_.Terminate(0, /*wait=*/false);
    child_process_.Close();
  }
#endif
}

void MdrMihomoService::Stop(StatusCallback callback) {
  ++launch_generation_;
  poll_timer_.Stop();
  ApplyBrowserProxyPref(false);
  RestoreWindowsSystemProxy();

  // If elevated with TUN enabled, first politely tell Mihomo to disable TUN
  // before terminating so the Wintun interface tears down cleanly.
  const bool was_elevated_tun =
      snapshot_.running && snapshot_.elevated && snapshot_.tun_enabled &&
      snapshot_.connected;
  if (was_elevated_tun && core_ && core_->http_gateway()) {
    MdrHttpRequest req;
    req.method = "PATCH";
    req.url = GetEffectiveEndpoint() + "/configs";
    req.timeout_ms = 1200;
    req.body = "{\"tun\":{\"enable\":false}}";
    const std::string sec = GetEffectiveSecret();
    if (!sec.empty()) {
      req.headers.emplace_back("Authorization", "Bearer " + sec);
    }
    core_->http_gateway()->SendRequest(
        std::move(req),
        base::BindOnce(
            [](base::WeakPtr<MdrMihomoService> self, StatusCallback cb,
               MdrHttpResponse) {
              if (!self) {
                return;
              }
              self->TerminateManagedProcess(/*allow_uac_kill=*/true);
              self->snapshot_.running = false;
              self->snapshot_.starting = false;
              self->snapshot_.connected = false;
              self->snapshot_.elevated = false;
              self->snapshot_.pid = 0;
              self->snapshot_.upload_bps = 0;
              self->snapshot_.download_bps = 0;
              self->snapshot_.connection_count = 0;
              self->snapshot_.last_error.clear();
              self->NotifyStateChanged();
              if (cb) {
                std::move(cb).Run(self->BuildStatusDict());
              }
            },
            weak_ptr_factory_.GetWeakPtr(), std::move(callback)));
    return;
  }

  TerminateManagedProcess(/*allow_uac_kill=*/true);
  snapshot_.running = false;
  snapshot_.starting = false;
  snapshot_.connected = false;
  snapshot_.elevated = false;
  snapshot_.pid = 0;
  snapshot_.upload_bps = 0;
  snapshot_.download_bps = 0;
  snapshot_.connection_count = 0;
  snapshot_.last_error.clear();
  NotifyStateChanged();

  if (callback) {
    std::move(callback).Run(BuildStatusDict());
  }
}

void MdrMihomoService::Restart(StatusCallback callback) {
  Start(std::nullopt, std::nullopt, std::move(callback));
}

void MdrMihomoService::ApplyProfileYaml(const std::string& yaml_text,
                                        bool start_if_stopped,
                                        StatusCallback callback) {
  if (!IsBuiltinMode()) {
    // External mode: push raw YAML straight to the configured external controller.
    MdrHttpGateway* gateway = core_ ? core_->http_gateway() : nullptr;
    if (!gateway) {
      base::DictValue out;
      out.Set("ok", false);
      out.Set("status", 0);
      out.Set("error", "HTTP gateway unavailable");
      out.Set("coreStatus", BuildStatusDict());
      if (callback) {
        std::move(callback).Run(std::move(out));
      }
      return;
    }
    MdrHttpRequest req;
    req.method = "PUT";
    req.url = GetEffectiveEndpoint() + "/configs?force=true";
    req.timeout_ms = 15000;
    const std::string sec = GetEffectiveSecret();
    if (!sec.empty()) {
      req.headers.emplace_back("Authorization", "Bearer " + sec);
    }
    base::DictValue body;
    body.Set("payload", yaml_text);
    req.body = base::WriteJson(body).value_or("{}");
    gateway->SendRequest(
        std::move(req),
        base::BindOnce(
            [](base::WeakPtr<MdrMihomoService> self, StatusCallback cb,
               MdrHttpResponse resp) {
              base::DictValue out;
              const bool ok =
                  resp.status >= 200 && resp.status < 300 && resp.error.empty();
              out.Set("ok", ok);
              out.Set("status", resp.status);
              if (!resp.error.empty()) {
                out.Set("error", resp.error);
              } else if (!ok && !resp.body.empty()) {
                out.Set("error", resp.body);
              }
              if (self) {
                self->PollControllerOnce();
                out.Set("coreStatus", self->BuildStatusDict());
              }
              if (cb) {
                std::move(cb).Run(std::move(out));
              }
            },
            weak_ptr_factory_.GetWeakPtr(), std::move(callback)));
    return;
  }

  // Built-in mode: persist profile_active.yaml + merged runtime_config.yaml.
  const std::string merged_yaml = BuildRuntimeYaml(
      yaml_text, snapshot_.mixed_port, snapshot_.controller_port,
      runtime_secret_, snapshot_.allow_lan, snapshot_.ipv6,
      snapshot_.tun_enabled, preferred_mode_);

  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE,
      {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
       base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
      base::BindOnce(
          [](base::FilePath home_dir, base::FilePath active_path,
             base::FilePath runtime_path, std::string raw_yaml,
             std::string merged) -> bool {
            if (!base::CreateDirectory(home_dir)) {
              return false;
            }
            const bool a = base::WriteFile(active_path, raw_yaml);
            const bool b = base::WriteFile(runtime_path, merged);
            return a && b;
          },
          home_dir_, active_profile_path_, runtime_config_path_, yaml_text,
          merged_yaml),
      base::BindOnce(
          [](base::WeakPtr<MdrMihomoService> self, std::string merged,
             bool start_if_stopped, StatusCallback cb, bool written) {
            if (!self) {
              return;
            }
            if (!written) {
              base::DictValue out;
              out.Set("ok", false);
              out.Set("status", 0);
              out.Set("error", "写入 Mihomo 配置文件失败");
              out.Set("coreStatus", self->BuildStatusDict());
              if (cb) {
                std::move(cb).Run(std::move(out));
              }
              return;
            }

            if (self->snapshot_.running && self->snapshot_.connected &&
                self->core_ && self->core_->http_gateway()) {
              MdrHttpRequest req;
              req.method = "PUT";
              req.url = self->GetEffectiveEndpoint() + "/configs?force=true";
              req.timeout_ms = 15000;
              const std::string sec = self->GetEffectiveSecret();
              if (!sec.empty()) {
                req.headers.emplace_back("Authorization", "Bearer " + sec);
              }
              base::DictValue body;
              body.Set("payload", merged);
              req.body = base::WriteJson(body).value_or("{}");
              self->core_->http_gateway()->SendRequest(
                  std::move(req),
                  base::BindOnce(
                      [](base::WeakPtr<MdrMihomoService> inner,
                         StatusCallback done_cb, MdrHttpResponse resp) {
                        base::DictValue out;
                        const bool ok = resp.status >= 200 &&
                                        resp.status < 300 &&
                                        resp.error.empty();
                        out.Set("ok", ok);
                        out.Set("status", resp.status);
                        if (!resp.error.empty()) {
                          out.Set("error", resp.error);
                        } else if (!ok && !resp.body.empty()) {
                          out.Set("error", resp.body);
                        }
                        if (inner) {
                          if (ok) {
                            inner->snapshot_.last_error.clear();
                            inner->pending_selection_restore_ = true;
                            inner->PollControllerOnce();
                          }
                          out.Set("coreStatus", inner->BuildStatusDict());
                        }
                        if (done_cb) {
                          std::move(done_cb).Run(std::move(out));
                        }
                      },
                      self->weak_ptr_factory_.GetWeakPtr(), std::move(cb)));
              return;
            }

            if (start_if_stopped) {
              self->Start(
                  std::nullopt, std::nullopt,
                  base::BindOnce(
                      [](StatusCallback done_cb, base::DictValue status) {
                        base::DictValue out;
                        const bool started =
                            status.FindBool("running").value_or(false);
                        out.Set("ok", started);
                        out.Set("status", started ? 200 : 0);
                        if (const std::string* err =
                                status.FindString("lastError");
                            !started && err && !err->empty()) {
                          out.Set("error", *err);
                        }
                        out.Set("coreStatus", std::move(status));
                        if (done_cb) {
                          std::move(done_cb).Run(std::move(out));
                        }
                      },
                      std::move(cb)));
              return;
            }

            base::DictValue out;
            out.Set("ok", true);
            out.Set("status", 200);
            out.Set("coreStatus", self->BuildStatusDict());
            if (cb) {
              std::move(cb).Run(std::move(out));
            }
          },
          weak_ptr_factory_.GetWeakPtr(), merged_yaml, start_if_stopped,
          std::move(callback)));
}

void MdrMihomoService::UpdateSettings(const base::DictValue& patch,
                                      StatusCallback callback) {
  PrefService* prefs = profile_ ? profile_->GetPrefs() : nullptr;
  bool needs_restart = false;
  std::optional<bool> tun_change;
  std::optional<bool> browser_proxy_change;
  std::optional<bool> system_proxy_change;
  bool switched_to_external = false;
  bool switched_to_builtin = false;

  if (const std::string* core_mode = patch.FindString("coreMode")) {
    if (*core_mode == "builtin" || *core_mode == "external") {
      if (*core_mode != snapshot_.core_mode) {
        if (*core_mode == "external") {
          switched_to_external = true;
        } else {
          switched_to_builtin = true;
        }
        snapshot_.core_mode = *core_mode;
        if (prefs) {
          prefs->SetString(prefs::kMdrProxyCoreMode, *core_mode);
        }
      }
    }
  }
  if (const std::string* ep = patch.FindString("endpoint")) {
    if (prefs && !ep->empty()) {
      prefs->SetString(prefs::kMdrProxyEndpoint, TrimTrailingSlash(*ep));
    }
  }
  if (const std::string* sec = patch.FindString("secret")) {
    // Allow explicit empty string to clear a previously saved secret.
    if (prefs) {
      prefs->SetString(prefs::kMdrProxySecret, *sec);
    }
  }
  if (auto mp = patch.FindInt("mixedPort")) {
    const int clamped = std::clamp(*mp, 1024, 65500);
    if (clamped != snapshot_.mixed_port) {
      snapshot_.mixed_port = clamped;
      if (prefs) {
        prefs->SetInteger(prefs::kMdrProxyMixedPort, clamped);
      }
      if (snapshot_.running && IsBuiltinMode()) {
        needs_restart = true;
      }
    }
  }
  if (auto cp = patch.FindInt("controllerPort")) {
    const int clamped = std::clamp(*cp, 1024, 65500);
    if (clamped != snapshot_.controller_port) {
      snapshot_.controller_port = clamped;
      if (prefs) {
        prefs->SetInteger(prefs::kMdrProxyControllerPort, clamped);
      }
      if (snapshot_.running && IsBuiltinMode()) {
        needs_restart = true;
      }
    }
  }
  if (auto bp = patch.FindBool("browserProxy")) {
    if (*bp != snapshot_.browser_proxy) {
      snapshot_.browser_proxy = *bp;
      if (prefs) {
        prefs->SetBoolean(prefs::kMdrProxyBrowserProxy, *bp);
      }
      browser_proxy_change = *bp;
    }
  }
  if (auto sp = patch.FindBool("systemProxy")) {
    if (*sp != snapshot_.system_proxy) {
      snapshot_.system_proxy = *sp;
      if (prefs) {
        prefs->SetBoolean(prefs::kMdrProxySystemProxy, *sp);
      }
      system_proxy_change = *sp;
    }
  }
  if (auto tun = patch.FindBool("tunEnabled")) {
    if (*tun != snapshot_.tun_enabled) {
      tun_change = *tun;
    }
  }
  if (auto lan = patch.FindBool("allowLan")) {
    if (*lan != snapshot_.allow_lan) {
      snapshot_.allow_lan = *lan;
      if (prefs) {
        prefs->SetBoolean(prefs::kMdrProxyAllowLan, *lan);
      }
      if (snapshot_.running && IsBuiltinMode()) {
        needs_restart = true;
      }
    }
  }
  if (auto ipv6 = patch.FindBool("ipv6")) {
    if (*ipv6 != snapshot_.ipv6) {
      snapshot_.ipv6 = *ipv6;
      if (prefs) {
        prefs->SetBoolean(prefs::kMdrProxyIpv6, *ipv6);
      }
      if (snapshot_.running && IsBuiltinMode()) {
        needs_restart = true;
      }
    }
  }
  if (auto auto_start = patch.FindBool("autoStart")) {
    snapshot_.auto_start = *auto_start;
    if (prefs) {
      prefs->SetBoolean(prefs::kMdrProxyAutoStart, *auto_start);
    }
  }
  if (auto keep_alive = patch.FindBool("keepAlive")) {
    snapshot_.keep_alive = *keep_alive;
    if (prefs) {
      prefs->SetBoolean(prefs::kMdrProxyKeepAlive, *keep_alive);
    }
  }

  snapshot_.endpoint = GetEffectiveEndpoint();

  if (switched_to_external) {
    Stop(base::BindOnce(
        [](base::WeakPtr<MdrMihomoService> self, StatusCallback cb,
           base::DictValue) {
          if (!self) {
            return;
          }
          self->UpdatePollingTimer();
          self->PollControllerOnce();
          self->NotifyStateChanged();
          if (cb) {
            std::move(cb).Run(self->BuildStatusDict());
          }
        },
        weak_ptr_factory_.GetWeakPtr(), std::move(callback)));
    return;
  }

  if (browser_proxy_change.has_value() && snapshot_.running && IsBuiltinMode()) {
    ApplyBrowserProxyPref(*browser_proxy_change);
  }
  if (system_proxy_change.has_value() && snapshot_.running && IsBuiltinMode()) {
    ApplyWindowsSystemProxy(*system_proxy_change);
  }

  if (tun_change.has_value()) {
    SetTunEnabled(*tun_change, std::move(callback));
    return;
  }

  if (needs_restart) {
    Restart(std::move(callback));
    return;
  }

  if (switched_to_builtin) {
    snapshot_.connected = false;
    UpdatePollingTimer();
  } else if (!IsBuiltinMode()) {
    UpdatePollingTimer();
    PollControllerOnce();
  }

  NotifyStateChanged();
  if (callback) {
    std::move(callback).Run(BuildStatusDict());
  }
}

void MdrMihomoService::SetBrowserProxyEnabled(bool enabled) {
  snapshot_.browser_proxy = enabled;
  if (PrefService* prefs = profile_ ? profile_->GetPrefs() : nullptr) {
    prefs->SetBoolean(prefs::kMdrProxyBrowserProxy, enabled);
  }
  if (snapshot_.running && IsBuiltinMode()) {
    ApplyBrowserProxyPref(enabled);
  }
  NotifyStateChanged();
}

void MdrMihomoService::SetSystemProxyEnabled(bool enabled) {
  snapshot_.system_proxy = enabled;
  if (PrefService* prefs = profile_ ? profile_->GetPrefs() : nullptr) {
    prefs->SetBoolean(prefs::kMdrProxySystemProxy, enabled);
  }
  if (snapshot_.running && IsBuiltinMode()) {
    ApplyWindowsSystemProxy(enabled);
  } else if (!enabled) {
    RestoreWindowsSystemProxy();
  }
  NotifyStateChanged();
}

void MdrMihomoService::SetTunEnabled(bool enabled, StatusCallback callback) {
  if (PrefService* prefs = profile_ ? profile_->GetPrefs() : nullptr) {
    prefs->SetBoolean(prefs::kMdrProxyTunEnabled, enabled);
  }
  snapshot_.tun_enabled = enabled;

  if (!IsBuiltinMode() || !snapshot_.running) {
    NotifyStateChanged();
    if (callback) {
      std::move(callback).Run(BuildStatusDict());
    }
    return;
  }

  if (!enabled) {
    // Disabling TUN can be done live with zero UAC prompt via PATCH /configs.
    if (core_ && core_->http_gateway() && snapshot_.connected) {
      MdrHttpRequest req;
      req.method = "PATCH";
      req.url = GetEffectiveEndpoint() + "/configs";
      req.timeout_ms = 3000;
      req.body = "{\"tun\":{\"enable\":false}}";
      const std::string sec = GetEffectiveSecret();
      if (!sec.empty()) {
        req.headers.emplace_back("Authorization", "Bearer " + sec);
      }
      core_->http_gateway()->SendRequest(
          std::move(req),
          base::BindOnce(
              [](base::WeakPtr<MdrMihomoService> self, StatusCallback cb,
                 MdrHttpResponse) {
                if (self) {
                  self->NotifyStateChanged();
                  if (cb) {
                    std::move(cb).Run(self->BuildStatusDict());
                  }
                }
              },
              weak_ptr_factory_.GetWeakPtr(), std::move(callback)));
      return;
    }
    NotifyStateChanged();
    if (callback) {
      std::move(callback).Run(BuildStatusDict());
    }
    return;
  }

  // Enabling TUN: if already running elevated, live-PATCH /configs!
  if (snapshot_.elevated && core_ && core_->http_gateway() &&
      snapshot_.connected) {
    MdrHttpRequest req;
    req.method = "PATCH";
    req.url = GetEffectiveEndpoint() + "/configs";
    req.timeout_ms = 3000;
    base::DictValue tun_obj;
    tun_obj.Set("enable", true);
    tun_obj.Set("stack", "mixed");
    tun_obj.Set("auto-route", true);
    tun_obj.Set("auto-detect-interface", true);
    base::ListValue hijack;
    hijack.Append("any:53");
    hijack.Append("tcp://any:53");
    tun_obj.Set("dns-hijack", std::move(hijack));
    if (snapshot_.ipv6) {
      base::ListValue inet6;
      inet6.Append("fdfe:dcba:9876::1/126");
      tun_obj.Set("inet6-address", std::move(inet6));
    }
    base::DictValue patch_body;
    patch_body.Set("tun", std::move(tun_obj));
    req.body = base::WriteJson(patch_body).value_or("{}");
    const std::string sec = GetEffectiveSecret();
    if (!sec.empty()) {
      req.headers.emplace_back("Authorization", "Bearer " + sec);
    }
    core_->http_gateway()->SendRequest(
        std::move(req),
        base::BindOnce(
            [](base::WeakPtr<MdrMihomoService> self, StatusCallback cb,
               MdrHttpResponse resp) {
              if (self) {
                if (resp.status < 200 || resp.status >= 300) {
                  self->snapshot_.last_error =
                      "开启 TUN 失败: " +
                      (!resp.error.empty() ? resp.error : resp.body);
                }
                self->NotifyStateChanged();
                if (cb) {
                  std::move(cb).Run(self->BuildStatusDict());
                }
              }
            },
            weak_ptr_factory_.GetWeakPtr(), std::move(callback)));
    return;
  }

  // Not yet elevated: restart Mihomo via UAC ("runas") with tun.enable=true.
  Start(std::nullopt, true, std::move(callback));
}

void MdrMihomoService::SwitchMode(const std::string& mode,
                                  StatusCallback callback) {
  const std::string clean = base::ToLowerASCII(mode);
  if (clean != "rule" && clean != "global" && clean != "direct") {
    if (callback) {
      std::move(callback).Run(BuildStatusDict());
    }
    return;
  }
  MdrHttpGateway* gateway = core_ ? core_->http_gateway() : nullptr;
  if (!gateway) {
    if (callback) {
      std::move(callback).Run(BuildStatusDict());
    }
    return;
  }

  MdrHttpRequest req;
  req.method = "PATCH";
  req.url = GetEffectiveEndpoint() + "/configs";
  req.timeout_ms = 3000;
  base::DictValue body;
  body.Set("mode", clean);
  req.body = base::WriteJson(body).value_or("{}");
  const std::string sec = GetEffectiveSecret();
  if (!sec.empty()) {
    req.headers.emplace_back("Authorization", "Bearer " + sec);
  }

  gateway->SendRequest(
      std::move(req),
      base::BindOnce(
          [](base::WeakPtr<MdrMihomoService> self, std::string target_mode,
             StatusCallback cb, MdrHttpResponse resp) {
            if (!self) {
              return;
            }
            if (resp.status >= 200 && resp.status < 300) {
              self->snapshot_.mode = target_mode;
              self->SavePreferredModePref(target_mode);
              self->CloseActiveConnections();
              self->PollControllerOnce();
              self->NotifyStateChanged();
            }
            if (cb) {
              std::move(cb).Run(self->BuildStatusDict());
            }
          },
          weak_ptr_factory_.GetWeakPtr(), clean, std::move(callback)));
}

void MdrMihomoService::SelectNode(const std::string& group,
                                  const std::string& node,
                                  StatusCallback callback) {
  MdrHttpGateway* gateway = core_ ? core_->http_gateway() : nullptr;
  if (!gateway || group.empty() || node.empty()) {
    if (callback) {
      std::move(callback).Run(BuildStatusDict());
    }
    return;
  }

  MdrHttpRequest req;
  req.method = "PUT";
  req.url = GetEffectiveEndpoint() + "/proxies/" +
            base::EscapeQueryParamValue(group, /*use_plus=*/false);
  req.timeout_ms = 4000;
  base::DictValue body;
  body.Set("name", node);
  req.body = base::WriteJson(body).value_or("{}");
  const std::string sec = GetEffectiveSecret();
  if (!sec.empty()) {
    req.headers.emplace_back("Authorization", "Bearer " + sec);
  }

  gateway->SendRequest(
      std::move(req),
      base::BindOnce(
          [](base::WeakPtr<MdrMihomoService> self, std::string grp,
             std::string nd, StatusCallback cb, MdrHttpResponse resp) {
            if (!self) {
              return;
            }
            if (resp.status >= 200 && resp.status < 300) {
              self->SaveSelectedNodePref(grp, nd);
              self->CloseActiveConnections();
              if (grp == self->snapshot_.active_group ||
                  self->snapshot_.active_group.empty()) {
                self->snapshot_.active_group = grp;
                self->snapshot_.active_group_now = nd;
                self->snapshot_.active_node = nd;
              }
              self->PollControllerOnce();
              self->NotifyStateChanged();
            }
            if (cb) {
              std::move(cb).Run(self->BuildStatusDict());
            }
          },
          weak_ptr_factory_.GetWeakPtr(), group, node, std::move(callback)));
}

std::string MdrMihomoService::CopyTerminalProxyCommand(
    const std::string& shell) const {
  const std::string port = base::NumberToString(snapshot_.mixed_port);
  const std::string lower = base::ToLowerASCII(shell);
  std::string cmd;
  if (lower == "cmd") {
    cmd = "set http_proxy=http://127.0.0.1:" + port +
          " & set https_proxy=http://127.0.0.1:" + port +
          " & set all_proxy=socks5://127.0.0.1:" + port;
  } else if (lower == "bash" || lower == "sh" || lower == "zsh") {
    cmd = "export http_proxy=http://127.0.0.1:" + port +
          " https_proxy=http://127.0.0.1:" + port +
          " all_proxy=socks5://127.0.0.1:" + port;
  } else {
    cmd = "$env:HTTP_PROXY=\"http://127.0.0.1:" + port +
          "\"; $env:HTTPS_PROXY=\"http://127.0.0.1:" + port +
          "\"; $env:ALL_PROXY=\"socks5://127.0.0.1:" + port + "\"";
  }

  ui::ScopedClipboardWriter writer(ui::ClipboardBuffer::kCopyPaste);
  writer.WriteText(base::UTF8ToUTF16(cmd));
  return cmd;
}

void MdrMihomoService::ReadRecentLogs(LogsCallback callback) {
  base::ThreadPool::PostTaskAndReplyWithResult(
      FROM_HERE,
      {base::MayBlock(), base::TaskPriority::USER_VISIBLE,
       base::TaskShutdownBehavior::CONTINUE_ON_SHUTDOWN},
      base::BindOnce(&ReadTailOfFileBlocking, log_file_path_, 64 * 1024, 240),
      std::move(callback));
}

void MdrMihomoService::ApplyBrowserProxyPref(bool enable) {
  PrefService* prefs = profile_ ? profile_->GetPrefs() : nullptr;
  if (!prefs) {
    return;
  }
  if (enable && snapshot_.running && IsBuiltinMode()) {
    const std::string p = base::NumberToString(snapshot_.mixed_port);
    const std::string server = "http=127.0.0.1:" + p + ";https=127.0.0.1:" + p +
                               ";socks=127.0.0.1:" + p;
    prefs->SetDict(
        proxy_config::prefs::kProxy,
        ProxyConfigDictionary::CreateFixedServers(server, kDefaultBypassList));
    browser_proxy_applied_ = true;
  } else if (browser_proxy_applied_) {
    prefs->ClearPref(proxy_config::prefs::kProxy);
    browser_proxy_applied_ = false;
  }
}

void MdrMihomoService::ApplyWindowsSystemProxy(bool enable) {
#if BUILDFLAG(IS_WIN)
  if (!enable) {
    RestoreWindowsSystemProxy();
    return;
  }

  HKEY key = nullptr;
  if (::RegOpenKeyExW(
          HKEY_CURRENT_USER,
          L"Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings", 0,
          KEY_READ | KEY_WRITE, &key) != ERROR_SUCCESS) {
    return;
  }

  if (!sys_proxy_backup_.captured) {
    DWORD val = 0;
    DWORD sz = sizeof(val);
    if (::RegQueryValueExW(key, L"ProxyEnable", nullptr, nullptr,
                           reinterpret_cast<LPBYTE>(&val),
                           &sz) == ERROR_SUCCESS) {
      sys_proxy_backup_.proxy_enable = val;
    }

    auto read_reg_str = [&](const wchar_t* name) -> std::wstring {
      DWORD bytes = 0;
      DWORD type = 0;
      if (::RegQueryValueExW(key, name, nullptr, &type, nullptr, &bytes) !=
              ERROR_SUCCESS ||
          (type != REG_SZ && type != REG_EXPAND_SZ) || bytes < sizeof(wchar_t)) {
        return {};
      }
      std::wstring buf(bytes / sizeof(wchar_t), L'\0');
      if (::RegQueryValueExW(key, name, nullptr, &type,
                             reinterpret_cast<LPBYTE>(buf.data()),
                             &bytes) != ERROR_SUCCESS) {
        return {};
      }
      while (!buf.empty() && buf.back() == L'\0') {
        buf.pop_back();
      }
      return buf;
    };
    sys_proxy_backup_.proxy_server = read_reg_str(L"ProxyServer");
    sys_proxy_backup_.proxy_override = read_reg_str(L"ProxyOverride");
    sys_proxy_backup_.captured = true;
  }

  const DWORD enable_val = 1;
  const std::wstring server =
      L"127.0.0.1:" + base::NumberToWString(snapshot_.mixed_port);
  const std::wstring override_str = base::UTF8ToWide(kDefaultBypassList);

  ::RegSetValueExW(key, L"ProxyEnable", 0, REG_DWORD,
                   reinterpret_cast<const BYTE*>(&enable_val),
                   sizeof(enable_val));
  ::RegSetValueExW(
      key, L"ProxyServer", 0, REG_SZ,
      reinterpret_cast<const BYTE*>(server.c_str()),
      static_cast<DWORD>((server.size() + 1) * sizeof(wchar_t)));
  ::RegSetValueExW(
      key, L"ProxyOverride", 0, REG_SZ,
      reinterpret_cast<const BYTE*>(override_str.c_str()),
      static_cast<DWORD>((override_str.size() + 1) * sizeof(wchar_t)));
  ::RegCloseKey(key);

  ::InternetSetOptionW(nullptr, INTERNET_OPTION_SETTINGS_CHANGED, nullptr, 0);
  ::InternetSetOptionW(nullptr, INTERNET_OPTION_REFRESH, nullptr, 0);
  system_proxy_applied_ = true;
#endif
}

void MdrMihomoService::RestoreWindowsSystemProxy() {
#if BUILDFLAG(IS_WIN)
  if (!system_proxy_applied_) {
    return;
  }
  system_proxy_applied_ = false;

  HKEY key = nullptr;
  if (::RegOpenKeyExW(
          HKEY_CURRENT_USER,
          L"Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings", 0,
          KEY_WRITE, &key) != ERROR_SUCCESS) {
    return;
  }

  const DWORD restore_enable =
      sys_proxy_backup_.captured ? sys_proxy_backup_.proxy_enable : 0;
  ::RegSetValueExW(key, L"ProxyEnable", 0, REG_DWORD,
                   reinterpret_cast<const BYTE*>(&restore_enable),
                   sizeof(restore_enable));

  if (sys_proxy_backup_.captured && !sys_proxy_backup_.proxy_server.empty()) {
    const std::wstring& srv = sys_proxy_backup_.proxy_server;
    ::RegSetValueExW(key, L"ProxyServer", 0, REG_SZ,
                     reinterpret_cast<const BYTE*>(srv.c_str()),
                     static_cast<DWORD>((srv.size() + 1) * sizeof(wchar_t)));
  } else {
    ::RegDeleteValueW(key, L"ProxyServer");
  }

  if (sys_proxy_backup_.captured && !sys_proxy_backup_.proxy_override.empty()) {
    const std::wstring& ov = sys_proxy_backup_.proxy_override;
    ::RegSetValueExW(key, L"ProxyOverride", 0, REG_SZ,
                     reinterpret_cast<const BYTE*>(ov.c_str()),
                     static_cast<DWORD>((ov.size() + 1) * sizeof(wchar_t)));
  }
  ::RegCloseKey(key);

  ::InternetSetOptionW(nullptr, INTERNET_OPTION_SETTINGS_CHANGED, nullptr, 0);
  ::InternetSetOptionW(nullptr, INTERNET_OPTION_REFRESH, nullptr, 0);
  sys_proxy_backup_ = SystemProxyBackup{};
#endif
}

void MdrMihomoService::UpdatePollingTimer() {
  if (shutting_down_) {
    poll_timer_.Stop();
    return;
  }
  const bool should_poll =
      (IsBuiltinMode() && snapshot_.running) || !IsBuiltinMode();
  if (!should_poll) {
    poll_timer_.Stop();
    return;
  }
  const base::TimeDelta interval =
      IsBuiltinMode() ? base::Seconds(2) : base::Seconds(4);
  if (!poll_timer_.IsRunning() || poll_timer_.GetCurrentDelay() != interval) {
    poll_timer_.Start(FROM_HERE, interval, this,
                      &MdrMihomoService::PollControllerOnce);
  }
}

void MdrMihomoService::PollNow() {
  PollControllerOnce();
}

void MdrMihomoService::SavePreferredModePref(const std::string& mode) {
  const std::string clean = base::ToLowerASCII(mode);
  if (!IsBuiltinMode() || !IsValidProxyMode(clean)) {
    return;
  }
  preferred_mode_ = clean;
  if (PrefService* prefs = profile_ ? profile_->GetPrefs() : nullptr) {
    prefs->SetString(prefs::kMdrProxyMode, clean);
  }
}

void MdrMihomoService::SaveSelectedNodePref(const std::string& group,
                                            const std::string& node) {
  if (!IsBuiltinMode() || group.empty() || node.empty()) {
    return;
  }
  PrefService* prefs = profile_ ? profile_->GetPrefs() : nullptr;
  if (!prefs) {
    return;
  }
  ScopedDictPrefUpdate update(prefs, prefs::kMdrProxySelectedNodes);
  base::DictValue& dict = update.Get();
  if (dict.size() >= 128 && !dict.Find(group)) {
    return;
  }
  dict.Set(group, node);
}

void MdrMihomoService::CloseActiveConnections() {
  if (shutting_down_) {
    return;
  }
  MdrHttpGateway* gateway = core_ ? core_->http_gateway() : nullptr;
  if (!gateway) {
    return;
  }
  MdrHttpRequest req;
  req.method = "DELETE";
  req.url = GetEffectiveEndpoint() + "/connections";
  req.timeout_ms = 2500;
  const std::string sec = GetEffectiveSecret();
  if (!sec.empty()) {
    req.headers.emplace_back("Authorization", "Bearer " + sec);
  }
  gateway->SendRequest(std::move(req), base::DoNothing());
}

void MdrMihomoService::RecordExternalModeChange(const std::string& mode) {
  const std::string clean = base::ToLowerASCII(mode);
  if (IsValidProxyMode(clean)) {
    snapshot_.mode = clean;
    SavePreferredModePref(clean);
    CloseActiveConnections();
    NotifyStateChanged();
  }
  PollControllerOnce();
}

void MdrMihomoService::RecordExternalNodeSelection(const std::string& group,
                                                   const std::string& node) {
  if (!group.empty() && !node.empty()) {
    SaveSelectedNodePref(group, node);
    CloseActiveConnections();
  }
  PollControllerOnce();
}

void MdrMihomoService::RestoreSavedSelectionsIfNeeded(
    const base::DictValue& proxies) {
  if (!pending_selection_restore_) {
    return;
  }
  pending_selection_restore_ = false;
  if (!IsBuiltinMode()) {
    return;
  }
  PrefService* prefs = profile_ ? profile_->GetPrefs() : nullptr;
  MdrHttpGateway* gateway = core_ ? core_->http_gateway() : nullptr;
  if (!prefs || !gateway) {
    return;
  }
  const base::DictValue& saved = prefs->GetDict(prefs::kMdrProxySelectedNodes);
  if (saved.empty()) {
    return;
  }

  const std::string endpoint = GetEffectiveEndpoint();
  const std::string secret = GetEffectiveSecret();
  bool dispatched_any = false;

  for (const auto [group, node_val] : saved) {
    if (!node_val.is_string()) {
      continue;
    }
    const std::string& desired_node = node_val.GetString();
    if (desired_node.empty()) {
      continue;
    }
    const base::DictValue* p = proxies.FindDict(group);
    if (!p) {
      continue;
    }
    const std::string* type = p->FindString("type");
    const std::string* current_now = p->FindString("now");
    const base::ListValue* all = p->FindList("all");
    if (!type || *type != "Selector" || !all) {
      continue;
    }
    if (current_now && *current_now == desired_node) {
      continue;  // Already restored by Mihomo's cache.db.
    }
    bool exists_in_group = false;
    for (const base::Value& item : *all) {
      if (item.is_string() && item.GetString() == desired_node) {
        exists_in_group = true;
        break;
      }
    }
    if (!exists_in_group) {
      continue;
    }

    MdrHttpRequest req;
    req.method = "PUT";
    req.url = endpoint + "/proxies/" +
              base::EscapeQueryParamValue(group, /*use_plus=*/false);
    req.timeout_ms = 4000;
    if (!secret.empty()) {
      req.headers.emplace_back("Authorization", "Bearer " + secret);
    }
    base::DictValue body;
    body.Set("name", desired_node);
    req.body = base::WriteJson(body).value_or("{}");
    gateway->SendRequest(std::move(req), base::DoNothing());
    dispatched_any = true;
  }

  if (dispatched_any) {
    base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(
        FROM_HERE,
        base::BindOnce(&MdrMihomoService::PollControllerOnce,
                       weak_ptr_factory_.GetWeakPtr()),
        base::Milliseconds(250));
  }
}

// static
MdrMihomoPrimarySelection MdrMihomoService::ResolvePrimarySelection(
    const base::DictValue& proxies,
    const std::string& mode) {
  auto resolve_chain = [&](const std::string& start) -> std::string {
    std::string cur = start;
    std::vector<std::string> visited;
    visited.reserve(8);
    for (int depth = 0; depth < 8 && !cur.empty(); ++depth) {
      const base::DictValue* entry = proxies.FindDict(cur);
      if (!entry) {
        break;
      }
      const std::string* next = entry->FindString("now");
      if (!next || next->empty()) {
        break;
      }
      if (std::find(visited.begin(), visited.end(), *next) != visited.end()) {
        break;
      }
      visited.push_back(cur);
      cur = *next;
    }
    return cur;
  };

  // In Global mode, traffic always routes through the GLOBAL selector.
  if (base::ToLowerASCII(mode) == "global") {
    if (const base::DictValue* global_grp = proxies.FindDict("GLOBAL")) {
      if (const std::string* now = global_grp->FindString("now");
          now && !now->empty()) {
        MdrMihomoPrimarySelection sel;
        sel.group = "GLOBAL";
        sel.selected_node = *now;
        sel.resolved_node = resolve_chain(*now);
        return sel;
      }
    }
  }

  // Count how many other non-GLOBAL proxy groups reference each group (the
  // primary proxy selector is normally referenced by most service/rule groups).
  std::unordered_map<std::string, int> ref_counts;
  for (const auto [name, val] : proxies) {
    if (name == "GLOBAL") {
      continue;
    }
    const base::DictValue* p = val.GetIfDict();
    if (!p) {
      continue;
    }
    const base::ListValue* all = p->FindList("all");
    if (!all) {
      continue;
    }
    for (const base::Value& entry : *all) {
      if (entry.is_string()) {
        ++ref_counts[entry.GetString()];
      }
    }
  }

  auto score_selector = [&](const std::string& name,
                            const base::ListValue& all,
                            const std::string& resolved_now) -> int {
    int score = 0;
    const std::vector<std::string> tokens = ExtractLowerAsciiTokens(name);
    const bool has_cjk = HasCjkUtf8Bytes(name);

    // Tier 1: Explicit primary selector names (emoji/prefix tolerant).
    if (ContainsAnySubstring(name, {"节点选择", "选择节点"})) {
      score += 1200;
    } else if (!has_cjk && tokens.size() == 1 &&
               (tokens[0] == "proxy" || tokens[0] == "proxies")) {
      score += 1200;
    } else if (ContainsAnySubstring(name, {"手动切换", "手动选择"})) {
      score += 1050;
    } else if (ContainsAnySubstring(name,
                                    {"代理选择", "默认代理", "出口节点"}) ||
               (!has_cjk && tokens.size() == 1 &&
                (tokens[0] == "select" || tokens[0] == "manual" ||
                 tokens[0] == "main" || tokens[0] == "default"))) {
      score += 1000;
    }

    // Penalize direct/reject/adblock/service-specific sub-groups so fallback
    // never latches onto "🎯 全球直连" or "Ⓜ️ 微软服务".
    if (ContainsAnySubstring(
            name, {"全球直连", "直连", "拦截", "广告", "净化", "拒绝", "国内",
                   "大陆"}) ||
        HasAnyToken(tokens,
                    {"direct", "reject", "adblock", "ads", "privacy",
                     "domestic", "china", "cn"})) {
      score -= 600;
    } else if (ContainsAnySubstring(
                   name, {"微软", "苹果", "谷歌", "电报", "油管", "奈飞",
                          "流媒体", "国外媒体", "国内媒体", "哔哩", "游戏",
                          "解锁", "音乐", "网盘", "测速", "故障", "自动"}) ||
               HasAnyToken(tokens,
                           {"microsoft", "bing", "onedrive", "apple", "google",
                            "fcm", "youtube", "telegram", "netflix", "disney",
                            "spotify", "bilibili", "media", "game", "steam",
                            "openai", "chatgpt", "claude", "ai", "github",
                            "paypal", "auto", "fallback"})) {
      score -= 400;
    } else if (ContainsAnySubstring(name, {"漏网之鱼", "兜底"}) ||
               HasAnyToken(tokens, {"final", "match"})) {
      score -= 200;
    }

    // Structural signals: referenced by other rule groups + number of actual
    // leaf outbound proxies + resolving to a non-DIRECT/REJECT outbound.
    if (auto it = ref_counts.find(name); it != ref_counts.end()) {
      score += std::min(it->second * 20, 300);
    }
    int leaf_count = 0;
    for (const base::Value& entry : all) {
      if (!entry.is_string()) {
        continue;
      }
      const std::string& item = entry.GetString();
      if (IsBuiltinDirectOrReject(item)) {
        continue;
      }
      if (const base::DictValue* child = proxies.FindDict(item)) {
        const std::string* child_type = child->FindString("type");
        if (!child_type || !IsGroupProxyType(*child_type)) {
          ++leaf_count;
        }
      }
    }
    score += std::min(leaf_count, 100);
    if (!resolved_now.empty() && !IsBuiltinDirectOrReject(resolved_now)) {
      score += 50;
    }
    return score;
  };

  MdrMihomoPrimarySelection best;
  int best_score = -1000000;

  for (const auto [name, val] : proxies) {
    if (name == "GLOBAL") {
      continue;
    }
    const base::DictValue* p = val.GetIfDict();
    if (!p) {
      continue;
    }
    const std::string* type = p->FindString("type");
    const std::string* now = p->FindString("now");
    const base::ListValue* all = p->FindList("all");
    if (!type || *type != "Selector" || !now || now->empty() || !all) {
      continue;
    }
    const std::string resolved = resolve_chain(*now);
    const int s = score_selector(name, *all, resolved);
    if (best.group.empty() || s > best_score) {
      best_score = s;
      best.group = name;
      best.selected_node = *now;
      best.resolved_node = resolved;
    }
  }

  if (best.group.empty()) {
    if (const base::DictValue* global_grp = proxies.FindDict("GLOBAL")) {
      if (const std::string* now = global_grp->FindString("now");
          now && !now->empty()) {
        best.group = "GLOBAL";
        best.selected_node = *now;
        best.resolved_node = resolve_chain(*now);
      }
    }
  }

  return best;
}

void MdrMihomoService::PollControllerOnce() {
  if (shutting_down_) {
    return;
  }
  if (IsBuiltinMode()) {
    CheckProcessAlive();
    if (!snapshot_.running) {
      return;
    }
  }
  MdrHttpGateway* gateway = core_ ? core_->http_gateway() : nullptr;
  if (!gateway) {
    return;
  }

  const std::string endpoint = GetEffectiveEndpoint();
  const std::string secret = GetEffectiveSecret();

  auto make_get = [&](const std::string& path) {
    MdrHttpRequest req;
    req.method = "GET";
    req.url = endpoint + path;
    req.timeout_ms = 1800;
    if (!secret.empty()) {
      req.headers.emplace_back("Authorization", "Bearer " + secret);
    }
    return req;
  };

  gateway->SendRequest(
      make_get("/configs"),
      base::BindOnce(&MdrMihomoService::OnConfigsPolled,
                     weak_ptr_factory_.GetWeakPtr()));
  gateway->SendRequest(
      make_get("/proxies"),
      base::BindOnce(&MdrMihomoService::OnProxiesPolled,
                     weak_ptr_factory_.GetWeakPtr()));
  gateway->SendRequest(
      make_get("/connections"),
      base::BindOnce(&MdrMihomoService::OnConnectionsPolled,
                     weak_ptr_factory_.GetWeakPtr()));
  if (snapshot_.version.empty()) {
    gateway->SendRequest(
        make_get("/version"),
        base::BindOnce(&MdrMihomoService::OnVersionPolled,
                       weak_ptr_factory_.GetWeakPtr()));
  }
}

void MdrMihomoService::OnConfigsPolled(MdrHttpResponse resp) {
  if (shutting_down_) {
    return;
  }
  if (resp.status < 200 || resp.status >= 300) {
    if (!IsBuiltinMode() && snapshot_.connected) {
      snapshot_.connected = false;
      snapshot_.upload_bps = 0;
      snapshot_.download_bps = 0;
      NotifyStateChanged();
    }
    return;
  }
  if (auto parsed = base::JSONReader::ReadDict(
          resp.body, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
    if (const std::string* m = parsed->FindString("mode")) {
      const std::string lower = base::ToLowerASCII(*m);
      if (IsValidProxyMode(lower) && snapshot_.mode != lower) {
        snapshot_.mode = lower;
        NotifyStateChanged();
      }
    }
  }
}

void MdrMihomoService::OnVersionPolled(MdrHttpResponse resp) {
  if (shutting_down_ || resp.status < 200 || resp.status >= 300) {
    return;
  }
  if (auto parsed = base::JSONReader::ReadDict(
          resp.body, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
    if (const std::string* v = parsed->FindString("version")) {
      snapshot_.version = *v;
    }
  }
}

void MdrMihomoService::OnProxiesPolled(MdrHttpResponse resp) {
  if (shutting_down_) {
    return;
  }
  if (resp.status < 200 || resp.status >= 300) {
    if (snapshot_.connected) {
      snapshot_.connected = false;
      snapshot_.active_group_now = "DIRECT";
      snapshot_.active_node = "DIRECT";
      snapshot_.active_node_delay_ms = -1;
      snapshot_.upload_bps = 0;
      snapshot_.download_bps = 0;
      NotifyStateChanged();
    }
    return;
  }

  snapshot_.connected = true;
  snapshot_.starting = false;

  if (auto parsed = base::JSONReader::ReadDict(
          resp.body, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
    if (const base::DictValue* proxies = parsed->FindDict("proxies")) {
      RestoreSavedSelectionsIfNeeded(*proxies);

      const MdrMihomoPrimarySelection sel =
          ResolvePrimarySelection(*proxies, snapshot_.mode);

      auto lookup_delay = [&](const std::string& node_name) -> int {
        const base::DictValue* nd = proxies->FindDict(node_name);
        if (!nd) {
          return -1;
        }
        if (const base::ListValue* hist = nd->FindList("history")) {
          if (!hist->empty() && hist->back().is_dict()) {
            return hist->back().GetDict().FindInt("delay").value_or(-1);
          }
        }
        return -1;
      };

      if (!sel.group.empty()) {
        snapshot_.active_group = sel.group;
        snapshot_.active_group_now = sel.selected_node;
        snapshot_.active_node =
            !sel.resolved_node.empty() ? sel.resolved_node : sel.selected_node;
        snapshot_.active_node_delay_ms = lookup_delay(snapshot_.active_node);
        if (snapshot_.active_node_delay_ms < 0 &&
            sel.selected_node != snapshot_.active_node) {
          snapshot_.active_node_delay_ms = lookup_delay(sel.selected_node);
        }

        snapshot_.quick_nodes.clear();
        const base::DictValue* grp_dict = proxies->FindDict(sel.group);
        const base::ListValue* best_all =
            grp_dict ? grp_dict->FindList("all") : nullptr;
        if (best_all) {
          for (const base::Value& entry : *best_all) {
            if (snapshot_.quick_nodes.size() >= kMaxQuickNodes) {
              break;
            }
            if (!entry.is_string()) {
              continue;
            }
            MdrMihomoQuickNode qn;
            qn.name = entry.GetString();
            qn.delay_ms = lookup_delay(qn.name);
            if (const base::DictValue* nd = proxies->FindDict(qn.name)) {
              if (const std::string* t = nd->FindString("type")) {
                qn.type = *t;
              }
            }
            snapshot_.quick_nodes.push_back(std::move(qn));
          }
        }
      }
    }
  }

  NotifyStateChanged();
}

void MdrMihomoService::OnConnectionsPolled(MdrHttpResponse resp) {
  if (shutting_down_ || resp.status < 200 || resp.status >= 300) {
    return;
  }
  auto parsed = base::JSONReader::ReadDict(
      resp.body, base::JSON_PARSE_CHROMIUM_EXTENSIONS);
  if (!parsed) {
    return;
  }

  const int64_t up_total = static_cast<int64_t>(
      parsed->FindDouble("uploadTotal").value_or(0.0));
  const int64_t down_total = static_cast<int64_t>(
      parsed->FindDouble("downloadTotal").value_or(0.0));
  const base::TimeTicks now = base::TimeTicks::Now();

  if (!last_traffic_ts_.is_null() && last_download_total_ >= 0) {
    const double dt_sec =
        std::max(0.5, (now - last_traffic_ts_).InSecondsF());
    snapshot_.upload_bps = static_cast<int64_t>(
        std::max<int64_t>(0, up_total - last_upload_total_) / dt_sec);
    snapshot_.download_bps = static_cast<int64_t>(
        std::max<int64_t>(0, down_total - last_download_total_) / dt_sec);
  }
  last_upload_total_ = up_total;
  last_download_total_ = down_total;
  last_traffic_ts_ = now;
  snapshot_.upload_total = up_total;
  snapshot_.download_total = down_total;
  if (const base::ListValue* conns = parsed->FindList("connections")) {
    snapshot_.connection_count = static_cast<int>(conns->size());
  }

  NotifyStateChanged();
}

void MdrMihomoService::NotifyStateChanged() {
  if (shutting_down_) {
    return;
  }
  state_listeners_.Notify(snapshot_);

  if (core_) {
    base::DictValue traffic;
    traffic.Set("running", snapshot_.running || (!IsBuiltinMode() && snapshot_.connected));
    traffic.Set("connected", snapshot_.connected);
    traffic.Set("coreMode", snapshot_.core_mode);
    traffic.Set("mode", snapshot_.mode);
    traffic.Set("activeGroup", snapshot_.active_group);
    traffic.Set("activeGroupNow", snapshot_.active_group_now);
    traffic.Set("activeNode", snapshot_.active_node);
    traffic.Set("activeNodeDelayMs", snapshot_.active_node_delay_ms);
    traffic.Set("mixedPort", snapshot_.mixed_port);
    traffic.Set("browserProxy", snapshot_.browser_proxy);
    traffic.Set("systemProxy", snapshot_.system_proxy);
    traffic.Set("tunEnabled", snapshot_.tun_enabled);
    traffic.Set("uploadBps", static_cast<double>(snapshot_.upload_bps));
    traffic.Set("downloadBps", static_cast<double>(snapshot_.download_bps));
    core_->BroadcastEvent("proxy:traffic", base::Value(std::move(traffic)));
    core_->BroadcastEvent("proxy:state", base::Value(BuildStatusDict()));

    if (core_->shell_delegate()) {
      core_->shell_delegate()->SyncProxyTray(profile_);
    }
  }
}

}  // namespace mdr
