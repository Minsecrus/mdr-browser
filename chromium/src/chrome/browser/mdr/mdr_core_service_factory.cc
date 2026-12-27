// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/mdr_core_service_factory.h"

#include "chrome/browser/mdr/mdr_core_service.h"
#include "chrome/browser/mdr/mdr_prefs.h"
#include "chrome/browser/profiles/profile.h"
#include "chrome/browser/profiles/profile_selections.h"

namespace mdr {

// static
MdrCoreService* MdrCoreServiceFactory::GetForProfile(Profile* profile) {
  if (!profile) {
    return nullptr;
  }
  return static_cast<MdrCoreService*>(
      GetInstance()->GetServiceForBrowserContext(profile, /*create=*/true));
}

// static
MdrCoreService* MdrCoreServiceFactory::GetForBrowserContext(
    content::BrowserContext* context) {
  if (!context) {
    return nullptr;
  }
  return GetForProfile(Profile::FromBrowserContext(context));
}

// static
MdrCoreServiceFactory* MdrCoreServiceFactory::GetInstance() {
  static base::NoDestructor<MdrCoreServiceFactory> instance;
  return instance.get();
}

MdrCoreServiceFactory::MdrCoreServiceFactory()
    : ProfileKeyedServiceFactory(
          "MdrCoreService",
          ProfileSelections::Builder()
              .WithRegular(ProfileSelection::kRedirectedToOriginal)
              .WithGuest(ProfileSelection::kOwnInstance)
              .Build()) {}

MdrCoreServiceFactory::~MdrCoreServiceFactory() = default;

std::unique_ptr<KeyedService>
MdrCoreServiceFactory::BuildServiceInstanceForBrowserContext(
    content::BrowserContext* context) const {
  return std::make_unique<MdrCoreService>(Profile::FromBrowserContext(context));
}

void MdrCoreServiceFactory::RegisterProfilePrefs(
    user_prefs::PrefRegistrySyncable* registry) {
  prefs::RegisterProfilePrefs(registry);
}

bool MdrCoreServiceFactory::ServiceIsCreatedWithBrowserContext() const {
  return true;
}

}  // namespace mdr
