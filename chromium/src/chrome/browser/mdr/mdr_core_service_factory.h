// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_MDR_CORE_SERVICE_FACTORY_H_
#define CHROME_BROWSER_MDR_MDR_CORE_SERVICE_FACTORY_H_

#include "base/no_destructor.h"
#include "chrome/browser/profiles/profile_keyed_service_factory.h"

class Profile;

namespace mdr {

class MdrCoreService;

class MdrCoreServiceFactory : public ProfileKeyedServiceFactory {
 public:
  static MdrCoreService* GetForProfile(Profile* profile);
  static MdrCoreService* GetForBrowserContext(
      content::BrowserContext* context);
  static MdrCoreServiceFactory* GetInstance();

  MdrCoreServiceFactory(const MdrCoreServiceFactory&) = delete;
  MdrCoreServiceFactory& operator=(const MdrCoreServiceFactory&) = delete;

 private:
  friend base::NoDestructor<MdrCoreServiceFactory>;

  MdrCoreServiceFactory();
  ~MdrCoreServiceFactory() override;

  // BrowserContextKeyedServiceFactory:
  std::unique_ptr<KeyedService> BuildServiceInstanceForBrowserContext(
      content::BrowserContext* context) const override;
  void RegisterProfilePrefs(
      user_prefs::PrefRegistrySyncable* registry) override;
  bool ServiceIsCreatedWithBrowserContext() const override;
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_MDR_CORE_SERVICE_FACTORY_H_
