// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_MDR_BACKGROUND_PAGES_H_
#define CHROME_BROWSER_MDR_MDR_BACKGROUND_PAGES_H_

#include <memory>
#include <string>
#include <string_view>
#include <vector>

#include "base/callback_list.h"
#include "base/functional/callback.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/weak_ptr.h"
#include "components/prefs/pref_change_registrar.h"
#include "content/public/browser/web_contents_delegate.h"

class GURL;
class Profile;

namespace content {
class WebContents;
}

namespace mdr {

// Lets mdr:// pages finish their work after their tab or the last window was
// closed: a signed-in Matrix client, a running focus timer. The live page is
// moved out of the tab strip and back, so it never loses its state.
//
// MdrTrayController shows what is running and keeps the process open. The
// user's "keep running in tray" switch, shared with Mihomo, turns it all off.
class MdrBackgroundPages final : public content::WebContentsDelegate {
 public:
  explicit MdrBackgroundPages(Profile* profile);
  MdrBackgroundPages(const MdrBackgroundPages&) = delete;
  MdrBackgroundPages& operator=(const MdrBackgroundPages&) = delete;
  ~MdrBackgroundPages() override;

  void Shutdown();

  bool IsEnabled() const;

  // Called by the page's own handler for its current document.
  void SetRunning(content::WebContents* contents, bool running);

  // True if |contents| should outlive its tab.
  bool ShouldKeep(content::WebContents* contents) const;
  void Keep(std::unique_ptr<content::WebContents> contents);

  // A page of |host| that runs without a tab, or null.
  content::WebContents* Find(std::string_view host) const;
  std::unique_ptr<content::WebContents> Take(std::string_view host);

  // Hosts with unfinished work, in a tab or not.
  std::vector<std::string> GetRunningHosts() const;

  base::CallbackListSubscription AddListener(base::RepeatingClosure callback);

  // content::WebContentsDelegate, for pages without a tab:
  void ActivateContents(content::WebContents* contents) override;
  void CloseContents(content::WebContents* source) override;

 private:
  class Page;

  Page* FindPage(content::WebContents* contents) const;
  void Remove(content::WebContents* contents);
  // Opens |url| without a tab.
  void Start(const GURL& url);
  void OnEnabledChanged();

  raw_ptr<Profile> profile_;
  std::vector<std::unique_ptr<Page>> pages_;
  PrefChangeRegistrar prefs_;
  base::CallbackListSubscription app_terminating_;
  base::RepeatingClosureList listeners_;
  base::WeakPtrFactory<MdrBackgroundPages> weak_factory_{this};
};

// For the tab strip and window closing code, which handle any tab.
bool ShouldKeepRunning(content::WebContents* contents);
void KeepRunning(std::unique_ptr<content::WebContents> contents);

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_MDR_BACKGROUND_PAGES_H_
