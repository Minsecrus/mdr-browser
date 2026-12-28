// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/mdr_matrix_session.h"

#include <algorithm>
#include <memory>
#include <utility>

#include "base/functional/bind.h"
#include "base/memory/weak_ptr.h"
#include "base/supports_user_data.h"
#include "base/task/sequenced_task_runner.h"
#include "chrome/browser/mdr/mdr_background_pages.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "components/tabs/public/tab_interface.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/page_navigator.h"
#include "content/public/browser/render_frame_host.h"
#include "content/public/browser/web_contents.h"
#include "content/public/browser/web_contents_delegate.h"
#include "content/public/common/referrer.h"
#include "net/base/url_util.h"
#include "ui/base/page_transition_types.h"
#include "ui/base/window_open_disposition.h"
#include "url/gurl.h"
#include "url/origin.h"
#include "url/url_constants.h"

namespace mdr {
namespace {

const char kMatrixStateKey = 0;

struct MatrixState : base::SupportsUserData::Data {
  base::WeakPtr<content::WebContents> tab;
  std::string draft;
  std::string sign_in_state;
  base::OnceCallback<void(const std::string&)> sign_in_callback;
  int unread = 0;
  base::RepeatingCallbackList<void(int)> observers;
};

MatrixState* GetState(Profile* profile) {
  if (!profile || !profile->IsRegularProfile() || profile->IsOffTheRecord() ||
      profile->ShutdownStarted()) {
    return nullptr;
  }
  if (!profile->GetUserData(&kMatrixStateKey)) {
    profile->SetUserData(&kMatrixStateKey, std::make_unique<MatrixState>());
  }
  return static_cast<MatrixState*>(profile->GetUserData(&kMatrixStateKey));
}

MatrixState* GetState(content::WebContents* contents) {
  return contents ? GetState(Profile::FromBrowserContext(
                        contents->GetBrowserContext()))
                  : nullptr;
}

void ReturnToMatrix(base::WeakPtr<content::WebContents> sign_in_tab,
                    base::WeakPtr<content::WebContents> matrix) {
  if (sign_in_tab) {
    if (auto* tab = tabs::TabInterface::MaybeGetFromContents(sign_in_tab.get())) {
      tab->Close();
    }
  }
  if (matrix && matrix->GetDelegate()) {
    matrix->GetDelegate()->ActivateContents(matrix.get());
  }
}

}  // namespace

bool IsMatrixURL(const GURL& url) {
  return url.SchemeIs(kMdrScheme) && url.host() == kMdrMatrixHost;
}

bool IsMatrixOrigin(const url::Origin& origin) {
  return origin.scheme() == kMdrScheme && origin.host() == kMdrMatrixHost;
}

bool IsMatrixPage(content::WebContents* contents) {
  return contents && IsMatrixURL(contents->GetLastCommittedURL());
}

content::WebContents* GetMatrixTab(Profile* profile) {
  auto* state = GetState(profile);
  auto* contents = state ? state->tab.get() : nullptr;
  if (!contents || contents->IsBeingDestroyed() ||
      !(IsMatrixPage(contents) || IsMatrixURL(contents->GetVisibleURL()))) {
    return nullptr;
  }
  // A new tab starts loading before it joins the tab strip. After its tab was
  // closed, a signed-in client goes on without one.
  auto* core = MdrCoreServiceFactory::GetForProfile(profile);
  const bool allowed =
      tabs::TabInterface::MaybeGetFromContents(contents) ||
      contents->GetController().IsInitialNavigation() ||
      (core && core->background_pages()->Find(kMdrMatrixHost) == contents);
  return allowed ? contents : nullptr;
}

void SetMatrixTab(content::WebContents* contents) {
  if (auto* state = GetState(contents)) {
    state->tab = contents->GetWeakPtr();
  }
}

void SetMatrixDraft(Profile* profile, std::string draft) {
  auto* state = GetState(profile);
  if (!state) {
    return;
  }
  state->draft = std::move(draft);
  auto* contents = GetMatrixTab(profile);
  if (contents && IsMatrixPage(contents) &&
      contents->GetPrimaryMainFrame()->IsRenderFrameLive()) {
    // Notify a ready client. A loading one reads the draft when it starts.
    contents->GetPrimaryMainFrame()->ExecuteJavaScript(
        u"window.dispatchEvent(new Event('mdr-matrix-draft'))", {});
  }
}

std::string TakeMatrixDraft(Profile* profile) {
  auto* state = GetState(profile);
  return state ? std::exchange(state->draft, std::string()) : std::string();
}

bool BeginMatrixSignIn(content::WebContents* contents,
                       const GURL& url,
                       base::OnceCallback<void(const std::string&)> callback) {
  auto* session = GetState(contents);
  std::string state;
  // Plain HTTP is only for a homeserver running on this machine.
  if (!session || !url.is_valid() || url.has_username() || url.has_password() ||
      !(url.SchemeIs(url::kHttpsScheme) ||
        (url.SchemeIs(url::kHttpScheme) && net::IsLocalhost(url))) ||
      !net::GetValueForKeyInQuery(url, "state", &state) || state.empty()) {
    return false;
  }
  session->sign_in_state = std::move(state);
  session->sign_in_callback = std::move(callback);
  if (!contents->OpenURL(
          content::OpenURLParams(url, content::Referrer(),
                                 WindowOpenDisposition::kNewForegroundTab,
                                 ui::PAGE_TRANSITION_LINK,
                                 /*is_renderer_initiated=*/false),
          /*navigation_handle_callback=*/{})) {
    session->sign_in_state.clear();
    session->sign_in_callback.Reset();
    return false;
  }
  return true;
}

void CancelMatrixSignIn(Profile* profile) {
  if (auto* session = GetState(profile)) {
    session->sign_in_state.clear();
    session->sign_in_callback.Reset();
  }
}

bool FinishMatrixSignIn(content::WebContents* tab, const GURL& url) {
  if (!tab || !url.has_query()) {
    return false;
  }
  GURL::Replacements bare;
  bare.ClearQuery();
  bare.ClearRef();
  if (url.ReplaceComponents(bare) != GURL(kMatrixRedirectUrl)) {
    return false;
  }
  auto* session = GetState(tab);
  std::string state;
  // The callback is cancelled when the client that asked was reloaded.
  if (!session || !session->sign_in_callback ||
      session->sign_in_callback.IsCancelled() ||
      !net::GetValueForKeyInQuery(url, "state", &state) ||
      state != session->sign_in_state) {
    return false;
  }
  session->sign_in_state.clear();
  // This runs inside a navigation throttle. Closing the tab must wait.
  auto runner = base::SequencedTaskRunner::GetCurrentDefault();
  runner->PostTask(FROM_HERE, base::BindOnce(&ReturnToMatrix, tab->GetWeakPtr(),
                                             session->tab));
  runner->PostTask(FROM_HERE,
                   base::BindOnce(std::move(session->sign_in_callback),
                                  url.spec()));
  return true;
}

void UpdateMatrixUnread(Profile* profile, int count) {
  auto* state = GetState(profile);
  count = std::clamp(count, 0, 999999);
  if (!state || count == state->unread) {
    return;
  }
  state->unread = count;
  state->observers.Notify(count);
}

base::CallbackListSubscription ObserveMatrixUnread(
    Profile* profile,
    base::RepeatingCallback<void(int)> callback) {
  auto* state = GetState(profile);
  if (!state) {
    return {};
  }
  callback.Run(state->unread);
  return state->observers.Add(std::move(callback));
}

}  // namespace mdr
