// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_MDR_MATRIX_SESSION_H_
#define CHROME_BROWSER_MDR_MDR_MATRIX_SESSION_H_

#include <string>

#include "base/callback_list.h"
#include "base/functional/callback.h"

class Profile;

namespace content {
class WebContents;
}

namespace url {
class Origin;
}

namespace mdr {

// A URL alone does not grant access to Matrix credentials. Only the
// profile's native Matrix window owns this browser-side capability.
bool IsMatrixWindow(content::WebContents* contents);
bool IsMatrixOrigin(const url::Origin& origin);
std::string TakeMatrixDraft(content::WebContents* contents);

// Called by the native window only. The draft never appears in a URL,
// browser history, title or script source.
void MarkMatrixWindow(content::WebContents* contents,
                      base::RepeatingCallback<void(int, bool)> on_unread);
void SetMatrixDraft(content::WebContents* contents, std::string draft);

// Only native toolbar observers in this profile receive the unread count.
// Never broadcast conversation state to general WebUI event subscribers.
void UpdateMatrixUnread(content::WebContents* contents, int count, bool notify);
base::CallbackListSubscription ObserveMatrixUnread(
    Profile* profile,
    base::RepeatingCallback<void(int)> callback);

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_MDR_MATRIX_SESSION_H_
