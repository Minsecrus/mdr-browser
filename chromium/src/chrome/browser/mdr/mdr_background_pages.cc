// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/mdr_background_pages.h"

#include <algorithm>
#include <utility>

#include "base/functional/bind.h"
#include "base/task/sequenced_task_runner.h"
#include "base/time/time.h"
#include "chrome/browser/lifetime/browser_shutdown.h"
#include "chrome/browser/lifetime/termination_notification.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/mdr_matrix_session.h"
#include "chrome/browser/mdr/mdr_prefs.h"
#include "chrome/browser/mdr/mdr_shell_delegate.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "components/prefs/pref_service.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/page.h"
#include "content/public/browser/reload_type.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_contents_observer.h"
#include "ui/base/page_transition_types.h"
#include "url/gurl.h"

namespace mdr {

class MdrBackgroundPages::Page final : public content::WebContentsObserver {
 public:
  Page(MdrBackgroundPages* owner, content::WebContents* contents, GURL url)
      : content::WebContentsObserver(contents),
        owner_(owner),
        url_(std::move(url)) {}

  ~Page() override {
    Observe(nullptr);
    if (owned_) {
      owned_->SetDelegate(nullptr);
    }
  }

  const GURL& url() const { return url_; }
  bool detached() const { return owned_ != nullptr; }

  void Attach(std::unique_ptr<content::WebContents> contents) {
    owned_ = std::move(contents);
    owned_->SetDelegate(owner_);
    owned_->SetClosedByUserGesture(false);
    owned_->WasHidden();
  }

  std::unique_ptr<content::WebContents> Release() {
    owned_->SetDelegate(nullptr);
    return std::move(owned_);
  }

 private:
  // content::WebContentsObserver:
  void PrimaryPageChanged(content::Page& page) override {
    // The new document reports again. A detached page only ever reloads.
    if (detached()) {
      return;
    }
    // Matrix restores its session from disk, so it can move on by itself when
    // the user opens something else in its tab.
    const bool restart = IsMatrixURL(url_) && !IsMatrixPage(web_contents()) &&
                         owner_->IsEnabled();
    auto* owner = owner_.get();
    const GURL url = url_;
    owner->Remove(web_contents());  // Deletes |this|.
    if (restart) {
      owner->Start(url);
    }
  }

  void PrimaryMainFrameRenderProcessGone(
      base::TerminationStatus status) override {
    // A crashed tab shows its own recovery page. Without a tab, reload once,
    // and give up if that does not help.
    const auto now = base::TimeTicks::Now();
    if (detached() &&
        (last_crash_.is_null() || now - last_crash_ > base::Minutes(1))) {
      last_crash_ = now;
      base::SequencedTaskRunner::GetCurrentDefault()->PostDelayedTask(
          FROM_HERE,
          base::BindOnce(
              [](base::WeakPtr<content::WebContents> contents) {
                if (contents) {
                  contents->GetController().Reload(content::ReloadType::NORMAL,
                                                   /*check_for_repost=*/false);
                }
              },
              web_contents()->GetWeakPtr()),
          base::Seconds(2));
      return;
    }
    owner_->SetRunning(web_contents(), false);
  }

  void WebContentsDestroyed() override {
    owner_->Remove(web_contents());  // Deletes |this|.
  }

  const raw_ptr<MdrBackgroundPages> owner_;
  const GURL url_;
  std::unique_ptr<content::WebContents> owned_;
  base::TimeTicks last_crash_;
};

MdrBackgroundPages::MdrBackgroundPages(Profile* profile) : profile_(profile) {
  prefs_.Init(profile->GetPrefs());
  prefs_.Add(prefs::kMdrProxyKeepAlive,
             base::BindRepeating(&MdrBackgroundPages::OnEnabledChanged,
                                 base::Unretained(this)));
  // Pages must be gone before the browser process starts tearing down.
  app_terminating_ = browser_shutdown::AddAppTerminatingCallback(base::BindOnce(
      &MdrBackgroundPages::Shutdown, base::Unretained(this)));
}

MdrBackgroundPages::~MdrBackgroundPages() = default;

void MdrBackgroundPages::Shutdown() {
  weak_factory_.InvalidateWeakPtrs();
  prefs_.RemoveAll();
  auto pages = std::exchange(pages_, {});
}

bool MdrBackgroundPages::IsEnabled() const {
  return profile_->GetPrefs()->GetBoolean(prefs::kMdrProxyKeepAlive) &&
         !profile_->ShutdownStarted() && !browser_shutdown::IsTryingToQuit() &&
         !browser_shutdown::HasShutdownStarted();
}

void MdrBackgroundPages::SetRunning(content::WebContents* contents,
                                    bool running) {
  Page* page = FindPage(contents);
  if (running == (page != nullptr) || prefs_.IsEmpty()) {
    return;
  }
  if (running) {
    if (contents->GetBrowserContext() != profile_) {
      return;  // Private windows leave nothing behind.
    }
    pages_.push_back(std::make_unique<Page>(this, contents,
                                            contents->GetLastCommittedURL()));
    listeners_.Notify();
  } else if (page->detached()) {
    // This may run inside a message from the page itself.
    base::SequencedTaskRunner::GetCurrentDefault()->PostTask(
        FROM_HERE,
        base::BindOnce(
            [](base::WeakPtr<MdrBackgroundPages> self,
               base::WeakPtr<content::WebContents> contents) {
              // The user may have opened it in a tab meanwhile.
              if (self && contents) {
                self->Remove(contents.get());
              }
            },
            weak_factory_.GetWeakPtr(), contents->GetWeakPtr()));
  } else {
    Remove(contents);
  }
}

bool MdrBackgroundPages::ShouldKeep(content::WebContents* contents) const {
  Page* page = FindPage(contents);
  return page && !page->detached() && IsEnabled() && !contents->IsCrashed();
}

void MdrBackgroundPages::Keep(std::unique_ptr<content::WebContents> contents) {
  Page* page = FindPage(contents.get());
  CHECK(page);
  page->Attach(std::move(contents));
  listeners_.Notify();
}

content::WebContents* MdrBackgroundPages::Find(std::string_view host) const {
  for (const auto& page : pages_) {
    if (page->detached() && page->url().host() == host) {
      return page->web_contents();
    }
  }
  return nullptr;
}

std::unique_ptr<content::WebContents> MdrBackgroundPages::Take(
    std::string_view host) {
  Page* page = FindPage(Find(host));
  return page ? page->Release() : nullptr;
}

std::vector<std::string> MdrBackgroundPages::GetRunningHosts() const {
  std::vector<std::string> hosts;
  for (const auto& page : pages_) {
    hosts.emplace_back(page->url().host());
  }
  return hosts;
}

base::CallbackListSubscription MdrBackgroundPages::AddListener(
    base::RepeatingClosure callback) {
  return listeners_.Add(std::move(callback));
}

void MdrBackgroundPages::ActivateContents(content::WebContents* contents) {
  Page* page = FindPage(contents);
  auto* core = MdrCoreServiceFactory::GetForProfile(profile_);
  if (page && core && core->shell_delegate()) {
    core->shell_delegate()->OpenUrlSmart(profile_, GURL(page->url()),
                                         /*foreground=*/true);
  }
}

void MdrBackgroundPages::CloseContents(content::WebContents* source) {
  SetRunning(source, false);
}

MdrBackgroundPages::Page* MdrBackgroundPages::FindPage(
    content::WebContents* contents) const {
  for (const auto& page : pages_) {
    if (contents && page->web_contents() == contents) {
      return page.get();
    }
  }
  return nullptr;
}

void MdrBackgroundPages::Remove(content::WebContents* contents) {
  auto it = std::ranges::find(pages_, contents, &Page::web_contents);
  if (it == pages_.end()) {
    return;
  }
  auto page = std::move(*it);
  pages_.erase(it);
  page.reset();
  listeners_.Notify();
}

void MdrBackgroundPages::Start(const GURL& url) {
  content::WebContents::CreateParams params(profile_);
  params.initially_hidden = true;
  auto contents = content::WebContents::Create(params);
  auto* page = contents.get();
  pages_.push_back(std::make_unique<Page>(this, page, url));
  Keep(std::move(contents));
  content::NavigationController::LoadURLParams load(url);
  load.transition_type = ui::PAGE_TRANSITION_AUTO_TOPLEVEL;
  page->GetController().LoadURLWithParams(load);
}

void MdrBackgroundPages::OnEnabledChanged() {
  if (!IsEnabled()) {
    std::erase_if(pages_, [](const auto& page) { return page->detached(); });
  }
  listeners_.Notify();
}

namespace {

MdrBackgroundPages* GetPagesFor(content::WebContents* contents) {
  auto* core = contents ? MdrCoreServiceFactory::GetForBrowserContext(
                              contents->GetBrowserContext())
                        : nullptr;
  return core ? core->background_pages() : nullptr;
}

}  // namespace

bool ShouldKeepRunning(content::WebContents* contents) {
  auto* pages = GetPagesFor(contents);
  return pages && pages->ShouldKeep(contents);
}

void KeepRunning(std::unique_ptr<content::WebContents> contents) {
  GetPagesFor(contents.get())->Keep(std::move(contents));
}

}  // namespace mdr
