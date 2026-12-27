// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_OMNIBOX_MDR_OMNIBOX_PROVIDER_H_
#define CHROME_BROWSER_MDR_OMNIBOX_MDR_OMNIBOX_PROVIDER_H_

#include <string>

#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "base/values.h"
#include "components/omnibox/browser/autocomplete_provider.h"

class AutocompleteProviderClient;
class AutocompleteProviderListener;
class Profile;

namespace mdr {

// Omnibox Command Bar provider supporting:
//   * <q>  : Bookmark-only search (BookmarkModel)
//   % <q>  : Open-tab switcher (ProfileBrowserCollection / TabStripModel)
//   ^ <q>  : Async SQLite FTS5 full-body history search (MdrDatabase)
//   /<cmd> : Browser commands, Command Chains, and /music next|pause|prev|toggle
//   mdr://* and lab://* built-in page navigation
class MdrOmniboxProvider : public AutocompleteProvider {
 public:
  MdrOmniboxProvider(Profile* profile,
                     AutocompleteProviderClient* client,
                     AutocompleteProviderListener* listener);
  MdrOmniboxProvider(const MdrOmniboxProvider&) = delete;
  MdrOmniboxProvider& operator=(const MdrOmniboxProvider&) = delete;

  // AutocompleteProvider:
  void Start(const AutocompleteInput& input, bool minimal_changes) override;
  void Stop(AutocompleteStopReason stop_reason) override;

 private:
  ~MdrOmniboxProvider() override;

  void MatchBookmarks(const std::u16string& query);
  void MatchOpenTabs(const std::u16string& query);
  void StartFtsHistorySearch(const std::string& query);
  void OnFtsHistoryResults(uint64_t request_id, base::ListValue hits);
  void MatchCommands(const std::string& query);
  void MatchBuiltinMdrPages(const std::string& query);

  raw_ptr<Profile> profile_;
  uint64_t fts_request_seq_ = 0;

  base::WeakPtrFactory<MdrOmniboxProvider> weak_factory_{this};
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_OMNIBOX_MDR_OMNIBOX_PROVIDER_H_
