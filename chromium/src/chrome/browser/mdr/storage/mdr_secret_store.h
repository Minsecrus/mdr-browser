// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_STORAGE_MDR_SECRET_STORE_H_
#define CHROME_BROWSER_MDR_STORAGE_MDR_SECRET_STORE_H_

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "base/containers/span.h"
#include "base/functional/callback.h"
#include "base/memory/scoped_refptr.h"
#include "base/memory/weak_ptr.h"
#include "components/os_crypt/async/common/encryptor.h"

namespace os_crypt_async {
class OSCryptAsync;
}

namespace mdr {

// Encrypts and decrypts sensitive BYOK API keys and Mihomo secrets using
// Chromium's os_crypt_async (Windows DPAPI). Plaintext keys are never exposed
// back to WebUI — only MaskSecret() previews are surfaced.
class MdrSecretStore {
 public:
  explicit MdrSecretStore(os_crypt_async::OSCryptAsync* os_crypt_async);
  MdrSecretStore(const MdrSecretStore&) = delete;
  MdrSecretStore& operator=(const MdrSecretStore&) = delete;
  ~MdrSecretStore();

  // Ensures the encryptor is initialized, then invokes |cb|.
  void EnsureReady(base::OnceClosure cb);

  bool IsReady() const { return encryptor_ != nullptr; }

  std::optional<std::vector<uint8_t>> EncryptString(
      const std::string& plaintext) const;
  std::optional<std::string> DecryptData(
      base::span<const uint8_t> ciphertext) const;

  // Returns a safe masked preview like "sk-***a9f2" (never the full key).
  static std::string MaskSecret(std::string_view plaintext);

 private:
  void OnEncryptorReady(scoped_refptr<os_crypt_async::Encryptor> encryptor);

  scoped_refptr<os_crypt_async::Encryptor> encryptor_;
  std::vector<base::OnceClosure> pending_callbacks_;
  base::WeakPtrFactory<MdrSecretStore> weak_ptr_factory_{this};
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_STORAGE_MDR_SECRET_STORE_H_
