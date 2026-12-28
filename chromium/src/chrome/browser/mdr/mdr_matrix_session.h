// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_MDR_MATRIX_SESSION_H_
#define CHROME_BROWSER_MDR_MDR_MATRIX_SESSION_H_

#include <string>

#include "base/callback_list.h"
#include "base/functional/callback.h"

class GURL;
class Profile;

namespace content {
class WebContents;
}

namespace url {
class Origin;
}

namespace mdr {

// RFC 8252 loopback redirect for OAuth sign-in. The browser cancels the
// matching navigation before a request is sent, so nothing listens here.
// Keep in sync with redirectUri in mdr-ui/src/pages/matrix/native.ts.
inline constexpr char kMatrixRedirectUrl[] =
    "http://127.0.0.1/mdr-matrix/callback";

bool IsMatrixURL(const GURL& url);
bool IsMatrixOrigin(const url::Origin& origin);

// True while mdr://matrix/ is the committed document of |contents|.
bool IsMatrixPage(content::WebContents* contents);

// A Matrix device has a single writer, so a regular profile runs one Matrix
// tab, which may go on in the background after it was closed. Null once it
// ended or shows a different page. Only this page may read the credentials.
content::WebContents* GetMatrixTab(Profile* profile);
void SetMatrixTab(content::WebContents* contents);

// The draft never appears in a URL, browser history, title or script source.
void SetMatrixDraft(Profile* profile, std::string draft);
std::string TakeMatrixDraft(Profile* profile);

// Opens the authorization page in a new tab next to |contents|. |callback|
// receives the redirect URL. A new sign-in replaces a pending one.
bool BeginMatrixSignIn(content::WebContents* contents,
                       const GURL& url,
                       base::OnceCallback<void(const std::string&)> callback);
void CancelMatrixSignIn(Profile* profile);

// Called for main-frame navigations in tabs. Returns true, and consumes the
// pending sign-in, only for the redirect carrying its unguessable state.
bool FinishMatrixSignIn(content::WebContents* tab, const GURL& url);

// Only native toolbar observers in this profile receive the unread count.
// Never broadcast conversation state to general WebUI event subscribers.
void UpdateMatrixUnread(Profile* profile, int count);
base::CallbackListSubscription ObserveMatrixUnread(
    Profile* profile,
    base::RepeatingCallback<void(int)> callback);

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_MDR_MATRIX_SESSION_H_
