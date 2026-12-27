// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_UI_MDR_CONTAINER_MANAGER_H_
#define CHROME_BROWSER_MDR_UI_MDR_CONTAINER_MANAGER_H_

#include <map>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "base/no_destructor.h"
#include "base/values.h"
#include "third_party/skia/include/core/SkColor.h"
#include "url/gurl.h"

class BrowserWindowInterface;
class Profile;

namespace content {
class WebContents;
}

namespace tabs {
class TabInterface;
}

namespace mdr {

struct MdrContainerProfile {
  std::string id;
  std::string name;
  SkColor color = SkColorSetRGB(0x1A, 0x73, 0xE8);
  std::vector<std::string> domains;
};

// Manages Multi-Account Containers using Chromium 160's native
// StoragePartitionConfig + SiteInstance::CreateForFixedStoragePartition
// (isolating Cookies, LocalStorage, IndexedDB, Cache, and Service Workers).
class MdrContainerManager {
 public:
  static constexpr char kContainerPartitionDomain[] = "mdr_container";

  static MdrContainerManager* GetInstance();

  MdrContainerManager(const MdrContainerManager&) = delete;
  MdrContainerManager& operator=(const MdrContainerManager&) = delete;

  // Loads/refreshes the container definitions from MdrDatabase for |profile|.
  void RefreshFromDatabase(Profile* profile);

  // Updates cached containers directly from a serialized list.
  void SetContainersForProfile(Profile* profile, const base::ListValue& list);

  // Returns the container ID bound to |web_contents| via its StoragePartition,
  // or empty string if the tab uses the default partition.
  static std::string GetContainerIdForWebContents(
      content::WebContents* web_contents);

  // Returns the Material 3 accent color for |tab| if it belongs to a container.
  std::optional<SkColor> GetTabAccentColor(const tabs::TabInterface* tab) const;

  // Returns the accent color for a container ID.
  std::optional<SkColor> GetColorForContainerId(
      Profile* profile,
      std::string_view container_id) const;

  // Matches a host against configured container auto-routing domain rules.
  std::optional<std::string> MatchContainerForHost(
      Profile* profile,
      std::string_view host) const;

  // Opens |url| inside an isolated StoragePartition tab for |container_id|.
  // If |replace_contents| is provided and lives in a TabStripModel, replaces
  // that tab cleanly in-place so domain auto-routing feels seamless.
  bool OpenUrlInContainer(Profile* profile,
                          BrowserWindowInterface* browser,
                          const GURL& url,
                          const std::string& container_id,
                          content::WebContents* replace_contents = nullptr);

  static std::optional<SkColor> ParseHexColor(std::string_view hex);

 private:
  friend class base::NoDestructor<MdrContainerManager>;
  MdrContainerManager();
  ~MdrContainerManager();

  const std::vector<MdrContainerProfile>& GetContainersForProfile(
      Profile* profile) const;

  std::map<const Profile*, std::vector<MdrContainerProfile>>
      containers_by_profile_;
  std::vector<MdrContainerProfile> default_containers_;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_UI_MDR_CONTAINER_MANAGER_H_
