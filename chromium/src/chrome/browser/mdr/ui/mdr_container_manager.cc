// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/ui/mdr_container_manager.h"

#include <cstdint>
#include <memory>
#include <utility>

#include "base/functional/bind.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_core_service_factory.h"
#include "chrome/browser/mdr/storage/mdr_database.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/ui/browser_window/public/browser_window_interface.h"
#include "chrome/browser/ui/browser_window/public/profile_browser_collection.h"
#include "chrome/browser/ui/tabs/tab_enums.h"
#include "chrome/browser/ui/tabs/tab_strip_model.h"
#include "components/tabs/public/tab_interface.h"
#include "content/public/browser/browser_context.h"
#include "content/public/browser/navigation_controller.h"
#include "content/public/browser/site_instance.h"
#include "content/public/browser/storage_partition.h"
#include "content/public/browser/storage_partition_config.h"
#include "content/public/browser/web_contents.h"
#include "ui/base/page_transition_types.h"

namespace mdr {

// static
MdrContainerManager* MdrContainerManager::GetInstance() {
  static base::NoDestructor<MdrContainerManager> instance;
  return instance.get();
}

MdrContainerManager::MdrContainerManager() {
  default_containers_ = {
      {"personal", "Personal", SkColorSetRGB(0x1A, 0x73, 0xE8), {}},
      {"study", "Study", SkColorSetRGB(0x18, 0x80, 0x38), {}},
      {"work", "Work", SkColorSetRGB(0xE3, 0x74, 0x00), {}},
  };
}

MdrContainerManager::~MdrContainerManager() = default;

// static
std::optional<SkColor> MdrContainerManager::ParseHexColor(
    std::string_view hex) {
  std::string clean(hex);
  if (!clean.empty() && clean.front() == '#') {
    clean.erase(clean.begin());
  }
  if (clean.size() != 6) {
    return std::nullopt;
  }
  uint32_t rgb = 0;
  if (!base::HexStringToUInt(clean, &rgb)) {
    return std::nullopt;
  }
  return SkColorSetRGB((rgb >> 16) & 0xFF, (rgb >> 8) & 0xFF, rgb & 0xFF);
}

void MdrContainerManager::RefreshFromDatabase(Profile* profile) {
  if (!profile) {
    return;
  }
  MdrCoreService* core = MdrCoreServiceFactory::GetForProfile(profile);
  if (!core) {
    return;
  }
  core->db()
      .AsyncCall(&MdrDatabase::ListContainers)
      .Then(base::BindOnce(
          [](MdrContainerManager* mgr, Profile* prof, base::ListValue list) {
            mgr->SetContainersForProfile(prof, list);
          },
          base::Unretained(this), base::Unretained(profile)));
}

void MdrContainerManager::SetContainersForProfile(Profile* profile,
                                                  const base::ListValue& list) {
  if (!profile) {
    return;
  }
  std::vector<MdrContainerProfile> parsed;
  for (const auto& item : list) {
    const base::DictValue* d = item.GetIfDict();
    if (!d) {
      continue;
    }
    const std::string* id = d->FindString("id");
    if (!id || id->empty()) {
      continue;
    }
    MdrContainerProfile cp;
    cp.id = *id;
    if (const std::string* name = d->FindString("name")) {
      cp.name = *name;
    }
    if (const std::string* color = d->FindString("color")) {
      if (auto c = ParseHexColor(*color)) {
        cp.color = *c;
      }
    }
    if (const base::ListValue* doms = d->FindList("domains")) {
      for (const auto& dv : *doms) {
        if (dv.is_string() && !dv.GetString().empty()) {
          cp.domains.push_back(base::ToLowerASCII(dv.GetString()));
        }
      }
    }
    parsed.push_back(std::move(cp));
  }
  if (!parsed.empty()) {
    containers_by_profile_[profile] = std::move(parsed);
  }
}

const std::vector<MdrContainerProfile>&
MdrContainerManager::GetContainersForProfile(Profile* profile) const {
  auto it = containers_by_profile_.find(profile);
  if (it != containers_by_profile_.end()) {
    return it->second;
  }
  return default_containers_;
}

// static
std::string MdrContainerManager::GetContainerIdForWebContents(
    content::WebContents* web_contents) {
  if (!web_contents || !web_contents->GetBrowserContext()) {
    return {};
  }
  content::SiteInstance* si = web_contents->GetSiteInstance();
  if (!si) {
    return {};
  }
  content::StoragePartition* partition =
      web_contents->GetBrowserContext()->GetStoragePartition(
          si, /*can_create=*/false);
  if (!partition) {
    return {};
  }
  const content::StoragePartitionConfig& cfg = partition->GetConfig();
  if (cfg.partition_domain() != kContainerPartitionDomain) {
    return {};
  }
  return cfg.partition_name();
}

std::optional<SkColor> MdrContainerManager::GetColorForContainerId(
    Profile* profile,
    std::string_view container_id) const {
  if (container_id.empty()) {
    return std::nullopt;
  }
  for (const auto& c : GetContainersForProfile(profile)) {
    if (c.id == container_id) {
      return c.color;
    }
  }
  return SkColorSetRGB(0x1A, 0x73, 0xE8);
}

std::optional<SkColor> MdrContainerManager::GetTabAccentColor(
    const tabs::TabInterface* tab) const {
  if (!tab || !tab->GetContents()) {
    return std::nullopt;
  }
  const std::string cid = GetContainerIdForWebContents(tab->GetContents());
  if (cid.empty()) {
    return std::nullopt;
  }
  Profile* profile =
      Profile::FromBrowserContext(tab->GetContents()->GetBrowserContext());
  return GetColorForContainerId(profile, cid);
}

std::optional<std::string> MdrContainerManager::MatchContainerForHost(
    Profile* profile,
    std::string_view host) const {
  if (!profile || host.empty()) {
    return std::nullopt;
  }
  for (const auto& c : GetContainersForProfile(profile)) {
    for (const auto& pat : c.domains) {
      if (MdrCoreService::MatchesHostPattern(pat, host)) {
        return c.id;
      }
    }
  }
  return std::nullopt;
}

bool MdrContainerManager::OpenUrlInContainer(
    Profile* profile,
    BrowserWindowInterface* browser,
    const GURL& url,
    const std::string& container_id,
    content::WebContents* replace_contents) {
  if (!profile || !url.is_valid() || container_id.empty()) {
    return false;
  }

  BrowserWindowInterface* target_browser = browser;
  if (!target_browser) {
    if (ProfileBrowserCollection* col =
            ProfileBrowserCollection::GetForProfile(profile)) {
      target_browser = col->FindTabbedBrowser(true);
    }
  }
  if (!target_browser || !target_browser->GetTabStripModel()) {
    return false;
  }

  const content::StoragePartitionConfig partition_config =
      content::StoragePartitionConfig::Create(
          profile, kContainerPartitionDomain, container_id,
          /*in_memory=*/false);
  scoped_refptr<content::SiteInstance> site_instance =
      content::SiteInstance::CreateForFixedStoragePartition(profile, url,
                                                            partition_config);
  content::WebContents::CreateParams create_params(profile,
                                                   std::move(site_instance));
  std::unique_ptr<content::WebContents> wc =
      content::WebContents::Create(create_params);

  content::NavigationController::LoadURLParams load_params(url);
  load_params.transition_type = ui::PAGE_TRANSITION_LINK;
  wc->GetController().LoadURLWithParams(load_params);

  TabStripModel* model = target_browser->GetTabStripModel();
  if (replace_contents) {
    const int idx = model->GetIndexOfWebContents(replace_contents);
    if (idx != TabStripModel::kNoTab) {
      model->AddWebContents(std::move(wc), idx + 1, ui::PAGE_TRANSITION_LINK,
                            AddTabTypes::ADD_ACTIVE);
      model->CloseWebContentsAt(idx, TabCloseTypes::CLOSE_NONE);
      return true;
    }
  }

  model->AddWebContents(std::move(wc), /*index=*/-1, ui::PAGE_TRANSITION_LINK,
                        AddTabTypes::ADD_ACTIVE);
  return true;
}

}  // namespace mdr
