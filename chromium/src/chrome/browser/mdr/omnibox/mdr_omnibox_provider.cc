// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/omnibox/mdr_omnibox_provider.h"

#include <algorithm>
#include <array>
#include <utility>
#include <vector>

#include "base/functional/bind.h"
#include "base/functional/callback.h"
#include "base/strings/string_util.h"
#include "base/strings/utf_string_conversions.h"
#include "chrome/browser/bookmarks/bookmark_model_factory.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/mdr_shell_delegate.h"
#include "chrome/browser/mdr/storage/mdr_database.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/browser_window/public/profile_browser_collection.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "components/bookmarks/browser/bookmark_model.h"
#include "components/bookmarks/browser/titled_url_match.h"
#include "components/bookmarks/browser/titled_url_node.h"
#include "components/omnibox/browser/actions/omnibox_action.h"
#include "components/omnibox/browser/actions/omnibox_action_concepts.h"
#include "components/omnibox/browser/autocomplete_input.h"
#include "components/omnibox/browser/autocomplete_match.h"
#include "components/omnibox/browser/autocomplete_match_type.h"
#include "components/omnibox/browser/autocomplete_provider_client.h"
#include "components/omnibox/browser/autocomplete_provider_listener.h"
#include "components/query_parser/query_parser.h"
#include "components/sessions/content/session_tab_helper.h"
#include "content/public/browser/web_contents.h"
#include "ui/base/page_transition_types.h"
#include "url/gurl.h"

namespace mdr {

namespace {

// Takeover OmniboxAction executing an arbitrary callback on the UI thread
// when the user presses Enter on a % tab switch or /command match.
class MdrCallbackOmniboxAction : public OmniboxAction {
 public:
  MdrCallbackOmniboxAction(std::u16string label,
                           base::RepeatingClosure callback)
      : OmniboxAction(LabelStrings(label, label, label, label), GURL()),
        callback_(std::move(callback)) {}

  void Execute(ExecutionContext& /*context*/) const override {
    if (callback_) {
      callback_.Run();
    }
  }

  OmniboxActionId ActionId() const override {
    return OmniboxActionId::EXTENSION_ACTION;
  }

 private:
  ~MdrCallbackOmniboxAction() override = default;
  base::RepeatingClosure callback_;
};

struct BuiltinPageDef {
  const char* url;
  const char* title;
};

constexpr std::array<BuiltinPageDef, 19> kBuiltinMdrPages = {{
    {"mdr://home/", "MDR Home"},
    {"mdr://reader/", "Universal Reader"},
    {"mdr://lab/", "CS Interactive Lab"},
    {"mdr://roadmap/", "CS Knowledge Roadmap"},
    {"mdr://xray/", "Network X-Ray"},
    {"mdr://proxy/", "Mihomo Proxy Panel"},
    {"mdr://scripts/", "UserScripts & Writable Web"},
    {"mdr://ai/", "BYOK AI Gateway"},
    {kMdrMatrixUrl, "Matrix Chat"},
    {"mdr://feeds/", "RSS & Atom Feeds"},
    {"mdr://bench/", "Human Benchmark"},
    {"mdr://tools/", "Swiss Army Dev Tools"},
    {"mdr://hw/", "Hardware Test Lab"},
    {"mdr://focus/", "Focus Pomodoro & White Noise"},
    {"mdr://pad/", "Markdown Scratchpad"},
    {"mdr://arcade/", "Offline Arcade"},
    {"mdr://sidepanel/", "MDR Side Sheet"},
    {"mdr://settings/", "MDR Settings"},
    {"lab://dsa/", "CS Lab Sandbox (lab://)"},
}};

AutocompleteMatch MakeNavMatch(AutocompleteProvider* provider,
                               int relevance,
                               const GURL& url,
                               const std::u16string& title,
                               const std::u16string& badge) {
  AutocompleteMatch match(provider, relevance, /*deletable=*/false,
                          omnibox::AutocompleteMatchType::kNavsuggest);
  match.destination_url = url;
  match.fill_into_edit = base::UTF8ToUTF16(url.spec());
  match.contents = base::UTF8ToUTF16(url.spec());
  match.contents_class = {{0, ACMatchClassification::URL}};
  match.description = badge.empty() ? title : (badge + u" " + title);
  match.description_class = {{0, ACMatchClassification::NONE}};
  match.transition = ui::PAGE_TRANSITION_TYPED;
  return match;
}

AutocompleteMatch MakeActionMatch(AutocompleteProvider* provider,
                                  int relevance,
                                  const std::u16string& title,
                                  const std::u16string& subtitle,
                                  base::RepeatingClosure callback) {
  AutocompleteMatch match(provider, relevance, /*deletable=*/false,
                          omnibox::AutocompleteMatchType::kOpenTab);
  match.destination_url = GURL("mdr://home/");
  match.fill_into_edit = title;
  match.contents = title;
  match.contents_class = {{0, ACMatchClassification::MATCH}};
  match.description = subtitle;
  match.description_class = {{0, ACMatchClassification::DIM}};
  match.takeover_action =
      base::MakeRefCounted<MdrCallbackOmniboxAction>(title, std::move(callback));
  match.transition = ui::PAGE_TRANSITION_GENERATED;
  return match;
}

}  // namespace

MdrOmniboxProvider::MdrOmniboxProvider(Profile* profile,
                                       AutocompleteProviderClient* /*client*/,
                                       AutocompleteProviderListener* listener)
    : AutocompleteProvider(AutocompleteProvider::Type::kBuiltin),
      profile_(profile) {
  if (listener) {
    AddListener(listener);
  }
}

MdrOmniboxProvider::~MdrOmniboxProvider() = default;

void MdrOmniboxProvider::Start(const AutocompleteInput& input,
                               bool /*minimal_changes*/) {
  matches_.clear();
  done_ = true;
  ++fts_request_seq_;

  if (!profile_ || input.IsZeroSuggest() || input.text().empty()) {
    return;
  }

  std::u16string trimmed;
  base::TrimWhitespace(input.text(), base::TRIM_LEADING, &trimmed);
  if (trimmed.empty()) {
    return;
  }

  const char16_t prefix = trimmed[0];
  if (prefix == u'*' && (trimmed.size() == 1 || trimmed[1] == u' ')) {
    std::u16string q;
    base::TrimWhitespace(trimmed.substr(1), base::TRIM_ALL, &q);
    MatchBookmarks(q);
    return;
  }

  if (prefix == u'%' && (trimmed.size() == 1 || trimmed[1] == u' ')) {
    std::u16string q;
    base::TrimWhitespace(trimmed.substr(1), base::TRIM_ALL, &q);
    MatchOpenTabs(q);
    return;
  }

  if (prefix == u'^' && (trimmed.size() == 1 || trimmed[1] == u' ')) {
    std::string q = base::UTF16ToUTF8(trimmed.substr(1));
    base::TrimWhitespaceASCII(q, base::TRIM_ALL, &q);
    StartFtsHistorySearch(q);
    return;
  }

  if (prefix == u'/') {
    std::string q = base::UTF16ToUTF8(trimmed.substr(1));
    base::TrimWhitespaceASCII(q, base::TRIM_ALL, &q);
    MatchCommands(q);
    return;
  }

  const std::string lower = base::ToLowerASCII(base::UTF16ToUTF8(trimmed));
  if (lower.starts_with("mdr:") || lower.starts_with("lab:") ||
      lower.starts_with("mdr")) {
    MatchBuiltinMdrPages(lower);
  }
}

void MdrOmniboxProvider::Stop(AutocompleteStopReason stop_reason) {
  AutocompleteProvider::Stop(stop_reason);
  ++fts_request_seq_;
  weak_factory_.InvalidateWeakPtrs();
}

void MdrOmniboxProvider::MatchBookmarks(const std::u16string& query) {
  bookmarks::BookmarkModel* model =
      BookmarkModelFactory::GetForBrowserContext(profile_);
  if (!model || !model->loaded()) {
    return;
  }

  int relevance = 1480;
  if (!query.empty()) {
    std::vector<bookmarks::TitledUrlMatch> results = model->GetBookmarksMatching(
        query, /*max_count=*/10, query_parser::MatchingAlgorithm::DEFAULT);
    for (const auto& m : results) {
      matches_.push_back(MakeNavMatch(
          this, relevance--, m.node->GetTitledUrlNodeUrl(),
          m.node->GetTitledUrlNodeTitle(), u"[★]"));
    }
    return;
  }

  // Empty `* ` query: list top bookmarks from bookmark bar.
  const bookmarks::BookmarkNode* bar = model->bookmark_bar_node();
  if (!bar) {
    return;
  }
  for (const auto& child : bar->children()) {
    if (matches_.size() >= 8) {
      break;
    }
    if (child->is_url()) {
      matches_.push_back(MakeNavMatch(this, relevance--, child->url(),
                                      child->GetTitle(), u"[★]"));
    }
  }
}

void MdrOmniboxProvider::MatchOpenTabs(const std::u16string& query) {
  ProfileBrowserCollection* collection =
      ProfileBrowserCollection::GetForProfile(profile_);
  if (!collection) {
    return;
  }
  const std::string lower_q = base::ToLowerASCII(base::UTF16ToUTF8(query));
  int relevance = 1485;

  collection->ForEach(
      [&](BrowserWindowInterface* browser) {
        TabStripModel* model = browser ? browser->GetTabStripModel() : nullptr;
        if (!model) {
          return true;
        }
        for (int i = 0; i < model->count(); ++i) {
          if (matches_.size() >= 10) {
            return false;
          }
          content::WebContents* wc = model->GetWebContentsAt(i);
          if (!wc) {
            continue;
          }
          const std::u16string title = wc->GetTitle();
          const std::string url_str = wc->GetLastCommittedURL().spec();
          const std::string haystack = base::ToLowerASCII(
              base::UTF16ToUTF8(title) + " " + url_str);
          if (!lower_q.empty() &&
              haystack.find(lower_q) == std::string::npos) {
            continue;
          }
          const int tab_id = sessions::SessionTabHelper::IdForTab(wc).id();
          Profile* prof = profile_;
          matches_.push_back(MakeActionMatch(
              this, relevance--,
              (wc->IsCurrentlyAudible() ? u"♪ " : u"Tab: ") +
                  (title.empty() ? base::UTF8ToUTF16(url_str) : title),
              base::UTF8ToUTF16(url_str),
              base::BindRepeating(
                  [](Profile* p, int tid) {
                    if (MdrCoreService* core =
                            MdrCoreServiceFactory::GetForProfile(p);
                        core && core->shell_delegate()) {
                      core->shell_delegate()->FocusTab(p, tid);
                    }
                  },
                  prof, tab_id)));
        }
        return true;
      },
      BrowserCollection::Order::kActivation);
}

void MdrOmniboxProvider::StartFtsHistorySearch(const std::string& query) {
  MdrCoreService* core = MdrCoreServiceFactory::GetForProfile(profile_);
  if (!core) {
    return;
  }
  done_ = false;
  const uint64_t req_id = ++fts_request_seq_;
  core->db()
      .AsyncCall(&MdrDatabase::SearchHistoryFts)
      .WithArgs(query, 10)
      .Then(base::BindOnce(&MdrOmniboxProvider::OnFtsHistoryResults,
                           weak_factory_.GetWeakPtr(), req_id));
}

void MdrOmniboxProvider::OnFtsHistoryResults(uint64_t request_id,
                                             base::ListValue hits) {
  if (request_id != fts_request_seq_) {
    return;
  }
  done_ = true;
  matches_.clear();

  int relevance = 1475;
  for (const auto& item : hits) {
    const base::DictValue* d = item.GetIfDict();
    if (!d) {
      continue;
    }
    const std::string* url_str = d->FindString("url");
    if (!url_str || url_str->empty()) {
      continue;
    }
    const GURL url(*url_str);
    if (!url.is_valid()) {
      continue;
    }
    const std::string* title = d->FindString("title");
    const std::string* snippet = d->FindString("snippet");
    std::u16string desc =
        title && !title->empty() ? base::UTF8ToUTF16(*title)
                                 : base::UTF8ToUTF16(*url_str);
    if (snippet && !snippet->empty()) {
      std::string short_snip = snippet->substr(0, 72);
      desc += u" — " + base::UTF8ToUTF16(short_snip);
    }
    matches_.push_back(MakeNavMatch(this, relevance--, url, desc, u"[FTS5]"));
  }
  NotifyListeners(/*updated_matches=*/!matches_.empty());
}

void MdrOmniboxProvider::MatchCommands(const std::string& query) {
  const std::string lower_q = base::ToLowerASCII(query);
  Profile* prof = profile_;
  int relevance = 1495;

  // 1. /music next|prev|pause|play|toggle|mute remote control.
  if (lower_q.starts_with("music")) {
    std::string sub = lower_q.size() > 5 ? lower_q.substr(5) : "";
    base::TrimWhitespaceASCII(sub, base::TRIM_ALL, &sub);
    static constexpr std::array<std::pair<const char*, const char*>, 5>
        kMusicActions = {{
            {"toggle", "Play / Pause background media"},
            {"next", "Skip to next track"},
            {"prev", "Previous track"},
            {"pause", "Pause background media"},
            {"mute", "Toggle media mute"},
        }};
    for (const auto& [act, desc] : kMusicActions) {
      if (!sub.empty() && std::string_view(act).find(sub) == std::string_view::npos) {
        continue;
      }
      const std::string action_name(act);
      matches_.push_back(MakeActionMatch(
          this, relevance--, u"/music " + base::UTF8ToUTF16(action_name),
          base::UTF8ToUTF16(desc),
          base::BindRepeating(
              [](Profile* p, std::string action) {
                if (MdrCoreService* core =
                        MdrCoreServiceFactory::GetForProfile(p);
                    core && core->shell_delegate()) {
                  core->shell_delegate()->ControlMediaSession(p, action);
                }
              },
              prof, action_name)));
    }
  }

  // 2. Quick slash commands.
  struct SlashCmd {
    const char* cmd;
    const char* desc;
    const char* action_id;
  };
  static constexpr std::array<SlashCmd, 12> kSlashCmds = {{
      {"palette", "Open Command Palette (Ctrl+Shift+P)", "open.palette"},
      {"sidepanel", "Toggle MDR Side Sheet", "open.sidepanel"},
      {"split", "Toggle Native Split View", "toggle.splitView"},
      {"mobile", "Toggle Desktop + Mobile Multi-Viewport Sync",
       "toggle.multiViewport"},
      {"shot", "Capture Full-Page Screenshot (Alt+Shift+1)", "capture.full"},
      {"hud", "Toggle Gaming Performance HUD", "toggle.hud"},
      {"eink", "Shader: E-Ink Paper Dither", "shader.eink"},
      {"glass", "Shader: Frosted Glass (Windows 11 Acrylic)", "shader.frosted"},
      {"shader off", "Disable Global Visual Shader", "shader.none"},
      {"god", "Toggle Web God Mode", "toggle.godMode"},
      {"done", "Archive & Close Current Tab", "tab.done"},
      {"study", "Command Chain: Split View + Side Sheet Notes + 25m Focus",
       "chain.study"},
  }};

  for (const auto& c : kSlashCmds) {
    if (!lower_q.empty() &&
        std::string_view(c.cmd).find(lower_q) == std::string_view::npos &&
        base::ToLowerASCII(c.desc).find(lower_q) == std::string::npos) {
      continue;
    }
    const std::string aid(c.action_id);
    matches_.push_back(MakeActionMatch(
        this, relevance--, u"/" + base::UTF8ToUTF16(c.cmd),
        base::UTF8ToUTF16(c.desc),
        base::BindRepeating(
            [](Profile* p, std::string id) {
              MdrCoreService* core = MdrCoreServiceFactory::GetForProfile(p);
              if (!core || !core->shell_delegate()) {
                return;
              }
              auto* shell = core->shell_delegate();
              if (id == "open.palette") {
                shell->ShowCommandPalette(p);
              } else if (id == "open.sidepanel") {
                shell->OpenSideSheet(p, "");
              } else if (id == "toggle.splitView") {
                shell->ToggleSplitView(p);
              } else if (id == "toggle.multiViewport") {
                shell->ToggleMultiViewportSync(p, std::nullopt);
              } else if (id == "capture.full") {
                shell->CaptureScreenshot(p, nullptr, "full", "png", {},
                                         base::DoNothing());
              } else if (id == "toggle.hud") {
                shell->ApplyHud(p, true);
              } else if (id == "shader.eink") {
                shell->ApplyShader(p, 1, 1.0);
              } else if (id == "shader.frosted") {
                shell->ApplyShader(p, 3, 1.0);
              } else if (id == "shader.none") {
                shell->ApplyShader(p, 0, 1.0);
              } else if (id == "tab.done") {
                shell->ArchiveTab(p, 0);
              } else if (id == "chain.study") {
                // Multi-step Command Chain: open Split Reader + Side Sheet +
                // start a 25-minute Pomodoro timer.
                shell->OpenInSplitView(p, GURL("mdr://pad/"), false);
                shell->OpenSideSheet(p, "annotations");
                base::DictValue focus;
                focus.Set("running", true);
                focus.Set("remainingSec", 25 * 60);
                focus.Set("mode", "focus");
                core->SetFocusTimerState(std::move(focus));
              } else {
                base::DictValue evt;
                evt.Set("commandId", id);
                core->BroadcastEvent("browser:command",
                                     base::Value(std::move(evt)));
              }
            },
            prof, aid)));
  }

  // 3. Also surface matching mdr:// pages on /<host>.
  MatchBuiltinMdrPages(lower_q);
}

void MdrOmniboxProvider::MatchBuiltinMdrPages(const std::string& query) {
  int relevance = 1440;
  for (const auto& page : kBuiltinMdrPages) {
    if (page.url == std::string_view(kMdrMatrixUrl) &&
        (!profile_->IsRegularProfile() || profile_->IsOffTheRecord())) {
      continue;
    }
    if (matches_.size() >= 10) {
      break;
    }
    const std::string lower_url = base::ToLowerASCII(page.url);
    const std::string lower_title = base::ToLowerASCII(page.title);
    if (!query.empty() && lower_url.find(query) == std::string::npos &&
        lower_title.find(query) == std::string::npos) {
      continue;
    }
    matches_.push_back(MakeNavMatch(this, relevance--, GURL(page.url),
                                    base::UTF8ToUTF16(page.title), u"MDR"));
  }
}

}  // namespace mdr
