// Copyright 2026 MDR Browser Authors
// Use of this source code is governed by a BSD-style license that can be
// found in the LICENSE file.

#ifndef CHROME_BROWSER_MDR_STORAGE_MDR_DATABASE_H_
#define CHROME_BROWSER_MDR_STORAGE_MDR_DATABASE_H_

#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "base/containers/flat_map.h"
#include "base/files/file_path.h"
#include "base/sequence_checker.h"
#include "base/values.h"
#include "sql/database.h"

namespace mdr {

// In-memory snapshot of domain-matched rules synced to UI thread so navigation
// commits and URLLoaderFactory proxies never block on SQLite I/O.
struct MdrCachedDomPatch {
  std::string id;
  std::string host_pattern;
  std::string kind;
  std::string selector;
  std::string payload;
  bool enabled = true;
};

struct MdrCachedUserScript {
  std::string id;
  std::string name;
  std::vector<std::string> matches;
  std::string run_at;
  std::vector<std::string> grants;
  std::string code;
  bool enabled = true;
};

struct MdrCachedMockRule {
  std::string id;
  std::string url_pattern;
  std::string method;
  std::string kind = "mock";
  int status_code = 200;
  std::string headers_json;
  std::string body;
  std::string redirect_url;
  int delay_ms = 0;
  bool enabled = true;
};

struct MdrCachedSitePref {
  std::string host;
  double zoom = 1.0;
  double video_rate = 1.0;
  std::string user_agent = "default";
  bool block_autoplay = false;
  bool auto_reader = false;
  std::string container_id;
  bool god_mode = false;
};

struct MdrAiProviderSecretRow {
  std::string id;
  std::string name;
  std::string kind;
  std::string base_url;
  std::string model;
  std::vector<uint8_t> encrypted_key;
  std::string masked_key;
  bool enabled = true;
};

struct MdrRuntimeRuleSnapshot {
  MdrRuntimeRuleSnapshot();
  MdrRuntimeRuleSnapshot(MdrRuntimeRuleSnapshot&&);
  MdrRuntimeRuleSnapshot& operator=(MdrRuntimeRuleSnapshot&&);
  ~MdrRuntimeRuleSnapshot();

  std::vector<MdrCachedDomPatch> patches;
  std::vector<MdrCachedUserScript> scripts;
  base::flat_map<std::string, base::flat_map<std::string, std::string>>
      script_values;
  std::vector<MdrCachedMockRule> mock_rules;
  std::vector<MdrCachedSitePref> site_prefs;
};

// Unified SQLite + FTS5 persistent database for MDR Browser.
// All methods MUST be invoked on the dedicated MayBlock database sequence
// (typically via base::SequenceBound<MdrDatabase>).
class MdrDatabase {
 public:
  explicit MdrDatabase(const base::FilePath& db_path);
  MdrDatabase(const MdrDatabase&) = delete;
  MdrDatabase& operator=(const MdrDatabase&) = delete;
  ~MdrDatabase();

  bool Init();
  MdrRuntimeRuleSnapshot LoadRuntimeRuleSnapshot();

  // Annotations
  base::ListValue ListAnnotations(const std::string& doc_hash);
  base::DictValue UpsertAnnotation(const base::DictValue& item);
  bool RemoveAnnotation(const std::string& id);
  std::string ExportAnnotationsMarkdown(const std::string& doc_hash);

  // Full-text History (FTS5 trigram + LIKE fallback for < 3 chars)
  base::ListValue SearchHistoryFts(const std::string& query, int limit);
  bool IndexHistoryPage(const base::DictValue& entry);

  // Writable Web DOM/CSS Patches
  base::ListValue ListPatches(const std::string& host);
  base::DictValue UpsertPatch(const base::DictValue& patch);
  bool RemovePatch(const std::string& id);

  // UserScripts & GM_* KV store
  base::ListValue ListScripts();
  base::DictValue UpsertScript(const base::DictValue& script);
  bool RemoveScript(const std::string& id);
  bool ToggleScript(const std::string& id, bool enabled);
  std::optional<std::string> GetScriptValue(const std::string& script_id,
                                            const std::string& key);
  base::DictValue ListScriptValues(const std::string& script_id);
  bool SetScriptValue(const std::string& script_id,
                      const std::string& key,
                      const std::string& value);

  // Site Preferences
  base::DictValue GetSitePref(const std::string& host);
  base::DictValue SetSitePref(const base::DictValue& pref);
  bool DeleteSitePref(const std::string& host);

  // Translation Cache & Glossary
  std::optional<std::string> GetCachedTranslation(const std::string& cache_key);
  bool PutCachedTranslation(const std::string& cache_key,
                            const std::string& target_lang,
                            const std::string& translated);
  base::ListValue ListGlossary();
  base::DictValue UpsertGlossary(const base::DictValue& entry);
  bool RemoveGlossary(const std::string& term);

  // Clippings
  base::ListValue ListClippings();
  base::DictValue AddClipping(const base::DictValue& clip);
  bool RemoveClipping(const std::string& id);

  // Anki SM-2 Flashcards
  base::ListValue ListDueAnki(int limit);
  base::ListValue ListAllAnki();
  base::DictValue UpsertAnki(const base::DictValue& card);
  std::optional<base::DictValue> ReviewAnki(const std::string& id, int grade);

  // RSS Feeds & Items
  base::ListValue ListFeeds();
  base::DictValue AddFeed(const base::DictValue& feed);
  bool RemoveFeed(const std::string& id);
  base::ListValue ListFeedItems(const std::string& feed_id);
  bool MarkFeedItemRead(const std::string& id, bool read);
  int UpsertFeedItems(const std::string& feed_id,
                      const base::ListValue& items,
                      int64_t fetched_at);

  // Benchmark Scores
  base::DictValue RecordBench(const base::DictValue& entry);
  base::ListValue ListBenchHistory(const std::string& test_name);

  // Course Workspaces
  base::ListValue ListWorkspaces();
  base::DictValue SaveWorkspace(const base::DictValue& ws);
  bool RemoveWorkspace(const std::string& id);

  // CS Roadmap DAG
  base::ListValue GetRoadmapGraph();
  base::ListValue SetRoadmapNodeStatus(const std::string& id,
                                       const std::string& status);
  base::ListValue UpsertRoadmapNode(const base::DictValue& node);

  // Reader Shelf Library
  base::ListValue ListBooks();
  base::DictValue UpsertBook(const base::DictValue& book);
  bool RemoveBook(const std::string& path);

  // Hitokoto Quotes
  base::ListValue ListQuotes();
  base::DictValue AddQuote(const base::DictValue& quote);
  base::DictValue RandomQuote(const std::string& category);

  // Scratchpad Notes
  base::ListValue ListPadNotes();
  base::DictValue UpsertPadNote(const base::DictValue& note);
  bool RemovePadNote(const std::string& id);

  // AI Providers (encrypted keys) & Usage
  base::ListValue ListAiProvidersPublic();
  std::vector<MdrAiProviderSecretRow> ListAiProvidersWithSecrets();
  std::optional<MdrAiProviderSecretRow> GetAiProviderWithSecret(
      const std::string& id);
  base::DictValue SaveAiProvider(const base::DictValue& provider,
                                 std::optional<std::vector<uint8_t>> enc_key,
                                 const std::string& masked_key);
  bool RemoveAiProvider(const std::string& id);
  bool RecordAiUsage(const std::string& provider_id,
                     int prompt_tokens,
                     int completion_tokens);
  base::DictValue GetAiUsageSummary();

  // Multi-Account Containers
  base::ListValue ListContainers();
  base::ListValue UpsertContainer(const base::DictValue& profile);
  base::ListValue DeleteContainer(const std::string& id);

  // Local Mock / Network Intercept Rules
  base::ListValue ListMockRules();
  base::DictValue UpsertMockRule(const base::DictValue& rule);
  base::ListValue ReplaceMockRules(const base::ListValue& rules);
  bool RemoveMockRule(const std::string& id);

  // Generic JSON Preferences KV
  base::Value GetPreference(const std::string& key);
  bool SetPreference(const std::string& key, const base::Value& value);

 private:
  bool CreateSchema();
  void SeedDefaultsIfEmpty();

  const base::FilePath db_path_;
  sql::Database db_;
  bool initialized_ = false;
  SEQUENCE_CHECKER(sequence_checker_);
};

}  // namespace mdr

#endif  // CHROME_BROWSER_MDR_STORAGE_MDR_DATABASE_H_
