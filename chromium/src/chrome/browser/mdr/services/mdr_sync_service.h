// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_SERVICES_MDR_SYNC_SERVICE_H_
#define CHROME_BROWSER_MDR_SERVICES_MDR_SYNC_SERVICE_H_

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

#include "base/containers/flat_map.h"
#include "base/containers/flat_set.h"
#include "base/files/file_path.h"
#include "base/functional/callback.h"
#include "base/memory/raw_ptr.h"
#include "base/memory/scoped_refptr.h"
#include "base/memory/weak_ptr.h"
#include "base/task/sequenced_task_runner.h"
#include "base/threading/sequence_bound.h"
#include "base/time/time.h"
#include "base/timer/timer.h"
#include "base/values.h"

class Profile;

namespace network {
class SharedURLLoaderFactory;
class SimpleURLLoader;
}  // namespace network

namespace mdr {

class MdrCoreService;

// Decentralized BYOS (Bring Your Own Sync) Multi-Device Sync, E2EE Vault,
// Bidirectional Markdown Vault Sync, and Ephemeral LAN QR Handoff service
// implementing ADR-0002 D7.
//
// Explicit Non-Goals (enforced by design):
// - No centralized sync server or cloud user account.
// - Never syncs browser passwords, credentials, AI API keys, or binary caches.
// - Provider credentials and optional remembered master passphrase are stored
//   encrypted at rest via MdrSecretStore (OSCryptAsync / Windows DPAPI) and
//   never returned in plaintext to WebUI.
class MdrSyncService {
 public:
  using DictCallback = base::OnceCallback<void(base::DictValue)>;

  static constexpr uint32_t kMinPbkdf2Iterations = 210000;
  static constexpr size_t kAes256KeyBytes = 32;
  static constexpr size_t kSaltBytes = 16;
  static constexpr size_t kNonceBytes = 12;

  struct CryptoResult {
    CryptoResult();
    CryptoResult(CryptoResult&&);
    CryptoResult& operator=(CryptoResult&&);
    ~CryptoResult();

    bool ok = false;
    std::string data;
    std::string vault_id;
    std::string salt_b64;
    uint32_t iterations = kMinPbkdf2Iterations;
    std::string error;
  };

  struct AwsSigV4SignedRequest {
    AwsSigV4SignedRequest();
    AwsSigV4SignedRequest(AwsSigV4SignedRequest&&);
    AwsSigV4SignedRequest& operator=(AwsSigV4SignedRequest&&);
    ~AwsSigV4SignedRequest();

    bool ok = false;
    std::string url;
    std::vector<std::pair<std::string, std::string>> headers;
    std::string error;
  };

  MdrSyncService(Profile* profile, MdrCoreService* core);
  MdrSyncService(const MdrSyncService&) = delete;
  MdrSyncService& operator=(const MdrSyncService&) = delete;
  ~MdrSyncService();

  // Loads persisted sync configuration, tombstones, history, and DPAPI-backed
  // secrets asynchronously, then arms the auto-sync scheduler if enabled.
  void Initialize();

  // Cleanly cancels in-flight network requests, stops timers, tears down any
  // active ephemeral LAN handoff server, and wipes in-memory secrets.
  void Shutdown();

  // ── WebUI RPC Surface (`sync.*`) ─────────────────────────────────────────

  // Returns sanitized status, config (never plaintext secrets), entity toggles,
  // sync history/conflicts, vault metadata, and active LAN handoff info.
  void GetStatus(DictCallback callback);

  // Updates provider settings, entity toggles, auto-sync interval, vault path,
  // and optionally encrypts newly supplied provider credentials via DPAPI.
  void SaveConfig(base::DictValue config_patch, DictCallback callback);

  // Unlocks E2EE with the user's master passphrase in memory; optionally
  // persists DPAPI-encrypted copy locally (`remember: true`) or clears it.
  void SetPassphrase(base::DictValue params, DictCallback callback);

  // Immediately wipes the in-memory E2EE passphrase (leaves remembered DPAPI
  // blob untouched unless cleared via SetPassphrase).
  void LockPassphrase(DictCallback callback);

  // Tests connectivity & credentials for the configured (or previewed) BYOS
  // provider: WebDAV PROPFIND, GitHub repo GET, S3/R2 SigV4 bucket probe,
  // or Local Sync Folder atomic write probe.
  void TestConnection(base::DictValue config_override, DictCallback callback);

  // Executes full E2EE Pull -> Decrypt -> Granular Per-Entity Merge ->
  // Re-encrypt -> Push cycle across enabled entities.
  void SyncNow(base::DictValue params, DictCallback callback);

  // Exports an explicit local recovery backup (either E2EE AES-256-GCM
  // encrypted envelope or explicit plaintext JSON snapshot).
  void ExportBackup(base::DictValue params, DictCallback callback);

  // Imports a local recovery backup (auto-detecting encrypted vs plaintext)
  // using granular per-entity merge (or replace when `mode: "replace"`).
  void ImportBackup(base::DictValue params, DictCallback callback);

  // Runs bidirectional (or export/import) Markdown Vault sync for annotations
  // and clippings using standard YAML frontmatter `.md` files.
  void SyncMarkdownVault(base::DictValue params, DictCallback callback);

  // Starts an on-demand ephemeral LAN HTTP handoff server bound on a random
  // port with a 128-bit random token path and auto-expiry timer (default 5m).
  void StartLanHandoff(base::DictValue params, DictCallback callback);

  // Stops the ephemeral LAN handoff server immediately.
  void StopLanHandoff(DictCallback callback);

  // Returns current LAN handoff server state and candidate LAN IPs.
  void GetLanHandoffStatus(DictCallback callback);

  // Clears recorded sync history / conflict entries.
  void ClearHistory(DictCallback callback);

  // ── Pure Cryptographic & Signing Helpers (thread-safe, static) ───────────

  // Encrypts |plaintext_json| with PBKDF2-HMAC-SHA256 (>= 210,000 iters) +
  // AES-256-GCM + fresh 96-bit random nonce + AAD into an E2EE envelope JSON.
  static CryptoResult EncryptEnvelope(std::string_view plaintext_json,
                                      std::string_view passphrase,
                                      std::string_view vault_id,
                                      std::string_view device_id,
                                      std::string_view existing_salt_b64 = {});

  // Authenticates and decrypts an `mdr-byos-e2ee` v1 envelope JSON string.
  static CryptoResult DecryptEnvelope(std::string_view envelope_json,
                                      std::string_view passphrase);

  // Builds AWS Signature Version 4 signed headers for S3 / Cloudflare R2.
  static AwsSigV4SignedRequest BuildAwsSigV4Request(
      std::string_view method,
      std::string_view endpoint,
      std::string_view bucket,
      std::string_view region,
      std::string_view object_key,
      std::string_view query_string,
      std::string_view access_key_id,
      std::string_view secret_access_key,
      std::string_view payload,
      bool path_style,
      base::Time now = base::Time::Now());

 private:
  struct SyncEntitiesConfig {
    bool bookmarks = true;
    bool settings = true;
    bool workspaces = true;
    bool userscripts = true;
    bool reading_progress = true;
    bool annotations = true;
    bool clippings = true;
  };

  struct SyncConfig {
    bool enabled = false;
    std::string provider_type = "none";  // "none"|"webdav"|"github"|"s3"|"local"
    std::string device_id;
    std::string vault_id;
    std::string vault_salt_b64;

    // WebDAV
    std::string webdav_url;
    std::string webdav_username;
    std::string webdav_remote_path = "mdr-sync-v1.enc.json";

    // GitHub Private Repo
    std::string github_api_base = "https://api.github.com";
    std::string github_owner;
    std::string github_repo;
    std::string github_branch = "main";
    std::string github_path = "mdr-sync-v1.enc.json";

    // S3 / Cloudflare R2
    std::string s3_endpoint;
    std::string s3_bucket;
    std::string s3_region = "auto";
    std::string s3_object_key = "mdr-sync-v1.enc.json";
    std::string s3_access_key_id;
    bool s3_path_style = true;

    // Local Sync Folder (OneDrive / Syncthing / iCloud)
    std::string local_folder_path;
    std::string local_file_name = "mdr-sync-v1.enc.json";

    // Scheduler & Security
    int auto_sync_interval_minutes = 0;  // 0 = manual only
    bool remember_passphrase = false;

    // Scoped Sync Entities (NO passwords, NO cache)
    SyncEntitiesConfig entities;

    // Mobile Companion Markdown Vault
    std::string markdown_vault_path;
    int64_t last_vault_sync_at = 0;

    // Telemetry
    int64_t last_sync_at = 0;
    std::string last_sync_status = "idle";  // "idle"|"syncing"|"ok"|"error"
    std::string last_sync_message;
  };

  struct EncryptedSecrets {
    std::vector<uint8_t> webdav_password_enc;
    std::string webdav_password_masked;

    std::vector<uint8_t> github_token_enc;
    std::string github_token_masked;

    std::vector<uint8_t> s3_secret_key_enc;
    std::string s3_secret_key_masked;

    std::vector<uint8_t> passphrase_enc;
  };

  struct ResolvedSecrets {
    std::string webdav_password;
    std::string github_token;
    std::string s3_secret_key;
    std::string passphrase;
  };

  struct HttpResponse {
    HttpResponse();
    HttpResponse(HttpResponse&&);
    HttpResponse& operator=(HttpResponse&&);
    ~HttpResponse();

    int status = 0;
    std::string body;
    std::string etag;
    std::string error;
  };

  struct RemoteFetchResult {
    RemoteFetchResult();
    RemoteFetchResult(RemoteFetchResult&&);
    RemoteFetchResult& operator=(RemoteFetchResult&&);
    ~RemoteFetchResult();

    bool ok = false;
    bool not_found = false;
    std::string envelope_json;
    std::string remote_sha;  // GitHub contents SHA for optimistic concurrency
    std::string error;
  };

  struct RemotePushResult {
    RemotePushResult();
    RemotePushResult(RemotePushResult&&);
    RemotePushResult& operator=(RemotePushResult&&);
    ~RemotePushResult();

    bool ok = false;
    std::string remote_sha;
    std::string error;
  };

  struct LocalSnapshot {
    LocalSnapshot();
    LocalSnapshot(LocalSnapshot&&);
    LocalSnapshot& operator=(LocalSnapshot&&);
    ~LocalSnapshot();

    base::ListValue bookmarks;
    base::DictValue settings;
    base::ListValue workspaces;
    base::ListValue userscripts;
    base::ListValue reading_progress;
    base::ListValue annotations;
    base::ListValue clippings;
  };

  struct SyncSession;
  class LanHandoffServer;

  // Initialization gate so RPCs wait until persisted state & secret store load.
  void EnsureInitialized(base::OnceClosure cb);
  void OnPersistedStateLoaded(base::Value cfg_val,
                              base::Value secrets_val,
                              base::Value state_val,
                              base::Value history_val);
  void OnSecretStoreReady();
  void FinishInitializeIfReady();

  void PersistConfig();
  void PersistSecrets();
  void PersistSyncMetadata();
  void PersistHistory();

  void UpdateAutoSyncTimer();
  void OnAutoSyncTimerFired();

  base::DictValue BuildStatusDict() const;
  base::DictValue BuildLanHandoffStatusDict() const;
  void BroadcastState();
  void BroadcastHandoffState();
  void AppendHistoryEntry(const std::string& kind,
                          bool ok,
                          const std::string& summary,
                          int conflicts,
                          base::DictValue details);

  ResolvedSecrets ResolveSecrets(const base::DictValue* override_dict) const;
  SyncConfig BuildEffectiveConfig(const base::DictValue* override_dict) const;
  std::string GetActivePassphrase(std::string_view explicit_passphrase) const;

  // Low-level SimpleURLLoader helper (supports up to 16 MiB sync vaults).
  scoped_refptr<network::SharedURLLoaderFactory> GetUrlLoaderFactory();
  void SendHttpRequest(
      std::string method,
      std::string url,
      std::vector<std::pair<std::string, std::string>> headers,
      std::string body,
      std::string content_type,
      int timeout_ms,
      base::OnceCallback<void(HttpResponse)> callback);
  void OnHttpComplete(uint64_t loader_id,
                      base::OnceCallback<void(HttpResponse)> callback,
                      std::optional<std::string> body);

  // Provider abstraction: Test / Fetch / Push.
  void FetchRemoteEnvelope(
      const SyncConfig& cfg,
      const ResolvedSecrets& secrets,
      base::OnceCallback<void(RemoteFetchResult)> callback);
  void PushRemoteEnvelope(
      const SyncConfig& cfg,
      const ResolvedSecrets& secrets,
      const std::string& envelope_json,
      const std::string& remote_sha,
      base::OnceCallback<void(RemotePushResult)> callback);

  void WebDavPutWithMkcol(const SyncConfig& cfg,
                          const std::string& auth_header,
                          const std::string& target_url,
                          const std::string& envelope_json,
                          base::OnceCallback<void(RemotePushResult)> callback);
  void WebDavCreateCollectionsThenPut(
      std::vector<std::string> dir_urls,
      size_t index,
      std::string auth_header,
      std::string target_url,
      std::string envelope_json,
      base::OnceCallback<void(RemotePushResult)> callback);

  // Local entity snapshot collection & granular merge/application.
  void CollectLocalSnapshot(
      const SyncEntitiesConfig& scope,
      base::OnceCallback<void(LocalSnapshot)> callback);
  base::ListValue ExportBookmarksSnapshot() const;
  void ApplyBookmarksDelta(const base::ListValue& merged_bookmarks,
                           const base::flat_set<std::string>& deleted_ids,
                           int* added_or_updated_out,
                           int* removed_out);

  // Sync pipeline stages.
  void RunSyncStepFetchDone(std::unique_ptr<SyncSession> session,
                            RemoteFetchResult fetch_res);
  void RunSyncStepDecryptDone(std::unique_ptr<SyncSession> session,
                              CryptoResult decrypt_res);
  void RunSyncStepLocalCollected(std::unique_ptr<SyncSession> session,
                                 LocalSnapshot local);
  void RunSyncStepMergeAndApply(std::unique_ptr<SyncSession> session,
                                LocalSnapshot local);
  void RunSyncStepLocalApplied(std::unique_ptr<SyncSession> session,
                               std::string merged_plaintext_json);
  void RunSyncStepEncryptDone(std::unique_ptr<SyncSession> session,
                              CryptoResult encrypt_res);
  void RunSyncStepPushDone(std::unique_ptr<SyncSession> session,
                           RemotePushResult push_res);
  void CompleteSyncSession(std::unique_ptr<SyncSession> session,
                           bool ok,
                           const std::string& message);

  // Recovery backup pipeline helpers.
  void OnExportBackupSnapshotCollected(bool encrypted,
                                       std::string passphrase,
                                       std::string file_path,
                                       DictCallback callback,
                                       LocalSnapshot snapshot);
  void OnImportBackupLoaded(std::string content,
                            std::string passphrase,
                            bool replace_mode,
                            DictCallback callback);
  void OnImportBackupDecrypted(bool replace_mode,
                               DictCallback callback,
                               base::DictValue remote_payload);

  // Markdown Vault pipeline helpers.
  void OnVaultDbLoaded(std::string vault_path,
                       std::string direction,
                       DictCallback callback,
                       base::ListValue annotations,
                       base::ListValue clippings);
  void OnVaultDiskMerged(std::string vault_path,
                         DictCallback callback,
                         base::DictValue result);

  // LAN QR Handoff pipeline helpers.
  void OnLanInterfacesDiscovered(std::string target_url,
                                 std::string title,
                                 std::string content,
                                 int ttl_seconds,
                                 bool loopback_only,
                                 DictCallback callback,
                                 std::vector<std::string> candidate_ips);
  void OnLanServerStarted(std::string target_url,
                          std::string title,
                          std::string token,
                          int ttl_seconds,
                          std::vector<std::string> candidate_ips,
                          DictCallback callback,
                          uint16_t bound_port,
                          std::string error);
  void OnLanHandoffExpired();
  void StopLanHandoffInternal();

  raw_ptr<Profile> profile_;
  raw_ptr<MdrCoreService> core_;
  scoped_refptr<base::SequencedTaskRunner> io_runner_;

  bool initialized_ = false;
  bool db_state_loaded_ = false;
  bool secret_store_ready_ = false;
  bool shutdown_ = false;
  std::vector<base::OnceClosure> pending_init_callbacks_;

  SyncConfig config_;
  EncryptedSecrets secrets_;
  std::string unlocked_passphrase_;  // In-memory only; wiped on Lock/Shutdown.

  // Per-entity sync metadata for tombstone & conflict detection:
  // known_ids_[entity] = set of IDs present at last sync
  // tombstones_[entity][id] = deleted_at_ms
  // setting_timestamps_[key] = updated_at_ms
  // setting_hashes_[key] = last_synced_json_value
  base::flat_map<std::string, base::flat_set<std::string>> known_ids_;
  base::flat_map<std::string, base::flat_map<std::string, int64_t>> tombstones_;
  base::flat_map<std::string, int64_t> setting_timestamps_;
  base::flat_map<std::string, std::string> setting_hashes_;

  // Bounded recent sync & conflict history (newest first, max 40).
  base::ListValue history_;

  bool sync_in_progress_ = false;
  base::RepeatingTimer auto_sync_timer_;

  // Active SimpleURLLoader instances for BYOS HTTP requests.
  uint64_t next_loader_id_ = 1;
  base::flat_map<uint64_t, std::unique_ptr<network::SimpleURLLoader>>
      active_loaders_;

  // Ephemeral LAN QR Handoff server running on BrowserThread::IO.
  base::SequenceBound<LanHandoffServer> lan_server_;
  base::OneShotTimer lan_expiry_timer_;
  bool lan_active_ = false;
  uint16_t lan_port_ = 0;
  std::string lan_token_;
  std::string lan_primary_ip_;
  std::vector<std::string> lan_candidate_ips_;
  std::string lan_title_;
  std::string lan_target_url_;
  int64_t lan_expires_at_ms_ = 0;

  base::WeakPtrFactory<MdrSyncService> weak_ptr_factory_{this};
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_SERVICES_MDR_SYNC_SERVICE_H_
