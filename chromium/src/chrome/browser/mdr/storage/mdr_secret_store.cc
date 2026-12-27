// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#include "chrome/browser/mdr/storage/mdr_secret_store.h"

#include <utility>

#include "base/functional/bind.h"
#include "components/os_crypt/async/browser/os_crypt_async.h"

namespace mdr {

MdrSecretStore::MdrSecretStore(os_crypt_async::OSCryptAsync* os_crypt_async) {
  if (os_crypt_async) {
    os_crypt_async->GetInstance(base::BindOnce(
        &MdrSecretStore::OnEncryptorReady, weak_ptr_factory_.GetWeakPtr()));
  }
}

MdrSecretStore::~MdrSecretStore() = default;

void MdrSecretStore::EnsureReady(base::OnceClosure cb) {
  if (encryptor_) {
    std::move(cb).Run();
    return;
  }
  pending_callbacks_.push_back(std::move(cb));
}

std::optional<std::vector<uint8_t>> MdrSecretStore::EncryptString(
    const std::string& plaintext) const {
  if (!encryptor_ || plaintext.empty()) {
    return std::nullopt;
  }
  return encryptor_->EncryptString(plaintext);
}

std::optional<std::string> MdrSecretStore::DecryptData(
    base::span<const uint8_t> ciphertext) const {
  if (!encryptor_ || ciphertext.empty()) {
    return std::nullopt;
  }
  return encryptor_->DecryptData(ciphertext);
}

// static
std::string MdrSecretStore::MaskSecret(std::string_view plaintext) {
  if (plaintext.empty()) {
    return {};
  }
  if (plaintext.size() <= 7) {
    return "***";
  }
  std::string out;
  out.reserve(10);
  out.append(plaintext.substr(0, 3));
  out.append("***");
  out.append(plaintext.substr(plaintext.size() - 4));
  return out;
}

void MdrSecretStore::OnEncryptorReady(
    scoped_refptr<os_crypt_async::Encryptor> encryptor) {
  encryptor_ = std::move(encryptor);
  auto callbacks = std::move(pending_callbacks_);
  pending_callbacks_.clear();
  for (auto& cb : callbacks) {
    std::move(cb).Run();
  }
}

}  // namespace mdr
