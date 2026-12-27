// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/net/mdr_shields_engine.h"

#include <algorithm>
#include <array>
#include <functional>
#include <utility>

#include "base/functional/bind.h"
#include "base/location.h"
#include "base/strings/string_split.h"
#include "base/strings/string_util.h"
#include "base/time/time.h"
#include "net/base/registry_controlled_domains/registry_controlled_domain.h"
#include "services/network/public/cpp/resource_request.h"
#include "services/network/public/mojom/fetch_api.mojom-shared.h"

namespace mdr {

namespace {

constexpr uint16_t kTypeOther = static_cast<uint16_t>(MdrResourceType::kOther);
constexpr uint16_t kTypeDocument =
    static_cast<uint16_t>(MdrResourceType::kDocument);
constexpr uint16_t kTypeSubDocument =
    static_cast<uint16_t>(MdrResourceType::kSubDocument);
constexpr uint16_t kTypeScript =
    static_cast<uint16_t>(MdrResourceType::kScript);
constexpr uint16_t kTypeImage = static_cast<uint16_t>(MdrResourceType::kImage);
constexpr uint16_t kTypeStylesheet =
    static_cast<uint16_t>(MdrResourceType::kStylesheet);
constexpr uint16_t kTypeXhr = static_cast<uint16_t>(MdrResourceType::kXhr);
constexpr uint16_t kTypeFont = static_cast<uint16_t>(MdrResourceType::kFont);
constexpr uint16_t kTypeMedia = static_cast<uint16_t>(MdrResourceType::kMedia);
constexpr uint16_t kTypePing = static_cast<uint16_t>(MdrResourceType::kPing);
constexpr uint16_t kTypeObject =
    static_cast<uint16_t>(MdrResourceType::kObject);
constexpr uint16_t kTypeWebSocket =
    static_cast<uint16_t>(MdrResourceType::kWebSocket);

// Default EasyList/uBO network blocking applies to subresources & subframes
// (everything except outermost main-frame $document unless explicitly asked).
constexpr uint16_t kDefaultBlockableTypeMask =
    kTypeOther | kTypeSubDocument | kTypeScript | kTypeImage | kTypeStylesheet |
    kTypeXhr | kTypeFont | kTypeMedia | kTypePing | kTypeObject |
    kTypeWebSocket;

constexpr uint16_t kAllTypeMask = kDefaultBlockableTypeMask | kTypeDocument;

enum class PartyMode : uint8_t {
  kAny = 0,
  kThirdPartyOnly = 1,
  kFirstPartyOnly = 2,
};

struct SimpleDomainRule {
  uint16_t type_mask = kDefaultBlockableTypeMask;
  PartyMode party = PartyMode::kAny;
  bool important = false;
  std::string raw_rule;
};

struct SimpleDomainBucket {
  SimpleDomainRule first;
  std::vector<SimpleDomainRule> extra;
};

struct NetworkRule {
  std::string raw_rule;
  std::string pattern;  // Lowercased unless match_case == true.
  std::string anchor_domain;
  std::string first_literal;  // Leading literal prefix before first * or ^.
  std::vector<std::string> include_domains;
  std::vector<std::string> exclude_domains;
  uint16_t type_mask = kDefaultBlockableTypeMask;
  PartyMode party = PartyMode::kAny;
  bool domain_anchored = false;
  bool left_anchored = false;
  bool right_anchored = false;
  bool match_case = false;
  bool important = false;
};

struct CosmeticRule {
  std::string selector;
  std::vector<std::string> include_domains;
  std::vector<std::string> exclude_domains;
};

// Built-in default ruleset covering major global & Chinese ad networks,
// trackers, telemetry beacons, and high-signal cosmetic ad slots.
// Kept intentionally conservative to prevent breaking core web applications.
constexpr const char* kBuiltinDefaultRules[] = {
    // ── Global Ad Networks & Exchanges ─────────────────────────────────────
    "||doubleclick.net^",
    "||googlesyndication.com^",
    "||googleadservices.com^",
    "||adservice.google.com^",
    "||adservice.google.com.hk^",
    "||pagead2.googlesyndication.com^",
    "||tpc.googlesyndication.com^",
    "||ads.google.com^$third-party",
    "||amazon-adsystem.com^",
    "||adnxs.com^",
    "||adsrvr.org^",
    "||adroll.com^",
    "||advertising.com^",
    "||criteo.com^",
    "||criteo.net^",
    "||outbrain.com^",
    "||taboola.com^",
    "||pubmatic.com^",
    "||rubiconproject.com^",
    "||openx.net^",
    "||casalemedia.com^",
    "||indexww.com^",
    "||smartadserver.com^",
    "||moatads.com^",
    "||doubleverify.com^",
    "||adsafeprotected.com^",
    "||sharethrough.com^",
    "||triplelift.com^",
    "||media.net^",
    "||mgid.com^",
    "||revcontent.com^",
    "||bidswitch.net^",
    "||demdex.net^",
    "||krxd.net^",
    "||bluekai.com^",
    "||rlcdn.com^",
    "||tapad.com^",
    "||mathtag.com^",
    "||adform.net^",
    "||serving-sys.com^",
    "||flashtalking.com^",
    "||yieldmo.com^",
    "||lijit.com^",
    "||33across.com^",
    "||teads.tv^",
    "||spotxchange.com^",
    "||imasdk.googleapis.com^$third-party",
    "||ads-twitter.com^",
    "||ads.linkedin.com^",
    "||ads.pinterest.com^",
    "||ads.reddit.com^",
    "||ads.tiktok.com^",
    "||ads.yahoo.com^",
    "||adtechus.com^",
    "||popads.net^",
    "||popcash.net^",
    "||propellerads.net^",
    "||propellerads.com^",
    "||exoclick.com^",
    "||juicyads.com^",
    "||trafficjunky.net^",
    "||carbonads.net^$third-party",
    "||buysellads.com^$third-party",
    "||adzerk.net^$third-party",
    "||sponsored.com^$third-party",

    // ── Global Analytics, Trackers & Telemetry ─────────────────────────────
    "||google-analytics.com^",
    "||analytics.google.com^",
    "||googletagmanager.com^$third-party",
    "||googletagservices.com^",
    "||connect.facebook.net/*/fbevents.js",
    "||pixel.facebook.com^",
    "||tr.snapchat.com^",
    "||analytics.tiktok.com^",
    "||bat.bing.com^",
    "||clarity.ms^$third-party",
    "||hotjar.com^$third-party",
    "||hotjar.io^$third-party",
    "||fullstory.com^$third-party",
    "||mouseflow.com^$third-party",
    "||crazyegg.com^$third-party",
    "||luckyorange.com^$third-party",
    "||mixpanel.com^$third-party",
    "||api-js.mixpanel.com^",
    "||segment.io^$third-party",
    "||cdn.segment.com^$third-party",
    "||amplitude.com^$third-party",
    "||heapanalytics.com^$third-party",
    "||scorecardresearch.com^",
    "||quantserve.com^",
    "||quantcount.com^",
    "||chartbeat.com^$third-party",
    "||chartbeat.net^$third-party",
    "||newrelic.com^$third-party",
    "||nr-data.net^",
    "||browser-intake-datadoghq.com^",
    "||ingest.sentry.io^$third-party",
    "||bugsnag.com^$third-party",
    "||omtrdc.net^",
    "||2o7.net^",
    "||everesttech.net^",
    "||branch.io^$third-party",
    "||adjust.com^$third-party",
    "||appsflyer.com^$third-party",
    "||optimizely.com^$third-party",
    "||js.hs-analytics.net^",
    "||js.hs-banner.com^",
    "||js.hsadspixel.net^",
    "||track.hubspot.com^",
    "||pardot.com^$third-party",
    "||marketo.net^$third-party",
    "||munchkin.marketo.net^",
    "||statcounter.com^$third-party",
    "||pixel.wp.com^$third-party",
    "||stats.wp.com^$third-party",
    "||mc.yandex.ru^",
    "||an.yandex.ru^",
    "||adfox.ru^",
    "||px.ads.linkedin.com^",
    "||analytics.twitter.com^",
    "||t.co/i/adsct",
    "||ct.pinterest.com^",
    "||alb.reddit.com^",
    "||events.redditmedia.com^",
    "||collector.github.com^$ping,xhr",

    // ── Chinese Web Ad Networks, Trackers & Telemetry ──────────────────────
    // Baidu Ads & Tongji
    "||cpro.baidustatic.com^",
    "||dup.baidustatic.com^",
    "||pos.baidu.com^",
    "||cbjs.baidu.com^",
    "||cpro.baidu.com^",
    "||eclick.baidu.com^",
    "||hm.baidu.com^",
    "||hmcdn.baidu.com^",
    "||nsclick.baidu.com^",
    "||als.baidu.com^",
    "||entry.baidu.com^",
    "||mobads.baidu.com^",
    "||mobads-logs.baidu.com^",
    "||a.baidu.com^$third-party",
    // Alibaba / Tanx / Umeng / CNZZ / MMstat
    "||tanx.com^",
    "||atanx.alicdn.com^",
    "||log.mmstat.com^",
    "||gm.mmstat.com^",
    "||acjs.aliyun.com^",
    "||retcode.alicdn.com^",
    "||cnzz.com^",
    "||umeng.com^$third-party",
    "||umengcloud.com^",
    "||alog.umeng.com^",
    "||errlog.umeng.com^",
    "||g.alicdn.com/alilog/",
    "||g.alicdn.com/retcode/",
    // Tencent GDT / Beacon / Ping / Aegis
    "||gdt.qq.com^",
    "||qzonestyle.gtimg.cn/qzone/biz/gdt/",
    "||e.qq.com/ads/",
    "||pingjs.qq.com^",
    "||pingtcss.qq.com^",
    "||tajs.qq.com^",
    "||tcss.qq.com^",
    "||report.url.cn^",
    "||beacon.qq.com^",
    "||h.trace.qq.com^",
    "||btrace.qq.com^",
    "||aegis.qq.com^$third-party",
    "||cdn-go.cn/aegis/",
    // ByteDance / Pangle / OceanEngine / Tea
    "||pangle-global.com^",
    "||pangolin-sdk-toutiao.com^",
    "||pangolin-sdk-toutiao-b.com^",
    "||mcs.snssdk.com^",
    "||mon.snssdk.com^",
    "||log.snssdk.com^",
    "||ad.toutiao.com^",
    "||analytics.oceanengine.com^",
    "||mon.zijieapi.com^",
    "||mcs.zijieapi.com^",
    // Major Chinese Portals, Analytics & Ad Exchanges
    "||sax.sina.com.cn^",
    "||saxs.sina.com.cn^",
    "||beacon.sina.com.cn^",
    "||biz.weibo.com^$third-party",
    "||g.163.com^$third-party",
    "||nex.163.com^",
    "||analytics.163.com^",
    "||pv.sohu.com^",
    "||track.sohu.com^",
    "||x.jd.com^$third-party",
    "||mercury.jd.com^",
    "||data.bilibili.com/log/",
    "||cm.bilibili.com^",
    "||sugar.zhihu.com^",
    "||apm.zhihu.com^",
    "||report.csdn.net^",
    "||g.csdnimg.cn/track/",
    "||51.la^$third-party",
    "||sdk.51.la^",
    "||js.users.51.la^",
    "||growingio.com^$third-party",
    "||assets.giocdn.com^",
    "||sensorsdata.cn^$third-party",
    "||mediav.com^",
    "||s.union.360.cn^",
    "||e.360.cn^$third-party",
    "||s.360.cn^$third-party",
    "||lu.sogou.com^",
    "||pb.sogou.com^",
    "||inte.sogou.com^",
    "||galaxy.sogoucdn.com^",
    "||miaozhen.com^",
    "||admaster.com.cn^",
    "||irs01.com^",
    "||allyes.com^",
    "||badjs.weixinbridge.com^",
    "||js.ptengine.cn^",
    "||js.ptengine.com^",

    // ── Common Substring / Path Ad & Tracker Patterns ──────────────────────
    "/pagead/js/adsbygoogle.js",
    "/pagead/show_ads.js",
    "/gtag/js?$third-party,script",
    "/gtm.js?$third-party,script",
    "/adservice/js/$third-party",
    "/doubleclick/dartiframe",
    "/advertisements/$third-party,image,script,subdocument",
    "/adserver/$third-party,script,image,subdocument",
    "/prebid.js$third-party,script",
    "/popunder.js$third-party,script",

    // ── Built-in Cosmetic CSS Hiding Rules (document-start) ────────────────
    "##ins.adsbygoogle",
    "##.adsbygoogle",
    "##div[id^=\"google_ads_iframe_\"]",
    "##div[id^=\"div-gpt-ad-\"]",
    "##iframe[src*=\"doubleclick.net\"]",
    "##iframe[src*=\"googlesyndication.com\"]",
    "##iframe[src*=\"pos.baidu.com\"]",
    "##iframe[src*=\"cpro.baidu.com\"]",
    "##[data-ad-slot]",
    "##[data-google-query-id]",
    "##.taboola-widget",
    "##.OUTBRAIN",
    "##.trc_rbox_container",
    "baidu.com##.ec_tuiguang_ppimlink",
    "baidu.com###content_left > div[data-placeid]",
    "baidu.com##.result-op[data-click*=\"v_ad\"]",
    "csdn.net##.recommend-ad-box",
    "csdn.net###kp_box_www",
    "csdn.net##.toolbar-advert",
    "csdn.net##.ad_box",
    "zhihu.com##.Pc-card",
    "zhihu.com##.Pc-feedAd-container",
    "zhihu.com##.AdvertImg",
    "bilibili.com##.ad-report",
    "bilibili.com##.bili-video-card__info--ad",
    "bilibili.com##.eva-banner",
    "weibo.com##div[feedtype=\"ad\"]",
    "youtube.com##ytd-ad-slot-renderer",
    "youtube.com##ytd-promoted-sparkles-web-renderer",
    "youtube.com###player-ads",
};

inline bool IsAsciiAlnum(char c) {
  const unsigned char u = static_cast<unsigned char>(c);
  return (u >= 'a' && u <= 'z') || (u >= 'A' && u <= 'Z') ||
         (u >= '0' && u <= '9');
}

inline char FastToLowerAscii(char c) {
  return (c >= 'A' && c <= 'Z') ? static_cast<char>(c - 'A' + 'a') : c;
}

inline bool CharsEqual(char pattern_ch, char text_ch, bool match_case) {
  if (match_case) {
    return pattern_ch == text_ch;
  }
  return FastToLowerAscii(pattern_ch) == FastToLowerAscii(text_ch);
}

// Per Adblock Plus / EasyList spec: separator `^` matches anything other than
// ASCII alphanumeric, `_`, `-`, `.`, or `%` (and also matches end-of-string).
inline bool IsAdblockSeparator(char c) {
  return !(IsAsciiAlnum(c) || c == '_' || c == '-' || c == '.' || c == '%');
}

bool IsAlreadyNormalizedHost(std::string_view s) {
  if (s.empty() || s.front() == '.' || s.back() == '.') {
    return false;
  }
  for (char c : s) {
    const unsigned char u = static_cast<unsigned char>(c);
    const bool ok = (u >= 'a' && u <= 'z') || (u >= '0' && u <= '9') ||
                    u == '-' || u == '.';
    if (!ok) {
      return false;
    }
  }
  return true;
}

std::string NormalizeHost(std::string_view raw) {
  std::string_view trimmed = base::TrimWhitespaceASCII(raw, base::TRIM_ALL);
  while (!trimmed.empty() && trimmed.front() == '.') {
    trimmed.remove_prefix(1);
  }
  while (!trimmed.empty() && trimmed.back() == '.') {
    trimmed.remove_suffix(1);
  }
  if (trimmed.empty()) {
    return {};
  }
  // If a full URL was accidentally passed, extract its host cleanly.
  if (trimmed.find("://") != std::string_view::npos) {
    GURL parsed(trimmed);
    if (parsed.is_valid() && parsed.has_host()) {
      return base::ToLowerASCII(parsed.host());
    }
  }
  // Strip optional :port suffix for plain host[:port] strings (not IPv6).
  if (!trimmed.starts_with('[')) {
    const size_t colon = trimmed.find(':');
    if (colon != std::string_view::npos) {
      trimmed = trimmed.substr(0, colon);
    }
  }
  return base::ToLowerASCII(trimmed);
}

// Returns true iff |host| equals |domain| or is a subdomain of |domain|.
// Both arguments must be lowercased ASCII without leading/trailing dots.
bool HostMatchesDomain(std::string_view host, std::string_view domain) {
  if (host.empty() || domain.empty() || host.size() < domain.size()) {
    return false;
  }
  if (host.size() == domain.size()) {
    return host == domain;
  }
  const size_t prefix_len = host.size() - domain.size();
  return host[prefix_len - 1] == '.' &&
         host.substr(prefix_len) == domain;
}

bool MatchesDomainConstraints(std::string_view page_host,
                              const std::vector<std::string>& include_domains,
                              const std::vector<std::string>& exclude_domains) {
  for (const std::string& ex : exclude_domains) {
    if (HostMatchesDomain(page_host, ex)) {
      return false;
    }
  }
  if (include_domains.empty()) {
    return true;
  }
  if (page_host.empty()) {
    return false;
  }
  for (const std::string& inc : include_domains) {
    if (HostMatchesDomain(page_host, inc)) {
      return true;
    }
  }
  return false;
}

bool MatchesParty(PartyMode party, bool is_third_party) {
  switch (party) {
    case PartyMode::kAny:
      return true;
    case PartyMode::kThirdPartyOnly:
      return is_third_party;
    case PartyMode::kFirstPartyOnly:
      return !is_third_party;
  }
  return true;
}

// Iterative non-recursive wildcard (`*`) + separator (`^`) matcher anchored at
// the start of |text|.
bool MatchAnchoredAt(std::string_view pattern,
                     std::string_view text,
                     bool right_anchor,
                     bool match_case) {
  size_t pi = 0;
  size_t ti = 0;
  size_t star_p = std::string_view::npos;
  size_t star_t = 0;

  while (pi < pattern.size() || ti < text.size()) {
    if (pi < pattern.size()) {
      const char pc = pattern[pi];
      if (pc == '*') {
        while (pi + 1 < pattern.size() && pattern[pi + 1] == '*') {
          ++pi;
        }
        star_p = pi;
        star_t = ti;
        ++pi;
        continue;
      }
      if (pc == '^') {
        if (ti == text.size()) {
          ++pi;
          continue;
        }
        if (IsAdblockSeparator(text[ti])) {
          ++pi;
          ++ti;
          continue;
        }
      } else if (ti < text.size() && CharsEqual(pc, text[ti], match_case)) {
        ++pi;
        ++ti;
        continue;
      }
    } else if (!right_anchor) {
      return true;
    }

    if (star_p != std::string_view::npos && star_t < text.size()) {
      ++star_t;
      ti = star_t;
      pi = star_p + 1;
      continue;
    }
    return false;
  }

  return true;
}

size_t FindCaseAware(std::string_view haystack,
                     std::string_view needle,
                     size_t start_pos,
                     bool match_case) {
  if (needle.empty()) {
    return start_pos <= haystack.size() ? start_pos : std::string_view::npos;
  }
  if (match_case) {
    return haystack.find(needle, start_pos);
  }
  if (needle.size() > haystack.size() || start_pos > haystack.size() - needle.size()) {
    return std::string_view::npos;
  }
  const char first_lower = FastToLowerAscii(needle[0]);
  const size_t limit = haystack.size() - needle.size();
  for (size_t i = start_pos; i <= limit; ++i) {
    if (FastToLowerAscii(haystack[i]) != first_lower) {
      continue;
    }
    bool all_match = true;
    for (size_t j = 1; j < needle.size(); ++j) {
      if (FastToLowerAscii(haystack[i + j]) != FastToLowerAscii(needle[j])) {
        all_match = false;
        break;
      }
    }
    if (all_match) {
      return i;
    }
  }
  return std::string_view::npos;
}

bool MatchesNetworkRulePattern(const NetworkRule& rule,
                               std::string_view full_url,
                               std::string_view host_and_rest,
                               std::string_view host) {
  if (rule.domain_anchored) {
    // Match against |host_and_rest| starting at the host start or immediately
    // after any '.' within the host portion.
    if (MatchAnchoredAt(rule.pattern, host_and_rest, rule.right_anchored,
                        rule.match_case)) {
      return true;
    }
    size_t dot = host.find('.');
    while (dot != std::string_view::npos && dot + 1 < host.size()) {
      if (MatchAnchoredAt(rule.pattern, host_and_rest.substr(dot + 1),
                          rule.right_anchored, rule.match_case)) {
        return true;
      }
      dot = host.find('.', dot + 1);
    }
    return false;
  }

  if (rule.left_anchored) {
    return MatchAnchoredAt(rule.pattern, full_url, rule.right_anchored,
                           rule.match_case);
  }

  // Unanchored substring/wildcard pattern: jump directly to occurrences of
  // |first_literal| before verifying the full pattern.
  if (!rule.first_literal.empty()) {
    size_t pos = FindCaseAware(full_url, rule.first_literal, 0, rule.match_case);
    while (pos != std::string_view::npos) {
      if (MatchAnchoredAt(rule.pattern, full_url.substr(pos),
                          rule.right_anchored, rule.match_case)) {
        return true;
      }
      pos = FindCaseAware(full_url, rule.first_literal, pos + 1,
                          rule.match_case);
    }
    return false;
  }

  // Pattern begins with '*' or '^': scan from every offset.
  for (size_t pos = 0; pos <= full_url.size(); ++pos) {
    if (MatchAnchoredAt(rule.pattern, full_url.substr(pos), rule.right_anchored,
                        rule.match_case)) {
      return true;
    }
  }
  return false;
}

// Extracts the longest lowercase ASCII alphanumeric token of length >= 3 from
// |pattern| for inverted-index lookup. Skips tokens adjacent to '*' wildcards
// only when better non-wildcard tokens exist (a token touching '*' could be a
// partial substring of a longer URL token).
std::string ExtractIndexToken(std::string_view pattern) {
  std::string best;
  size_t i = 0;
  while (i < pattern.size()) {
    if (!IsAsciiAlnum(pattern[i])) {
      ++i;
      continue;
    }
    const size_t start = i;
    while (i < pattern.size() && IsAsciiAlnum(pattern[i])) {
      ++i;
    }
    const bool touches_wildcard =
        (start > 0 && pattern[start - 1] == '*') ||
        (i < pattern.size() && pattern[i] == '*');
    if (touches_wildcard) {
      continue;
    }
    const size_t len = i - start;
    if (len >= 3 && len > best.size()) {
      best = base::ToLowerASCII(pattern.substr(start, len));
    }
  }
  return best;
}

bool IsSafeCosmeticSelector(std::string_view selector) {
  if (selector.empty() || selector.size() > 512) {
    return false;
  }
  // Reject CSS injection / script-breakout characters & at-rules.
  if (selector.find('{') != std::string_view::npos ||
      selector.find('}') != std::string_view::npos ||
      selector.find('<') != std::string_view::npos ||
      selector.find('>') == 0 ||
      selector.find(';') != std::string_view::npos ||
      selector.find('@') != std::string_view::npos) {
    return false;
  }
  const std::string lower = base::ToLowerASCII(selector);
  if (lower.find("url(") != std::string::npos ||
      lower.find("expression(") != std::string::npos ||
      lower.find("javascript:") != std::string::npos) {
    return false;
  }
  // Reject extended procedural uBO pseudo-classes not natively valid in CSS.
  if (lower.find(":has-text(") != std::string::npos ||
      lower.find(":-abp-") != std::string::npos ||
      lower.find(":xpath(") != std::string::npos ||
      lower.find(":upward(") != std::string::npos ||
      lower.find(":style(") != std::string::npos ||
      lower.find(":remove(") != std::string::npos) {
    return false;
  }
  // Verify balanced brackets/parentheses/quotes so a malformed user rule
  // cannot invalidate neighboring selectors.
  int brackets = 0;
  int parens = 0;
  char in_quote = '\0';
  for (size_t i = 0; i < selector.size(); ++i) {
    const char c = selector[i];
    if (in_quote != '\0') {
      if (c == '\\' && i + 1 < selector.size()) {
        ++i;
      } else if (c == in_quote) {
        in_quote = '\0';
      }
      continue;
    }
    if (c == '"' || c == '\'') {
      in_quote = c;
    } else if (c == '[') {
      ++brackets;
    } else if (c == ']') {
      if (--brackets < 0) {
        return false;
      }
    } else if (c == '(') {
      ++parens;
    } else if (c == ')') {
      if (--parens < 0) {
        return false;
      }
    }
  }
  return in_quote == '\0' && brackets == 0 && parens == 0;
}

void AppendCosmeticCssChunked(const std::vector<std::string_view>& selectors,
                              std::string* out) {
  constexpr size_t kChunkSize = 48;
  for (size_t i = 0; i < selectors.size(); i += kChunkSize) {
    const size_t end = std::min(selectors.size(), i + kChunkSize);
    for (size_t j = i; j < end; ++j) {
      if (j > i) {
        out->append(", ");
      }
      out->append(selectors[j]);
    }
    out->append(" { display: none !important; }\n");
  }
}

uint16_t ParseResourceTypeOption(std::string_view opt) {
  if (opt == "script") {
    return kTypeScript;
  }
  if (opt == "image") {
    return kTypeImage;
  }
  if (opt == "stylesheet" || opt == "css") {
    return kTypeStylesheet;
  }
  if (opt == "xmlhttprequest" || opt == "xhr" || opt == "fetch") {
    return kTypeXhr;
  }
  if (opt == "subdocument" || opt == "frame") {
    return kTypeSubDocument;
  }
  if (opt == "document" || opt == "doc") {
    return kTypeDocument;
  }
  if (opt == "font") {
    return kTypeFont;
  }
  if (opt == "media") {
    return kTypeMedia;
  }
  if (opt == "ping" || opt == "beacon") {
    return kTypePing;
  }
  if (opt == "object" || opt == "object-subrequest") {
    return kTypeObject;
  }
  if (opt == "websocket") {
    return kTypeWebSocket;
  }
  if (opt == "other") {
    return kTypeOther;
  }
  return 0;
}

bool LooksLikeOptionToken(std::string_view raw_opt) {
  if (raw_opt.empty()) {
    return false;
  }
  std::string lower = base::ToLowerASCII(raw_opt);
  if (lower.starts_with("domain=") || lower.starts_with("from=") ||
      lower.starts_with("redirect=") || lower.starts_with("redirect-rule=") ||
      lower.starts_with("csp=") || lower.starts_with("removeparam=") ||
      lower.starts_with("permissions=")) {
    return true;
  }
  std::string_view opt = lower;
  if (opt.starts_with('~')) {
    opt.remove_prefix(1);
  }
  if (opt == "third-party" || opt == "3p" || opt == "first-party" ||
      opt == "1p" || opt == "important" || opt == "match-case" ||
      opt == "badfilter" || opt == "all" || opt == "popup" ||
      opt == "elemhide" || opt == "generichide" || opt == "specifichide") {
    return true;
  }
  return ParseResourceTypeOption(opt) != 0;
}

bool ParseOptions(std::string_view options_str,
                  uint16_t* out_type_mask,
                  PartyMode* out_party,
                  bool* out_important,
                  bool* out_match_case,
                  std::vector<std::string>* out_include_domains,
                  std::vector<std::string>* out_exclude_domains) {
  uint16_t positive_types = 0;
  uint16_t negative_types = 0;
  bool any_type_option = false;

  for (std::string_view raw_tok : base::SplitStringPiece(
           options_str, ",", base::TRIM_WHITESPACE, base::SPLIT_WANT_NONEMPTY)) {
    std::string lower = base::ToLowerASCII(raw_tok);
    std::string_view tok = lower;

    // Skip unsupported / non-blocking filter modifiers cleanly instead of
    // over-blocking unrelated requests.
    if (tok == "badfilter" || tok == "popup" || tok == "elemhide" ||
        tok == "generichide" || tok == "specifichide" ||
        tok.starts_with("csp=") || tok.starts_with("removeparam=") ||
        tok.starts_with("redirect=") || tok.starts_with("redirect-rule=") ||
        tok.starts_with("permissions=")) {
      return false;
    }

    if (tok == "third-party" || tok == "3p" || tok == "~first-party" ||
        tok == "~1p") {
      *out_party = PartyMode::kThirdPartyOnly;
      continue;
    }
    if (tok == "~third-party" || tok == "~3p" || tok == "first-party" ||
        tok == "1p") {
      *out_party = PartyMode::kFirstPartyOnly;
      continue;
    }
    if (tok == "important") {
      *out_important = true;
      continue;
    }
    if (tok == "match-case") {
      *out_match_case = true;
      continue;
    }
    if (tok == "all") {
      positive_types |= kAllTypeMask;
      any_type_option = true;
      continue;
    }
    if (tok.starts_with("domain=") || tok.starts_with("from=")) {
      const size_t eq = tok.find('=');
      std::string_view list = tok.substr(eq + 1);
      for (std::string_view dom : base::SplitStringPiece(
               list, "|", base::TRIM_WHITESPACE, base::SPLIT_WANT_NONEMPTY)) {
        if (dom.starts_with('~')) {
          std::string norm = NormalizeHost(dom.substr(1));
          if (!norm.empty()) {
            out_exclude_domains->push_back(std::move(norm));
          }
        } else {
          std::string norm = NormalizeHost(dom);
          if (!norm.empty()) {
            out_include_domains->push_back(std::move(norm));
          }
        }
      }
      continue;
    }

    const bool negated = tok.starts_with('~');
    std::string_view type_name = negated ? tok.substr(1) : tok;
    const uint16_t bit = ParseResourceTypeOption(type_name);
    if (bit != 0) {
      any_type_option = true;
      if (negated) {
        negative_types |= bit;
      } else {
        positive_types |= bit;
      }
      continue;
    }

    // Unknown modifier -> conservatively ignore this rule.
    return false;
  }

  if (any_type_option) {
    if (positive_types != 0) {
      *out_type_mask = positive_types & static_cast<uint16_t>(~negative_types);
    } else {
      *out_type_mask =
          kDefaultBlockableTypeMask & static_cast<uint16_t>(~negative_types);
    }
    if (*out_type_mask == 0) {
      return false;
    }
  } else {
    *out_type_mask = kDefaultBlockableTypeMask;
  }
  return true;
}

bool IsSimpleHostString(std::string_view s) {
  if (s.empty() || s.find('.') == std::string_view::npos) {
    return false;
  }
  for (char c : s) {
    if (!(IsAsciiAlnum(c) || c == '-' || c == '.')) {
      return false;
    }
  }
  return s.front() != '.' && s.back() != '.' && s.front() != '-' &&
         s.back() != '-';
}

// Extracts the static host portion after `||` when possible.
// For `||o*.ingest.sentry.io^`, returns the trailing concrete domain suffix
// `ingest.sentry.io` so the rule still uses fast domain-suffix indexing.
std::string ExtractAnchorIndexDomain(std::string_view pattern_after_pipes) {
  size_t end = 0;
  while (end < pattern_after_pipes.size()) {
    const char c = pattern_after_pipes[end];
    if (c == '^' || c == '/' || c == '?' || c == ':' || c == '|') {
      break;
    }
    ++end;
  }
  std::string_view host_part = pattern_after_pipes.substr(0, end);
  if (host_part.empty()) {
    return {};
  }
  const size_t last_star = host_part.rfind('*');
  if (last_star != std::string_view::npos) {
    const size_t dot_after = host_part.find('.', last_star);
    if (dot_after == std::string_view::npos || dot_after + 1 >= host_part.size()) {
      return {};
    }
    host_part = host_part.substr(dot_after + 1);
  }
  if (!IsSimpleHostString(host_part)) {
    return {};
  }
  return base::ToLowerASCII(host_part);
}

bool IsThirdPartyRequest(const GURL& url,
                         const std::optional<url::Origin>& initiator,
                         std::string_view page_host) {
  if (initiator.has_value()) {
    if (initiator->opaque()) {
      return true;
    }
    return !net::registry_controlled_domains::SameDomainOrHost(
        url, *initiator,
        net::registry_controlled_domains::INCLUDE_PRIVATE_REGISTRIES);
  }
  if (!page_host.empty()) {
    const std::string req_etld =
        net::registry_controlled_domains::GetDomainAndRegistry(
            url, net::registry_controlled_domains::INCLUDE_PRIVATE_REGISTRIES);
    const std::string page_etld =
        net::registry_controlled_domains::GetDomainAndRegistry(
            page_host,
            net::registry_controlled_domains::INCLUDE_PRIVATE_REGISTRIES);
    if (!req_etld.empty() && !page_etld.empty()) {
      return req_etld != page_etld;
    }
    return !base::EqualsCaseInsensitiveASCII(url.host(), page_host);
  }
  return false;
}

}  // namespace

struct MdrShieldsEngine::Snapshot
    : public base::RefCountedThreadSafe<MdrShieldsEngine::Snapshot> {
  Snapshot();

  bool global_enabled = true;
  bool has_important_block_rules = false;
  base::flat_set<std::string> paused_hosts;
  base::flat_set<std::string> document_allow_domains;

  // Fast-path pure domain rules: `||domain.tld^` (no path/wildcards/domain=).
  base::flat_map<std::string, SimpleDomainBucket, std::less<>>
      simple_domain_blocks;
  base::flat_map<std::string, SimpleDomainBucket, std::less<>>
      simple_domain_allows;

  // Complex network rules (with paths, wildcards, or `$domain=` constraints).
  std::vector<NetworkRule> block_rules;
  std::vector<NetworkRule> allow_rules;

  // Inverted indices into |block_rules| / |allow_rules|.
  base::flat_map<std::string, std::vector<uint32_t>, std::less<>>
      domain_block_index;
  base::flat_map<std::string, std::vector<uint32_t>, std::less<>>
      domain_allow_index;
  base::flat_map<std::string, std::vector<uint32_t>, std::less<>>
      token_block_index;
  base::flat_map<std::string, std::vector<uint32_t>, std::less<>>
      token_allow_index;
  std::vector<uint32_t> fallback_block_rules;
  std::vector<uint32_t> fallback_allow_rules;

  // Cosmetic CSS hiding rules & exceptions.
  std::vector<CosmeticRule> generic_cosmetic_rules;
  std::vector<CosmeticRule> domain_cosmetic_rules;
  base::flat_map<std::string, std::vector<uint32_t>, std::less<>>
      domain_cosmetic_index;
  std::vector<CosmeticRule> cosmetic_exceptions;
  std::string cached_generic_cosmetic_css;

  size_t builtin_rule_count = 0;
  size_t custom_rule_count = 0;
  size_t network_rule_count = 0;
  size_t cosmetic_rule_count = 0;

  static bool HostInDomainSet(const base::flat_set<std::string>& set,
                              std::string_view raw_host) {
    if (set.empty() || raw_host.empty()) {
      return false;
    }
    std::string owned;
    std::string_view cur;
    if (IsAlreadyNormalizedHost(raw_host)) {
      cur = raw_host;
    } else {
      owned = NormalizeHost(raw_host);
      if (owned.empty()) {
        return false;
      }
      cur = owned;
    }
    while (!cur.empty()) {
      if (set.contains(cur)) {
        return true;
      }
      const size_t dot = cur.find('.');
      if (dot == std::string_view::npos) {
        break;
      }
      cur.remove_prefix(dot + 1);
    }
    return false;
  }

  bool IsHostPaused(std::string_view raw_host) const {
    return HostInDomainSet(paused_hosts, raw_host);
  }

  bool IsDocumentAllowlisted(std::string_view raw_host) const {
    return HostInDomainSet(document_allow_domains, raw_host);
  }

 private:
  friend class base::RefCountedThreadSafe<Snapshot>;
  ~Snapshot();
};

MdrShieldsEngine::Snapshot::Snapshot() = default;
MdrShieldsEngine::Snapshot::~Snapshot() = default;

namespace {

void InsertSimpleDomainRule(
    base::flat_map<std::string, SimpleDomainBucket, std::less<>>& map,
    std::string domain,
    SimpleDomainRule rule) {
  auto it = map.find(domain);
  if (it == map.end()) {
    SimpleDomainBucket bucket;
    bucket.first = std::move(rule);
    map.emplace(std::move(domain), std::move(bucket));
  } else {
    it->second.extra.push_back(std::move(rule));
  }
}

void CompileRuleLine(std::string_view raw_line,
                     bool is_builtin,
                     MdrShieldsEngine::Snapshot* snap) {
  std::string_view line = base::TrimWhitespaceASCII(raw_line, base::TRIM_ALL);
  if (line.empty() || line.starts_with('!') || line.starts_with('[')) {
    return;
  }
  // Ignore uBO scriptlet / extended HTML / procedural injection syntax.
  if (line.find("##+js(") != std::string_view::npos ||
      line.find("#@#") != std::string_view::npos ||
      line.find("##") != std::string_view::npos ||
      line.find("#?#") != std::string_view::npos) {
    if (line.find("##+js(") != std::string_view::npos ||
        line.find("#?#") != std::string_view::npos) {
      return;
    }
    const size_t exc_pos = line.find("#@#");
    const bool is_cosmetic_exception = exc_pos != std::string_view::npos;
    const size_t sep_pos = is_cosmetic_exception ? exc_pos : line.find("##");
    const size_t sep_len = is_cosmetic_exception ? 3u : 2u;

    std::string_view domains_part = line.substr(0, sep_pos);
    std::string_view selector =
        base::TrimWhitespaceASCII(line.substr(sep_pos + sep_len), base::TRIM_ALL);
    if (!IsSafeCosmeticSelector(selector)) {
      return;
    }

    CosmeticRule rule;
    rule.selector = std::string(selector);
    if (!domains_part.empty()) {
      for (std::string_view dom : base::SplitStringPiece(
               domains_part, ",", base::TRIM_WHITESPACE,
               base::SPLIT_WANT_NONEMPTY)) {
        if (dom.starts_with('~')) {
          std::string norm = NormalizeHost(dom.substr(1));
          if (!norm.empty()) {
            rule.exclude_domains.push_back(std::move(norm));
          }
        } else {
          std::string norm = NormalizeHost(dom);
          if (!norm.empty()) {
            rule.include_domains.push_back(std::move(norm));
          }
        }
      }
    }

    if (is_cosmetic_exception) {
      snap->cosmetic_exceptions.push_back(std::move(rule));
    } else if (rule.include_domains.empty()) {
      snap->generic_cosmetic_rules.push_back(std::move(rule));
    } else {
      const uint32_t idx =
          static_cast<uint32_t>(snap->domain_cosmetic_rules.size());
      for (const std::string& inc : rule.include_domains) {
        snap->domain_cosmetic_index[inc].push_back(idx);
      }
      snap->domain_cosmetic_rules.push_back(std::move(rule));
    }

    ++snap->cosmetic_rule_count;
    if (is_builtin) {
      ++snap->builtin_rule_count;
    } else {
      ++snap->custom_rule_count;
    }
    return;
  }

  // Skip regex rules (/.../) to avoid ReDoS and keep matching microsecond-fast.
  if (line.size() >= 2 && line.front() == '/' && line.back() == '/') {
    return;
  }

  const std::string raw_rule_copy(line);
  bool is_exception = false;
  if (line.starts_with("@@")) {
    is_exception = true;
    line.remove_prefix(2);
  }
  if (line.empty()) {
    return;
  }

  uint16_t type_mask = kDefaultBlockableTypeMask;
  PartyMode party = PartyMode::kAny;
  bool important = false;
  bool match_case = false;
  std::vector<std::string> include_domains;
  std::vector<std::string> exclude_domains;

  // Split optional `$options` suffix when it looks like filter modifiers.
  const size_t dollar = line.rfind('$');
  if (dollar != std::string_view::npos && dollar + 1 < line.size()) {
    std::string_view candidate_opts = line.substr(dollar + 1);
    const size_t first_comma = candidate_opts.find(',');
    std::string_view first_opt = first_comma == std::string_view::npos
                                     ? candidate_opts
                                     : candidate_opts.substr(0, first_comma);
    if (LooksLikeOptionToken(
            base::TrimWhitespaceASCII(first_opt, base::TRIM_ALL))) {
      if (!ParseOptions(candidate_opts, &type_mask, &party, &important,
                        &match_case, &include_domains, &exclude_domains)) {
        return;
      }
      line = line.substr(0, dollar);
    }
  }

  if (line.empty()) {
    return;
  }

  bool domain_anchored = false;
  bool left_anchored = false;
  bool right_anchored = false;

  if (line.starts_with("||")) {
    domain_anchored = true;
    line.remove_prefix(2);
  } else if (line.starts_with('|')) {
    left_anchored = true;
    line.remove_prefix(1);
  }

  if (!line.empty() && line.back() == '|') {
    right_anchored = true;
    line.remove_suffix(1);
  }

  if (line.empty()) {
    return;
  }

  // Fast-path: pure domain anchor `||example.com^` (or `||example.com`) with
  // no path/wildcards and no `$domain=` constraints.
  if (domain_anchored && !right_anchored && include_domains.empty() &&
      exclude_domains.empty()) {
    std::string_view domain_only = line;
    if (!domain_only.empty() && domain_only.back() == '^') {
      domain_only.remove_suffix(1);
    }
    if (IsSimpleHostString(domain_only)) {
      std::string lower_domain = base::ToLowerASCII(domain_only);
      SimpleDomainRule srule;
      srule.type_mask = type_mask;
      srule.party = party;
      srule.important = important;
      srule.raw_rule = raw_rule_copy;
      if (is_exception) {
        if ((type_mask & kTypeDocument) != 0) {
          snap->document_allow_domains.insert(lower_domain);
        }
        InsertSimpleDomainRule(snap->simple_domain_allows,
                               std::move(lower_domain), std::move(srule));
      } else {
        if (important) {
          snap->has_important_block_rules = true;
        }
        InsertSimpleDomainRule(snap->simple_domain_blocks,
                               std::move(lower_domain), std::move(srule));
      }
      ++snap->network_rule_count;
      if (is_builtin) {
        ++snap->builtin_rule_count;
      } else {
        ++snap->custom_rule_count;
      }
      return;
    }
  }

  NetworkRule nrule;
  nrule.raw_rule = raw_rule_copy;
  nrule.pattern = match_case ? std::string(line) : base::ToLowerASCII(line);
  nrule.include_domains = std::move(include_domains);
  nrule.exclude_domains = std::move(exclude_domains);
  nrule.type_mask = type_mask;
  nrule.party = party;
  nrule.domain_anchored = domain_anchored;
  nrule.left_anchored = left_anchored;
  nrule.right_anchored = right_anchored;
  nrule.match_case = match_case;
  nrule.important = important;

  // Compute leading literal segment before first `*` or `^` for fast scanning.
  size_t lit_end = 0;
  while (lit_end < nrule.pattern.size() && nrule.pattern[lit_end] != '*' &&
         nrule.pattern[lit_end] != '^') {
    ++lit_end;
  }
  nrule.first_literal = nrule.pattern.substr(0, lit_end);

  if (domain_anchored) {
    nrule.anchor_domain = ExtractAnchorIndexDomain(line);
  }

  if (!is_exception && important) {
    snap->has_important_block_rules = true;
  }

  auto& rule_vec = is_exception ? snap->allow_rules : snap->block_rules;
  auto& dom_idx =
      is_exception ? snap->domain_allow_index : snap->domain_block_index;
  auto& tok_idx =
      is_exception ? snap->token_allow_index : snap->token_block_index;
  auto& fallback_vec =
      is_exception ? snap->fallback_allow_rules : snap->fallback_block_rules;

  const uint32_t rule_id = static_cast<uint32_t>(rule_vec.size());
  std::string index_domain = nrule.anchor_domain;
  std::string index_token =
      index_domain.empty() ? ExtractIndexToken(nrule.pattern) : std::string();
  rule_vec.push_back(std::move(nrule));

  if (!index_domain.empty()) {
    dom_idx[index_domain].push_back(rule_id);
  } else if (!index_token.empty()) {
    tok_idx[index_token].push_back(rule_id);
  } else {
    fallback_vec.push_back(rule_id);
  }

  ++snap->network_rule_count;
  if (is_builtin) {
    ++snap->builtin_rule_count;
  } else {
    ++snap->custom_rule_count;
  }
}

scoped_refptr<const MdrShieldsEngine::Snapshot> BuildSnapshot(
    bool global_enabled,
    const base::flat_set<std::string>& paused_hosts,
    std::string_view custom_rules_text) {
  auto snap = base::MakeRefCounted<MdrShieldsEngine::Snapshot>();
  snap->global_enabled = global_enabled;
  snap->paused_hosts = paused_hosts;

  for (const char* line : kBuiltinDefaultRules) {
    CompileRuleLine(line, /*is_builtin=*/true, snap.get());
  }

  if (!custom_rules_text.empty()) {
    size_t pos = 0;
    while (pos < custom_rules_text.size()) {
      size_t nl = custom_rules_text.find('\n', pos);
      std::string_view line = nl == std::string_view::npos
                                  ? custom_rules_text.substr(pos)
                                  : custom_rules_text.substr(pos, nl - pos);
      CompileRuleLine(line, /*is_builtin=*/false, snap.get());
      if (nl == std::string_view::npos) {
        break;
      }
      pos = nl + 1;
    }
  }

  // Pre-build generic cosmetic CSS for the common fast-path where no domain
  // exceptions apply to a host.
  std::vector<std::string_view> unconstrained_generic;
  unconstrained_generic.reserve(snap->generic_cosmetic_rules.size());
  for (const CosmeticRule& cr : snap->generic_cosmetic_rules) {
    if (cr.exclude_domains.empty()) {
      unconstrained_generic.push_back(cr.selector);
    }
  }
  AppendCosmeticCssChunked(unconstrained_generic,
                           &snap->cached_generic_cosmetic_css);

  return snap;
}

bool CheckSimpleDomainBucket(const SimpleDomainBucket& bucket,
                             uint16_t type_bit,
                             bool is_third_party,
                             bool important_only,
                             std::string* matched_rule_out) {
  auto check_one = [&](const SimpleDomainRule& r) -> bool {
    if (important_only && !r.important) {
      return false;
    }
    if ((r.type_mask & type_bit) == 0) {
      return false;
    }
    if (!MatchesParty(r.party, is_third_party)) {
      return false;
    }
    if (matched_rule_out) {
      *matched_rule_out = r.raw_rule;
    }
    return true;
  };
  if (check_one(bucket.first)) {
    return true;
  }
  for (const SimpleDomainRule& r : bucket.extra) {
    if (check_one(r)) {
      return true;
    }
  }
  return false;
}

bool CheckNetworkRule(const NetworkRule& rule,
                      std::string_view full_url,
                      std::string_view host_and_rest,
                      std::string_view host,
                      std::string_view effective_page_host,
                      uint16_t type_bit,
                      bool is_third_party,
                      bool important_only) {
  if (important_only && !rule.important) {
    return false;
  }
  if ((rule.type_mask & type_bit) == 0) {
    return false;
  }
  if (!MatchesParty(rule.party, is_third_party)) {
    return false;
  }
  if (!MatchesDomainConstraints(effective_page_host, rule.include_domains,
                                rule.exclude_domains)) {
    return false;
  }
  return MatchesNetworkRulePattern(rule, full_url, host_and_rest, host);
}

bool MatchRuleSet(
    const base::flat_map<std::string, SimpleDomainBucket, std::less<>>&
        simple_map,
    const std::vector<NetworkRule>& rules,
    const base::flat_map<std::string, std::vector<uint32_t>, std::less<>>&
        domain_index,
    const base::flat_map<std::string, std::vector<uint32_t>, std::less<>>&
        token_index,
    const std::vector<uint32_t>& fallback_rules,
    std::string_view full_url,
    std::string_view host_and_rest,
    std::string_view host,
    std::string_view effective_page_host,
    uint16_t type_bit,
    bool is_third_party,
    bool important_only,
    std::string* matched_rule_out,
    bool* matched_important_out) {
  // 1. Walk host labels against pure domain map and domain-anchored index.
  if (!host.empty()) {
    std::string_view cur = host;
    while (!cur.empty()) {
      auto sit = simple_map.find(cur);
      if (sit != simple_map.end()) {
        // Prefer recording important flag accurately if matched.
        if (CheckSimpleDomainBucket(sit->second, type_bit, is_third_party,
                                    important_only, matched_rule_out)) {
          if (matched_important_out) {
            *matched_important_out =
                important_only ||
                CheckSimpleDomainBucket(sit->second, type_bit, is_third_party,
                                        /*important_only=*/true, nullptr);
          }
          return true;
        }
      }

      auto dit = domain_index.find(cur);
      if (dit != domain_index.end()) {
        for (uint32_t rule_id : dit->second) {
          const NetworkRule& rule = rules[rule_id];
          if (CheckNetworkRule(rule, full_url, host_and_rest, host,
                               effective_page_host, type_bit, is_third_party,
                               important_only)) {
            if (matched_rule_out) {
              *matched_rule_out = rule.raw_rule;
            }
            if (matched_important_out) {
              *matched_important_out = rule.important;
            }
            return true;
          }
        }
      }

      const size_t dot = cur.find('.');
      if (dot == std::string_view::npos) {
        break;
      }
      cur.remove_prefix(dot + 1);
    }
  }

  // 2. Scan URL alphanumeric tokens (stack-buffered, zero heap allocs for
  // typical tokens <= 64 chars) against the inverted token index.
  if (!token_index.empty()) {
    std::array<char, 64> tok_buf;
    size_t i = 0;
    while (i < full_url.size()) {
      if (!IsAsciiAlnum(full_url[i])) {
        ++i;
        continue;
      }
      const size_t start = i;
      size_t len = 0;
      while (i < full_url.size() && IsAsciiAlnum(full_url[i])) {
        if (len < tok_buf.size()) {
          tok_buf[len] = FastToLowerAscii(full_url[i]);
        }
        ++len;
        ++i;
      }
      if (len < 3) {
        continue;
      }
      std::string long_tok;
      std::string_view token_view;
      if (len <= tok_buf.size()) {
        token_view = std::string_view(tok_buf.data(), len);
      } else {
        long_tok = base::ToLowerASCII(full_url.substr(start, len));
        token_view = long_tok;
      }
      auto tit = token_index.find(token_view);
      if (tit != token_index.end()) {
        for (uint32_t rule_id : tit->second) {
          const NetworkRule& rule = rules[rule_id];
          if (CheckNetworkRule(rule, full_url, host_and_rest, host,
                               effective_page_host, type_bit, is_third_party,
                               important_only)) {
            if (matched_rule_out) {
              *matched_rule_out = rule.raw_rule;
            }
            if (matched_important_out) {
              *matched_important_out = rule.important;
            }
            return true;
          }
        }
      }
    }
  }

  // 3. Fallback rules without extractable domain/token (usually empty).
  for (uint32_t rule_id : fallback_rules) {
    const NetworkRule& rule = rules[rule_id];
    if (CheckNetworkRule(rule, full_url, host_and_rest, host,
                         effective_page_host, type_bit, is_third_party,
                         important_only)) {
      if (matched_rule_out) {
        *matched_rule_out = rule.raw_rule;
      }
      if (matched_important_out) {
        *matched_important_out = rule.important;
      }
      return true;
    }
  }

  return false;
}

}  // namespace

std::string_view MdrResourceTypeToString(MdrResourceType type) {
  switch (type) {
    case MdrResourceType::kDocument:
      return "document";
    case MdrResourceType::kSubDocument:
      return "subdocument";
    case MdrResourceType::kScript:
      return "script";
    case MdrResourceType::kImage:
      return "image";
    case MdrResourceType::kStylesheet:
      return "stylesheet";
    case MdrResourceType::kXhr:
      return "xhr";
    case MdrResourceType::kFont:
      return "font";
    case MdrResourceType::kMedia:
      return "media";
    case MdrResourceType::kPing:
      return "ping";
    case MdrResourceType::kObject:
      return "object";
    case MdrResourceType::kWebSocket:
      return "websocket";
    case MdrResourceType::kOther:
      return "other";
  }
  return "other";
}

MdrShieldsMatchResult::MdrShieldsMatchResult() = default;
MdrShieldsMatchResult::MdrShieldsMatchResult(const MdrShieldsMatchResult&) =
    default;
MdrShieldsMatchResult& MdrShieldsMatchResult::operator=(
    const MdrShieldsMatchResult&) = default;
MdrShieldsMatchResult::MdrShieldsMatchResult(MdrShieldsMatchResult&&) noexcept =
    default;
MdrShieldsMatchResult& MdrShieldsMatchResult::operator=(
    MdrShieldsMatchResult&&) noexcept = default;
MdrShieldsMatchResult::~MdrShieldsMatchResult() = default;

MdrShieldsBlockedEntry::MdrShieldsBlockedEntry() = default;
MdrShieldsBlockedEntry::MdrShieldsBlockedEntry(const MdrShieldsBlockedEntry&) =
    default;
MdrShieldsBlockedEntry& MdrShieldsBlockedEntry::operator=(
    const MdrShieldsBlockedEntry&) = default;
MdrShieldsBlockedEntry::MdrShieldsBlockedEntry(
    MdrShieldsBlockedEntry&&) noexcept = default;
MdrShieldsBlockedEntry& MdrShieldsBlockedEntry::operator=(
    MdrShieldsBlockedEntry&&) noexcept = default;
MdrShieldsBlockedEntry::~MdrShieldsBlockedEntry() = default;

base::DictValue MdrShieldsBlockedEntry::ToDict() const {
  base::DictValue d;
  d.Set("id", static_cast<double>(id));
  d.Set("tabId", tab_id);
  d.Set("url", url);
  d.Set("host", host);
  d.Set("pageHost", page_host);
  d.Set("initiator", initiator_host);
  d.Set("resourceType", resource_type);
  d.Set("rule", rule);
  d.Set("timestampMs", static_cast<double>(timestamp_ms));
  return d;
}

// ── MdrShieldsEngine::SharedState ───────────────────────────────────────────

MdrShieldsEngine::SharedState::SharedState() {
  base::AutoLock lock(config_lock_);
  RebuildSnapshotLocked();
}

MdrShieldsEngine::SharedState::~SharedState() = default;

scoped_refptr<const MdrShieldsEngine::Snapshot>
MdrShieldsEngine::SharedState::GetSnapshot() const {
  base::AutoLock lock(snapshot_lock_);
  return snapshot_;
}

void MdrShieldsEngine::SharedState::RebuildSnapshotLocked() {
  auto next = BuildSnapshot(global_enabled_.load(std::memory_order_acquire),
                            paused_hosts_, custom_rules_text_);
  base::AutoLock snap_lock(snapshot_lock_);
  snapshot_ = std::move(next);
}

bool MdrShieldsEngine::SharedState::IsHostPaused(std::string_view host) const {
  auto snap = GetSnapshot();
  return snap && snap->IsHostPaused(host);
}

MdrShieldsMatchResult MdrShieldsEngine::SharedState::Evaluate(
    const GURL& url,
    const std::optional<url::Origin>& initiator,
    MdrResourceType resource_type,
    std::string_view page_host) const {
  MdrShieldsMatchResult result;
  if (!global_enabled_.load(std::memory_order_acquire)) {
    return result;
  }
  if (!url.is_valid() ||
      (!url.SchemeIsHTTPOrHTTPS() && !url.SchemeIsWSOrWSS())) {
    return result;
  }

  scoped_refptr<const Snapshot> snap = GetSnapshot();
  if (!snap || !snap->global_enabled) {
    return result;
  }

  // Determine the effective top/page host for pause checks & `$domain=` rules
  // without heap allocations on the common canonical-host fast-path.
  std::string normalized_page_host_buf;
  std::string_view effective_page_host;
  if (!page_host.empty()) {
    if (IsAlreadyNormalizedHost(page_host)) {
      effective_page_host = page_host;
    } else {
      normalized_page_host_buf = NormalizeHost(page_host);
      effective_page_host = normalized_page_host_buf;
    }
  } else if (initiator.has_value() && !initiator->opaque()) {
    if (IsAlreadyNormalizedHost(initiator->host())) {
      effective_page_host = initiator->host();
    } else {
      normalized_page_host_buf = base::ToLowerASCII(initiator->host());
      effective_page_host = normalized_page_host_buf;
    }
  } else if (url.has_host()) {
    if (IsAlreadyNormalizedHost(url.host())) {
      effective_page_host = url.host();
    } else {
      normalized_page_host_buf = base::ToLowerASCII(url.host());
      effective_page_host = normalized_page_host_buf;
    }
  }

  // Never block requests on a site where the user paused Shields or added a
  // `@@||site^$document` exception rule.
  if (!effective_page_host.empty() &&
      (snap->IsHostPaused(effective_page_host) ||
       snap->IsDocumentAllowlisted(effective_page_host))) {
    return result;
  }

  const std::string_view full_url = url.spec();
  const std::string_view host = url.host();
  // Slice |full_url| from the beginning of the host (right after "://").
  std::string_view host_and_rest = full_url;
  const size_t scheme_sep = full_url.find("://");
  if (scheme_sep != std::string_view::npos) {
    host_and_rest = full_url.substr(scheme_sep + 3);
    // Strip optional userinfo@ if present before host.
    const size_t slash = host_and_rest.find('/');
    const size_t at = host_and_rest.find('@');
    if (at != std::string_view::npos &&
        (slash == std::string_view::npos || at < slash)) {
      host_and_rest.remove_prefix(at + 1);
    }
  }

  const uint16_t type_bit = static_cast<uint16_t>(resource_type);
  const bool is_third_party =
      IsThirdPartyRequest(url, initiator, effective_page_host);

  std::string matched_block_rule;
  bool matched_important = false;
  if (!MatchRuleSet(snap->simple_domain_blocks, snap->block_rules,
                    snap->domain_block_index, snap->token_block_index,
                    snap->fallback_block_rules, full_url, host_and_rest, host,
                    effective_page_host, type_bit, is_third_party,
                    /*important_only=*/false, &matched_block_rule,
                    &matched_important)) {
    return result;
  }

  // Check exception rules (`@@...`). An `$important` block rule can only be
  // overridden by an `$important` exception rule (standard uBO semantics).
  if (MatchRuleSet(snap->simple_domain_allows, snap->allow_rules,
                   snap->domain_allow_index, snap->token_allow_index,
                   snap->fallback_allow_rules, full_url, host_and_rest, host,
                   effective_page_host, type_bit, is_third_party,
                   /*important_only=*/matched_important, nullptr, nullptr)) {
    if (!matched_important && snap->has_important_block_rules) {
      std::string important_block_rule;
      if (MatchRuleSet(snap->simple_domain_blocks, snap->block_rules,
                       snap->domain_block_index, snap->token_block_index,
                       snap->fallback_block_rules, full_url, host_and_rest,
                       host, effective_page_host, type_bit, is_third_party,
                       /*important_only=*/true, &important_block_rule,
                       nullptr) &&
          !MatchRuleSet(snap->simple_domain_allows, snap->allow_rules,
                        snap->domain_allow_index, snap->token_allow_index,
                        snap->fallback_allow_rules, full_url, host_and_rest,
                        host, effective_page_host, type_bit, is_third_party,
                        /*important_only=*/true, nullptr, nullptr)) {
        result.blocked = true;
        result.matched_rule = std::move(important_block_rule);
        return result;
      }
    }
    return result;
  }

  result.blocked = true;
  result.matched_rule = std::move(matched_block_rule);
  return result;
}

std::string MdrShieldsEngine::SharedState::GetCosmeticCssForHost(
    std::string_view raw_host) const {
  if (!global_enabled_.load(std::memory_order_acquire) ||
      !cosmetic_enabled_.load(std::memory_order_acquire) || raw_host.empty()) {
    return {};
  }
  scoped_refptr<const Snapshot> snap = GetSnapshot();
  if (!snap || !snap->global_enabled || snap->IsHostPaused(raw_host) ||
      snap->IsDocumentAllowlisted(raw_host)) {
    return {};
  }

  const std::string host = NormalizeHost(raw_host);
  if (host.empty()) {
    return {};
  }

  // Collect cosmetic exception selectors applicable to |host|.
  base::flat_set<std::string_view> excepted;
  for (const CosmeticRule& ex : snap->cosmetic_exceptions) {
    if (MatchesDomainConstraints(host, ex.include_domains,
                                 ex.exclude_domains)) {
      excepted.insert(ex.selector);
    }
  }

  std::string css;
  if (excepted.empty()) {
    css = snap->cached_generic_cosmetic_css;
    // Also check generic cosmetic rules that had `~excluded.com` domains.
    std::vector<std::string_view> conditional_generic;
    for (const CosmeticRule& cr : snap->generic_cosmetic_rules) {
      if (!cr.exclude_domains.empty() &&
          MatchesDomainConstraints(host, cr.include_domains,
                                   cr.exclude_domains)) {
        conditional_generic.push_back(cr.selector);
      }
    }
    AppendCosmeticCssChunked(conditional_generic, &css);
  } else {
    std::vector<std::string_view> filtered_generic;
    filtered_generic.reserve(snap->generic_cosmetic_rules.size());
    for (const CosmeticRule& cr : snap->generic_cosmetic_rules) {
      if (!excepted.contains(cr.selector) &&
          MatchesDomainConstraints(host, cr.include_domains,
                                   cr.exclude_domains)) {
        filtered_generic.push_back(cr.selector);
      }
    }
    AppendCosmeticCssChunked(filtered_generic, &css);
  }

  // Collect domain-specific cosmetic selectors by walking parent host labels.
  std::vector<std::string_view> domain_selectors;
  base::flat_set<uint32_t> seen_indices;
  std::string_view cur = host;
  while (!cur.empty()) {
    auto it = snap->domain_cosmetic_index.find(cur);
    if (it != snap->domain_cosmetic_index.end()) {
      for (uint32_t idx : it->second) {
        if (!seen_indices.insert(idx).second) {
          continue;
        }
        const CosmeticRule& cr = snap->domain_cosmetic_rules[idx];
        if (!excepted.contains(cr.selector) &&
            MatchesDomainConstraints(host, cr.include_domains,
                                     cr.exclude_domains)) {
          domain_selectors.push_back(cr.selector);
        }
      }
    }
    const size_t dot = cur.find('.');
    if (dot == std::string_view::npos) {
      break;
    }
    cur.remove_prefix(dot + 1);
  }

  if (!domain_selectors.empty()) {
    AppendCosmeticCssChunked(domain_selectors, &css);
  }
  return css;
}

void MdrShieldsEngine::SharedState::RecordBlocked(
    int tab_id,
    const GURL& url,
    std::string_view page_host,
    std::string_view initiator_host,
    MdrResourceType resource_type,
    std::string_view matched_rule) {
  total_blocked_.fetch_add(1, std::memory_order_relaxed);

  MdrShieldsBlockedEntry entry;
  entry.id = next_entry_id_.fetch_add(1, std::memory_order_relaxed);
  entry.tab_id = tab_id;
  entry.url = url.spec();
  entry.host = url.GetHost();
  entry.page_host = std::string(page_host);
  entry.initiator_host = std::string(initiator_host);
  entry.resource_type = std::string(MdrResourceTypeToString(resource_type));
  entry.rule = std::string(matched_rule);
  entry.timestamp_ms = base::Time::Now().InMillisecondsSinceUnixEpoch();

  BlockedCallback cb_copy;
  scoped_refptr<base::SequencedTaskRunner> runner_copy;
  {
    base::AutoLock lock(stats_lock_);
    if (tab_id > 0) {
      ++blocked_by_tab_[tab_id];
    }
    recent_blocked_.push_back(entry);
    if (recent_blocked_.size() > kMaxRecentBlocked) {
      recent_blocked_.pop_front();
    }
    if (on_blocked_callback_ && callback_runner_) {
      cb_copy = on_blocked_callback_;
      runner_copy = callback_runner_;
    }
  }

  if (cb_copy && runner_copy) {
    runner_copy->PostTask(FROM_HERE, base::BindOnce(std::move(cb_copy),
                                                    std::move(entry)));
  }
}

void MdrShieldsEngine::SharedState::ResetTabBlockedCount(int tab_id) {
  if (tab_id <= 0) {
    return;
  }
  base::AutoLock lock(stats_lock_);
  blocked_by_tab_.erase(tab_id);
}

uint64_t MdrShieldsEngine::SharedState::GetTotalBlockedCount() const {
  return total_blocked_.load(std::memory_order_relaxed);
}

uint64_t MdrShieldsEngine::SharedState::GetTabBlockedCount(int tab_id) const {
  if (tab_id <= 0) {
    return 0;
  }
  base::AutoLock lock(stats_lock_);
  auto it = blocked_by_tab_.find(tab_id);
  return it != blocked_by_tab_.end() ? it->second : 0;
}

base::ListValue MdrShieldsEngine::SharedState::GetRecentBlocked(
    int tab_id,
    size_t limit) const {
  const size_t cap =
      std::clamp<size_t>(limit == 0 ? 100 : limit, 1, kMaxRecentBlocked);
  base::ListValue out;
  base::AutoLock lock(stats_lock_);
  // Return newest-first so UI/logs show the most recent blocks immediately.
  for (auto it = recent_blocked_.rbegin();
       it != recent_blocked_.rend() && out.size() < cap; ++it) {
    if (tab_id > 0 && it->tab_id != tab_id) {
      continue;
    }
    out.Append(it->ToDict());
  }
  return out;
}

base::DictValue MdrShieldsEngine::SharedState::GetStatusDict(
    int tab_id,
    std::string_view host) const {
  scoped_refptr<const Snapshot> snap = GetSnapshot();
  const std::string norm_host = NormalizeHost(host);

  base::DictValue d;
  d.Set("enabled", global_enabled_.load(std::memory_order_acquire));
  d.Set("cosmeticEnabled", cosmetic_enabled_.load(std::memory_order_acquire));
  d.Set("host", norm_host);
  d.Set("hostPaused", snap && !norm_host.empty() && snap->IsHostPaused(norm_host));
  d.Set("totalBlocked", static_cast<double>(GetTotalBlockedCount()));
  d.Set("tabBlocked", static_cast<double>(GetTabBlockedCount(tab_id)));
  d.Set("builtinRuleCount",
        static_cast<int>(snap ? snap->builtin_rule_count : 0));
  d.Set("customRuleCount",
        static_cast<int>(snap ? snap->custom_rule_count : 0));
  d.Set("networkRuleCount",
        static_cast<int>(snap ? snap->network_rule_count : 0));
  d.Set("cosmeticRuleCount",
        static_cast<int>(snap ? snap->cosmetic_rule_count : 0));
  base::ListValue paused_list;
  if (snap) {
    for (const std::string& h : snap->paused_hosts) {
      paused_list.Append(h);
    }
  }
  d.Set("pausedHosts", std::move(paused_list));
  return d;
}

void MdrShieldsEngine::SharedState::ClearStats() {
  total_blocked_.store(0, std::memory_order_relaxed);
  base::AutoLock lock(stats_lock_);
  blocked_by_tab_.clear();
  recent_blocked_.clear();
}

void MdrShieldsEngine::SharedState::SetGlobalEnabled(bool enabled) {
  global_enabled_.store(enabled, std::memory_order_release);
  base::AutoLock lock(config_lock_);
  RebuildSnapshotLocked();
}

void MdrShieldsEngine::SharedState::SetCosmeticEnabled(bool enabled) {
  cosmetic_enabled_.store(enabled, std::memory_order_release);
}

void MdrShieldsEngine::SharedState::SetHostPaused(const std::string& host,
                                                  bool paused) {
  const std::string norm = NormalizeHost(host);
  if (norm.empty()) {
    return;
  }
  base::AutoLock lock(config_lock_);
  if (paused) {
    paused_hosts_.insert(norm);
  } else {
    paused_hosts_.erase(norm);
  }
  RebuildSnapshotLocked();
}

void MdrShieldsEngine::SharedState::LoadPausedHosts(
    const std::vector<std::string>& hosts) {
  base::AutoLock lock(config_lock_);
  paused_hosts_.clear();
  for (const std::string& h : hosts) {
    std::string norm = NormalizeHost(h);
    if (!norm.empty()) {
      paused_hosts_.insert(std::move(norm));
    }
  }
  RebuildSnapshotLocked();
}

void MdrShieldsEngine::SharedState::LoadPausedHosts(
    const base::ListValue& hosts) {
  base::AutoLock lock(config_lock_);
  paused_hosts_.clear();
  for (const base::Value& entry : hosts) {
    if (entry.is_string()) {
      std::string norm = NormalizeHost(entry.GetString());
      if (!norm.empty()) {
        paused_hosts_.insert(std::move(norm));
      }
    }
  }
  RebuildSnapshotLocked();
}

std::vector<std::string> MdrShieldsEngine::SharedState::GetPausedHosts() const {
  base::AutoLock lock(config_lock_);
  return std::vector<std::string>(paused_hosts_.begin(), paused_hosts_.end());
}

base::ListValue MdrShieldsEngine::SharedState::ListPausedHosts() const {
  base::AutoLock lock(config_lock_);
  base::ListValue list;
  for (const std::string& h : paused_hosts_) {
    list.Append(h);
  }
  return list;
}

void MdrShieldsEngine::SharedState::SetCustomRules(
    const std::string& rules_text) {
  base::AutoLock lock(config_lock_);
  custom_rules_text_ = rules_text;
  RebuildSnapshotLocked();
}

void MdrShieldsEngine::SharedState::AppendCustomRules(
    const std::string& rules_text) {
  if (rules_text.empty()) {
    return;
  }
  base::AutoLock lock(config_lock_);
  if (!custom_rules_text_.empty() && custom_rules_text_.back() != '\n') {
    custom_rules_text_.push_back('\n');
  }
  custom_rules_text_.append(rules_text);
  RebuildSnapshotLocked();
}

std::string MdrShieldsEngine::SharedState::GetCustomRules() const {
  base::AutoLock lock(config_lock_);
  return custom_rules_text_;
}

void MdrShieldsEngine::SharedState::SetBlockedObserver(
    BlockedCallback callback,
    scoped_refptr<base::SequencedTaskRunner> callback_runner) {
  base::AutoLock lock(stats_lock_);
  on_blocked_callback_ = std::move(callback);
  callback_runner_ = std::move(callback_runner);
}

// ── MdrShieldsEngine ────────────────────────────────────────────────────────

MdrShieldsEngine::MdrShieldsEngine()
    : state_(base::MakeRefCounted<SharedState>()) {}

MdrShieldsEngine::~MdrShieldsEngine() = default;

// static
MdrResourceType MdrShieldsEngine::FromBlinkResourceType(
    blink::mojom::ResourceType blink_type) {
  switch (blink_type) {
    case blink::mojom::ResourceType::kMainFrame:
    case blink::mojom::ResourceType::kNavigationPreloadMainFrame:
      return MdrResourceType::kDocument;
    case blink::mojom::ResourceType::kSubFrame:
    case blink::mojom::ResourceType::kNavigationPreloadSubFrame:
      return MdrResourceType::kSubDocument;
    case blink::mojom::ResourceType::kStylesheet:
      return MdrResourceType::kStylesheet;
    case blink::mojom::ResourceType::kScript:
    case blink::mojom::ResourceType::kWorker:
    case blink::mojom::ResourceType::kSharedWorker:
    case blink::mojom::ResourceType::kServiceWorker:
      return MdrResourceType::kScript;
    case blink::mojom::ResourceType::kImage:
    case blink::mojom::ResourceType::kFavicon:
      return MdrResourceType::kImage;
    case blink::mojom::ResourceType::kFontResource:
      return MdrResourceType::kFont;
    case blink::mojom::ResourceType::kObject:
    case blink::mojom::ResourceType::kPluginResource:
      return MdrResourceType::kObject;
    case blink::mojom::ResourceType::kMedia:
      return MdrResourceType::kMedia;
    case blink::mojom::ResourceType::kXhr:
    case blink::mojom::ResourceType::kJson:
      return MdrResourceType::kXhr;
    case blink::mojom::ResourceType::kPing:
    case blink::mojom::ResourceType::kCspReport:
      return MdrResourceType::kPing;
    case blink::mojom::ResourceType::kSubResource:
    case blink::mojom::ResourceType::kPrefetch:
      return MdrResourceType::kOther;
  }
  return MdrResourceType::kOther;
}

// static
MdrResourceType MdrShieldsEngine::ResolveResourceType(
    const network::ResourceRequest& request) {
  if (request.url.SchemeIsWSOrWSS()) {
    return MdrResourceType::kWebSocket;
  }

  using Dest = network::mojom::RequestDestination;
  switch (request.destination) {
    case Dest::kDocument:
      return request.is_outermost_main_frame ? MdrResourceType::kDocument
                                             : MdrResourceType::kSubDocument;
    case Dest::kFrame:
    case Dest::kIframe:
    case Dest::kFencedframe:
      return MdrResourceType::kSubDocument;
    case Dest::kScript:
    case Dest::kWorker:
    case Dest::kSharedWorker:
    case Dest::kServiceWorker:
    case Dest::kAudioWorklet:
    case Dest::kPaintWorklet:
      return MdrResourceType::kScript;
    case Dest::kImage:
      return MdrResourceType::kImage;
    case Dest::kStyle:
    case Dest::kXslt:
      return MdrResourceType::kStylesheet;
    case Dest::kFont:
      return MdrResourceType::kFont;
    case Dest::kAudio:
    case Dest::kVideo:
    case Dest::kTrack:
      return MdrResourceType::kMedia;
    case Dest::kObject:
    case Dest::kEmbed:
      return MdrResourceType::kObject;
    case Dest::kReport:
      return MdrResourceType::kPing;
    case Dest::kJson:
      return MdrResourceType::kXhr;
    case Dest::kEmpty:
    default:
      break;
  }

  // Destination is kEmpty (typical for fetch(), XMLHttpRequest, sendBeacon,
  // or legacy ResourceType callers). Inspect resource_type & fetch flags.
  const auto blink_type =
      static_cast<blink::mojom::ResourceType>(request.resource_type);
  if (blink_type == blink::mojom::ResourceType::kMainFrame) {
    if (request.mode == network::mojom::RequestMode::kNavigate ||
        request.is_outermost_main_frame) {
      return MdrResourceType::kDocument;
    }
    if (request.is_fetch_like_api) {
      return MdrResourceType::kXhr;
    }
    if (request.keepalive) {
      return MdrResourceType::kPing;
    }
    return MdrResourceType::kOther;
  }
  if (blink_type == blink::mojom::ResourceType::kSubResource &&
      request.is_fetch_like_api) {
    return MdrResourceType::kXhr;
  }
  return FromBlinkResourceType(blink_type);
}

void MdrShieldsEngine::SetGlobalEnabled(bool enabled) {
  state_->SetGlobalEnabled(enabled);
}

bool MdrShieldsEngine::IsGlobalEnabled() const {
  return state_->IsGlobalEnabled();
}

void MdrShieldsEngine::SetCosmeticEnabled(bool enabled) {
  state_->SetCosmeticEnabled(enabled);
}

bool MdrShieldsEngine::IsCosmeticEnabled() const {
  return state_->IsCosmeticEnabled();
}

void MdrShieldsEngine::SetHostPaused(const std::string& host, bool paused) {
  state_->SetHostPaused(host, paused);
}

bool MdrShieldsEngine::IsHostPaused(std::string_view host) const {
  return state_->IsHostPaused(host);
}

void MdrShieldsEngine::LoadPausedHosts(const std::vector<std::string>& hosts) {
  state_->LoadPausedHosts(hosts);
}

void MdrShieldsEngine::LoadPausedHosts(const base::ListValue& hosts) {
  state_->LoadPausedHosts(hosts);
}

std::vector<std::string> MdrShieldsEngine::GetPausedHosts() const {
  return state_->GetPausedHosts();
}

base::ListValue MdrShieldsEngine::ListPausedHosts() const {
  return state_->ListPausedHosts();
}

void MdrShieldsEngine::SetCustomRules(const std::string& rules_text) {
  state_->SetCustomRules(rules_text);
}

void MdrShieldsEngine::AppendCustomRules(const std::string& rules_text) {
  state_->AppendCustomRules(rules_text);
}

std::string MdrShieldsEngine::GetCustomRules() const {
  return state_->GetCustomRules();
}

MdrShieldsMatchResult MdrShieldsEngine::Evaluate(
    const GURL& url,
    const std::optional<url::Origin>& initiator,
    MdrResourceType resource_type,
    std::string_view page_host) const {
  return state_->Evaluate(url, initiator, resource_type, page_host);
}

bool MdrShieldsEngine::ShouldBlock(const GURL& url,
                                   const std::optional<url::Origin>& initiator,
                                   MdrResourceType resource_type,
                                   std::string_view page_host,
                                   std::string* matched_rule_out) const {
  MdrShieldsMatchResult res =
      state_->Evaluate(url, initiator, resource_type, page_host);
  if (res.blocked && matched_rule_out) {
    *matched_rule_out = std::move(res.matched_rule);
  }
  return res.blocked;
}

bool MdrShieldsEngine::ShouldBlock(const GURL& url,
                                   const std::optional<url::Origin>& initiator,
                                   blink::mojom::ResourceType resource_type,
                                   std::string_view page_host,
                                   std::string* matched_rule_out) const {
  return ShouldBlock(url, initiator, FromBlinkResourceType(resource_type),
                     page_host, matched_rule_out);
}

std::string MdrShieldsEngine::GetCosmeticCssForHost(
    std::string_view host) const {
  return state_->GetCosmeticCssForHost(host);
}

void MdrShieldsEngine::RecordBlocked(int tab_id,
                                     const GURL& url,
                                     std::string_view page_host,
                                     std::string_view initiator_host,
                                     MdrResourceType resource_type,
                                     std::string_view matched_rule) {
  state_->RecordBlocked(tab_id, url, page_host, initiator_host, resource_type,
                        matched_rule);
}

void MdrShieldsEngine::ResetTabBlockedCount(int tab_id) {
  state_->ResetTabBlockedCount(tab_id);
}

uint64_t MdrShieldsEngine::GetTotalBlockedCount() const {
  return state_->GetTotalBlockedCount();
}

uint64_t MdrShieldsEngine::GetTabBlockedCount(int tab_id) const {
  return state_->GetTabBlockedCount(tab_id);
}

base::ListValue MdrShieldsEngine::GetRecentBlocked(int tab_id,
                                                   size_t limit) const {
  return state_->GetRecentBlocked(tab_id, limit);
}

base::DictValue MdrShieldsEngine::GetStatusDict(int tab_id,
                                                std::string_view host) const {
  return state_->GetStatusDict(tab_id, host);
}

void MdrShieldsEngine::ClearStats() {
  state_->ClearStats();
}

void MdrShieldsEngine::SetBlockedObserver(
    BlockedCallback callback,
    scoped_refptr<base::SequencedTaskRunner> callback_runner) {
  state_->SetBlockedObserver(std::move(callback), std::move(callback_runner));
}

}  // namespace mdr
