// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_NET_MDR_DOCUMENT_NAVIGATION_THROTTLE_H_
#define CHROME_BROWSER_MDR_NET_MDR_DOCUMENT_NAVIGATION_THROTTLE_H_

#include "content/public/browser/navigation_throttle.h"

namespace content {
class NavigationThrottleRegistry;
}

namespace mdr {

// Intercepts primary main-frame navigations to supported local files (50+
// extensions) and online previewable document/data responses, redirecting them
// seamlessly into mdr://reader without polluting Downloads.
class MdrDocumentNavigationThrottle : public content::NavigationThrottle {
 public:
  static void MaybeCreateAndAdd(content::NavigationThrottleRegistry& registry);

  explicit MdrDocumentNavigationThrottle(
      content::NavigationThrottleRegistry& registry);
  MdrDocumentNavigationThrottle(const MdrDocumentNavigationThrottle&) = delete;
  MdrDocumentNavigationThrottle& operator=(
      const MdrDocumentNavigationThrottle&) = delete;
  ~MdrDocumentNavigationThrottle() override;

  // content::NavigationThrottle:
  ThrottleCheckResult WillStartRequest() override;
  ThrottleCheckResult WillRedirectRequest() override;
  ThrottleCheckResult WillProcessResponse() override;
  const char* GetNameForLogging() override;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_NET_MDR_DOCUMENT_NAVIGATION_THROTTLE_H_
