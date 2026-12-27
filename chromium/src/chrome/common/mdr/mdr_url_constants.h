// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_COMMON_MDR_MDR_URL_CONSTANTS_H_
#define CHROME_COMMON_MDR_MDR_URL_CONSTANTS_H_

#include <string>
#include <string_view>

class GURL;

namespace mdr {

// Custom MDR Browser schemes.
inline constexpr char kMdrScheme[] = "mdr";
inline constexpr char kLabScheme[] = "lab";

// Canonical MDR WebUI hosts.
inline constexpr char kMdrHomeHost[] = "home";
inline constexpr char kMdrReaderHost[] = "reader";
inline constexpr char kMdrFileHost[] = "file";
inline constexpr char kMdrLabHost[] = "lab";
inline constexpr char kMdrRoadmapHost[] = "roadmap";
inline constexpr char kMdrXrayHost[] = "xray";
inline constexpr char kMdrProxyHost[] = "proxy";
inline constexpr char kMdrScriptsHost[] = "scripts";
inline constexpr char kMdrAiHost[] = "ai";
inline constexpr char kMdrFeedsHost[] = "feeds";
inline constexpr char kMdrBenchHost[] = "bench";
inline constexpr char kMdrToolsHost[] = "tools";
inline constexpr char kMdrHwHost[] = "hw";
inline constexpr char kMdrFocusHost[] = "focus";
inline constexpr char kMdrPadHost[] = "pad";
inline constexpr char kMdrArcadeHost[] = "arcade";
inline constexpr char kMdrSidePanelHost[] = "sidepanel";
inline constexpr char kMdrSettingsHost[] = "settings";
inline constexpr char kMdrOverlayHost[] = "overlay";
inline constexpr char kMdrMatrixHost[] = "matrix";
inline constexpr char kMdrMatrixUrl[] = "mdr://matrix/";
inline constexpr char kMdrSyncHost[] = "sync";

// Canonical URLs.
inline constexpr char kMdrHomeUrl[] = "mdr://home/";
inline constexpr char kMdrReaderUrl[] = "mdr://reader/";
inline constexpr char kMdrFileUrlPrefix[] = "mdr://file/";
inline constexpr char kMdrLabUrl[] = "mdr://lab/";
inline constexpr char kMdrSettingsUrl[] = "mdr://settings/";
inline constexpr char kMdrSidePanelUrl[] = "mdr://sidepanel/";
inline constexpr char kMdrXrayUrl[] = "mdr://xray/";
inline constexpr char kMdrOverlayUrl[] = "mdr://overlay/";
inline constexpr char kMdrSyncUrl[] = "mdr://sync/";

// Asset paths inside mdr_assets.zip for the renderer-injected page agent.
inline constexpr char kMdrPageAgentAssetPath[] = "inject/mdr-page-agent.js";
inline constexpr char kMdrPageAgentModulesPrefix[] = "inject/modules/";

// Returns true if |scheme| is "mdr" or "lab".
bool IsMdrScheme(std::string_view scheme);

// Returns true if |url| uses "mdr://" or "lab://".
bool IsMdrUrl(const GURL& url);

// Returns true if |host| is one of the known MDR WebUI page hosts.
bool IsKnownMdrHost(std::string_view host);

// Resolves a URL under mdr:// or lab:// to its entry asset path inside
// mdr_assets.zip (e.g. "mdr://reader/?token=..." -> "reader.html",
// "mdr://reader/assets/app.js" -> "assets/app.js", "lab://dsa" -> "lab.html").
std::string ResolveMdrAssetPath(const GURL& url);

}  // namespace mdr

#endif  // CHROME_COMMON_MDR_MDR_URL_CONSTANTS_H_
