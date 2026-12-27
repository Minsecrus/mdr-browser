// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/mdr_matrix_session.h"

#include <algorithm>
#include <memory>
#include <utility>

#include "base/supports_user_data.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/common/mdr/mdr_url_constants.h"
#include "content/public/browser/web_contents.h"
#include "url/origin.h"

namespace mdr {
namespace {

const char kMatrixWindowKey = 0;
const char kMatrixBadgesKey = 0;

struct MatrixSession : base::SupportsUserData::Data {
  std::string pending_draft;
  base::RepeatingCallback<void(int, bool)> on_unread;
};

struct MatrixBadges : base::SupportsUserData::Data {
  int count = 0;
  base::RepeatingCallbackList<void(int)> observers;
};

MatrixBadges* GetBadges(Profile* profile) {
  if (!profile || !profile->IsRegularProfile() || profile->IsOffTheRecord() ||
      profile->ShutdownStarted()) {
    return nullptr;
  }
  if (!profile->GetUserData(&kMatrixBadgesKey)) {
    profile->SetUserData(&kMatrixBadgesKey, std::make_unique<MatrixBadges>());
  }
  return static_cast<MatrixBadges*>(profile->GetUserData(&kMatrixBadgesKey));
}

MatrixSession* GetSession(content::WebContents* contents) {
  return contents ? static_cast<MatrixSession*>(
                        contents->GetUserData(&kMatrixWindowKey))
                  : nullptr;
}

}  // namespace

bool IsMatrixWindow(content::WebContents* contents) {
  return GetSession(contents) != nullptr;
}

bool IsMatrixOrigin(const url::Origin& origin) {
  return origin.scheme() == kMdrScheme && origin.host() == kMdrMatrixHost;
}

std::string TakeMatrixDraft(content::WebContents* contents) {
  auto* session = GetSession(contents);
  return session ? std::exchange(session->pending_draft, std::string())
                 : std::string();
}

void MarkMatrixWindow(content::WebContents* contents,
                      base::RepeatingCallback<void(int, bool)> on_unread) {
  auto session = std::make_unique<MatrixSession>();
  session->on_unread = std::move(on_unread);
  contents->SetUserData(&kMatrixWindowKey, std::move(session));
}

void SetMatrixDraft(content::WebContents* contents, std::string draft) {
  if (auto* session = GetSession(contents)) {
    session->pending_draft = std::move(draft);
  }
}

void UpdateMatrixUnread(content::WebContents* contents, int count, bool notify) {
  auto* session = GetSession(contents);
  if (!session) {
    return;
  }
  auto* badges = GetBadges(
      Profile::FromBrowserContext(contents->GetBrowserContext()));
  if (!badges) {
    return;
  }
  count = std::clamp(count, 0, 999999);
  if (count == badges->count && !notify) {
    return;
  }
  badges->count = count;
  session->on_unread.Run(count, notify);
  badges->observers.Notify(count);
}

base::CallbackListSubscription ObserveMatrixUnread(
    Profile* profile,
    base::RepeatingCallback<void(int)> callback) {
  auto* badges = GetBadges(profile);
  if (!badges) {
    return {};
  }
  callback.Run(badges->count);
  return badges->observers.Add(std::move(callback));
}

}  // namespace mdr
