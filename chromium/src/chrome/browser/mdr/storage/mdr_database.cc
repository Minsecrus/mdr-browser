// Copyright 2026 MDR Browser Authors
// SPDX-License-Identifier: MIT
// See the LICENSE file at the root of the MDR Browser repository.

#include "chrome/browser/mdr/storage/mdr_database.h"

#include <algorithm>
#include <cmath>
#include <utility>

#include "base/files/file_util.h"
#include "base/json/json_reader.h"
#include "base/json/json_writer.h"
#include "base/logging.h"
#include "base/strings/cstring_view.h"
#include "base/strings/string_number_conversions.h"
#include "base/strings/string_util.h"
#include "base/time/time.h"
#include "base/uuid.h"
#include "sql/statement.h"
#include "sql/transaction.h"

namespace mdr {

namespace {

int64_t NowMs() {
  return base::Time::Now().InMillisecondsSinceUnixEpoch();
}

std::string FindStr(const base::DictValue& d,
                    std::string_view key,
                    std::string_view fallback = "") {
  if (const std::string* s = d.FindString(key)) {
    return *s;
  }
  return std::string(fallback);
}

int64_t FindInt64(const base::DictValue& d,
                  std::string_view key,
                  int64_t fallback = 0) {
  if (auto v = d.FindDouble(key)) {
    return static_cast<int64_t>(*v);
  }
  if (auto v = d.FindInt(key)) {
    return static_cast<int64_t>(*v);
  }
  return fallback;
}

double FindDouble(const base::DictValue& d,
                  std::string_view key,
                  double fallback = 0.0) {
  return d.FindDouble(key).value_or(fallback);
}

bool FindBool(const base::DictValue& d,
              std::string_view key,
              bool fallback = false) {
  return d.FindBool(key).value_or(fallback);
}

std::string EnsureId(const base::DictValue& d) {
  std::string id = FindStr(d, "id");
  if (id.empty()) {
    id = base::Uuid::GenerateRandomV4().AsLowercaseString();
  }
  return id;
}

std::string SerializeList(const base::ListValue* list) {
  if (!list) {
    return "[]";
  }
  return base::WriteJson(*list).value_or("[]");
}

base::ListValue ParseList(const std::string& json) {
  if (json.empty()) {
    return base::ListValue();
  }
  if (auto parsed =
          base::JSONReader::ReadList(json, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
    return std::move(*parsed);
  }
  return base::ListValue();
}

std::vector<std::string> ParseStringVector(const std::string& json) {
  std::vector<std::string> out;
  base::ListValue list = ParseList(json);
  out.reserve(list.size());
  for (const auto& item : list) {
    if (item.is_string()) {
      out.push_back(item.GetString());
    }
  }
  return out;
}

std::string EscapeFts5Phrase(const std::string& query) {
  std::string escaped;
  escaped.reserve(query.size() + 2);
  escaped.push_back('"');
  for (char ch : query) {
    if (ch == '"') {
      escaped.push_back('"');
    }
    escaped.push_back(ch);
  }
  escaped.push_back('"');
  return escaped;
}

}  // namespace

MdrRuntimeRuleSnapshot::MdrRuntimeRuleSnapshot() = default;
MdrRuntimeRuleSnapshot::MdrRuntimeRuleSnapshot(MdrRuntimeRuleSnapshot&&) =
    default;
MdrRuntimeRuleSnapshot& MdrRuntimeRuleSnapshot::operator=(
    MdrRuntimeRuleSnapshot&&) = default;
MdrRuntimeRuleSnapshot::~MdrRuntimeRuleSnapshot() = default;

MdrDatabase::MdrDatabase(const base::FilePath& db_path)
    : db_path_(db_path),
      db_(sql::DatabaseOptions()
              .set_exclusive_locking(true)
              .set_wal_mode(true),
          sql::Database::Tag("Mdr")) {
  DETACH_FROM_SEQUENCE(sequence_checker_);
}

MdrDatabase::~MdrDatabase() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  db_.Close();
}

bool MdrDatabase::Init() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (initialized_) {
    return true;
  }

  base::FilePath parent = db_path_.DirName();
  if (!parent.empty()) {
    base::CreateDirectory(parent);
  }

  if (!db_.Open(db_path_)) {
    LOG(ERROR) << "[MDR] Failed to open SQLite DB: " << db_path_;
    return false;
  }

  if (!CreateSchema()) {
    LOG(ERROR) << "[MDR] Failed to initialize SQLite schema";
    return false;
  }

  SeedDefaultsIfEmpty();
  initialized_ = true;
  return true;
}

bool MdrDatabase::CreateSchema() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  static constexpr base::cstring_view kStatements[] = {
      "CREATE TABLE IF NOT EXISTS annotations ("
      "id TEXT PRIMARY KEY, doc_hash TEXT NOT NULL, doc_url TEXT, "
      "doc_title TEXT, format TEXT, anchor TEXT, quote TEXT, note TEXT, "
      "color TEXT, created_at INTEGER, updated_at INTEGER)",

      "CREATE INDEX IF NOT EXISTS idx_annotations_doc ON annotations(doc_hash)",

      "CREATE TABLE IF NOT EXISTS history_meta ("
      "url TEXT PRIMARY KEY, title TEXT, snippet TEXT, parent_url TEXT, "
      "visited_at INTEGER)",

      "CREATE VIRTUAL TABLE IF NOT EXISTS page_fts USING fts5("
      "url UNINDEXED, title, content, tokenize='trigram')",

      "CREATE TABLE IF NOT EXISTS dom_patches ("
      "id TEXT PRIMARY KEY, host_pattern TEXT NOT NULL, kind TEXT NOT NULL, "
      "selector TEXT, payload TEXT, enabled INTEGER DEFAULT 1, "
      "updated_at INTEGER)",

      "CREATE TABLE IF NOT EXISTS userscripts ("
      "id TEXT PRIMARY KEY, name TEXT NOT NULL, namespace TEXT, version TEXT, "
      "matches_json TEXT, run_at TEXT, grants_json TEXT, code TEXT, "
      "enabled INTEGER DEFAULT 1, updated_at INTEGER)",

      "CREATE TABLE IF NOT EXISTS userscript_kv ("
      "script_id TEXT NOT NULL, k TEXT NOT NULL, v TEXT, "
      "PRIMARY KEY(script_id, k))",

      "CREATE TABLE IF NOT EXISTS site_prefs ("
      "host TEXT PRIMARY KEY, json_payload TEXT NOT NULL, updated_at INTEGER)",

      "CREATE TABLE IF NOT EXISTS translation_cache ("
      "cache_key TEXT PRIMARY KEY, target_lang TEXT, translated TEXT, "
      "updated_at INTEGER)",

      "CREATE TABLE IF NOT EXISTS glossary ("
      "term TEXT PRIMARY KEY, translation TEXT, domain TEXT, "
      "updated_at INTEGER)",

      "CREATE TABLE IF NOT EXISTS clippings ("
      "id TEXT PRIMARY KEY, url TEXT, text_fragment_url TEXT, title TEXT, "
      "excerpt TEXT, note TEXT, tags_json TEXT, screenshot_data_url TEXT, "
      "created_at INTEGER)",

      "CREATE TABLE IF NOT EXISTS anki_cards ("
      "id TEXT PRIMARY KEY, front TEXT NOT NULL, back TEXT NOT NULL, "
      "deck TEXT, source_url TEXT, ease REAL DEFAULT 2.5, "
      "interval_days INTEGER DEFAULT 0, reps INTEGER DEFAULT 0, "
      "due_at INTEGER DEFAULT 0)",

      "CREATE TABLE IF NOT EXISTS roadmap_nodes ("
      "id TEXT PRIMARY KEY, domain TEXT, title TEXT, status TEXT, "
      "lab_id TEXT, book_ref TEXT, note TEXT, deps_json TEXT)",

      "CREATE TABLE IF NOT EXISTS course_workspaces ("
      "id TEXT PRIMARY KEY, name TEXT, color TEXT, tabs_json TEXT, "
      "books_json TEXT, updated_at INTEGER)",

      "CREATE TABLE IF NOT EXISTS rss_feeds ("
      "id TEXT PRIMARY KEY, url TEXT UNIQUE, title TEXT, category TEXT, "
      "last_fetched_at INTEGER)",

      "CREATE TABLE IF NOT EXISTS rss_items ("
      "id TEXT PRIMARY KEY, feed_id TEXT NOT NULL, title TEXT, link TEXT, "
      "summary TEXT, published_at INTEGER, is_read INTEGER DEFAULT 0)",

      "CREATE INDEX IF NOT EXISTS idx_rss_items_feed ON rss_items(feed_id)",

      "CREATE TABLE IF NOT EXISTS bench_scores ("
      "id TEXT PRIMARY KEY, test TEXT NOT NULL, score REAL, unit TEXT, "
      "meta_json TEXT, created_at INTEGER)",

      "CREATE TABLE IF NOT EXISTS hitokoto_quotes ("
      "id TEXT PRIMARY KEY, text TEXT NOT NULL, source_from TEXT, "
      "category TEXT, source_kind TEXT)",

      "CREATE TABLE IF NOT EXISTS tab_trails ("
      "tab_id INTEGER PRIMARY KEY, parent_tab_id INTEGER, url TEXT, "
      "title TEXT, created_at INTEGER)",

      "CREATE TABLE IF NOT EXISTS archived_tabs ("
      "id TEXT PRIMARY KEY, url TEXT, title TEXT, container_id TEXT, "
      "archived_at INTEGER)",

      "CREATE TABLE IF NOT EXISTS command_chains ("
      "id TEXT PRIMARY KEY, name TEXT, steps_json TEXT, shortcut TEXT, "
      "updated_at INTEGER)",

      "CREATE TABLE IF NOT EXISTS web_panels ("
      "id TEXT PRIMARY KEY, title TEXT, url TEXT, mobile_ua INTEGER DEFAULT 1, "
      "pinned INTEGER DEFAULT 1, sort_order INTEGER DEFAULT 0)",

      "CREATE TABLE IF NOT EXISTS pad_notes ("
      "id TEXT PRIMARY KEY, title TEXT, content TEXT, language TEXT, "
      "updated_at INTEGER)",

      "CREATE TABLE IF NOT EXISTS reader_library ("
      "path TEXT PRIMARY KEY, title TEXT, author TEXT, format TEXT, "
      "cover TEXT, cfi TEXT, fraction REAL DEFAULT 0.0, last_read INTEGER)",

      "CREATE TABLE IF NOT EXISTS ai_providers ("
      "id TEXT PRIMARY KEY, name TEXT, kind TEXT, base_url TEXT, model TEXT, "
      "encrypted_key BLOB, masked_key TEXT, enabled INTEGER DEFAULT 1, "
      "updated_at INTEGER)",

      "CREATE TABLE IF NOT EXISTS ai_usage ("
      "id INTEGER PRIMARY KEY AUTOINCREMENT, provider_id TEXT, "
      "prompt_tokens INTEGER, completion_tokens INTEGER, created_at INTEGER)",

      "CREATE TABLE IF NOT EXISTS containers ("
      "id TEXT PRIMARY KEY, name TEXT, color TEXT, domains_json TEXT)",

      "CREATE TABLE IF NOT EXISTS mock_rules ("
      "id TEXT PRIMARY KEY, url_pattern TEXT, method TEXT, "
      "kind TEXT DEFAULT 'mock', status_code INTEGER, headers_json TEXT, "
      "body TEXT, redirect_url TEXT, delay_ms INTEGER DEFAULT 0, "
      "enabled INTEGER DEFAULT 1, updated_at INTEGER)",

      "CREATE TABLE IF NOT EXISTS preferences ("
      "k TEXT PRIMARY KEY, json_val TEXT, updated_at INTEGER)",
  };

  sql::Transaction tx(&db_);
  if (!tx.Begin()) {
    return false;
  }
  for (base::cstring_view stmt : kStatements) {
    if (!db_.Execute(stmt)) {
      LOG(ERROR) << "[MDR] Schema SQL failed: " << stmt;
      return false;
    }
  }
  if (!db_.DoesColumnExist("mock_rules", "kind")) {
    if (!db_.Execute(
            "ALTER TABLE mock_rules ADD COLUMN kind TEXT DEFAULT 'mock'")) {
      LOG(WARNING) << "[MDR] Failed to migrate mock_rules.kind column";
    }
  }
  return tx.Commit();
}

void MdrDatabase::SeedDefaultsIfEmpty() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);

  // Seed default CS Roadmap DAG if empty.
  {
    sql::Statement cnt(db_.GetUniqueStatement("SELECT COUNT(*) FROM roadmap_nodes"));
    if (cnt.Step() && cnt.ColumnInt(0) == 0) {
      struct SeedNode {
        const char* id;
        const char* domain;
        const char* title;
        const char* status;
        const char* lab_id;
        const char* deps;
      };
      static constexpr SeedNode kNodes[] = {
          {"cs-bits", "Data Representation", "IEEE-754 & Struct Alignment",
           "learning", "bits", "[]"},
          {"cs-dsa", "Algorithms", "Trees, Graphs & DP", "todo", "dsa",
           "[\"cs-bits\"]"},
          {"cs-arch", "Computer Architecture", "RV32I Pipeline & Cache", "todo",
           "riscv", "[\"cs-bits\"]"},
          {"cs-os", "Operating Systems", "Page Tables, TLB & Scheduling",
           "todo", "os", "[\"cs-arch\"]"},
          {"cs-net", "Networking", "TCP Congestion & CIDR", "todo", "net",
           "[\"cs-os\"]"},
          {"cs-comp", "Compilers", "Regex -> NFA -> DFA & AST", "todo",
           "compiler", "[\"cs-dsa\"]"},
          {"cs-db", "Databases", "B+ Tree & MVCC Isolation", "todo", "db",
           "[\"cs-dsa\",\"cs-os\"]"},
          {"cs-dist", "Distributed Systems", "Raft & Consistent Hashing",
           "todo", "dist", "[\"cs-net\"]"},
      };
      for (const auto& n : kNodes) {
        sql::Statement ins(db_.GetUniqueStatement(
            "INSERT OR REPLACE INTO roadmap_nodes "
            "(id, domain, title, status, lab_id, book_ref, note, deps_json) "
            "VALUES (?, ?, ?, ?, ?, '', '', ?)"));
        ins.BindString(0, n.id);
        ins.BindString(1, n.domain);
        ins.BindString(2, n.title);
        ins.BindString(3, n.status);
        ins.BindString(4, n.lab_id);
        ins.BindString(5, n.deps);
        ins.Run();
      }
    }
  }

  // Seed curated offline Hitokoto quotes if empty.
  {
    sql::Statement cnt(
        db_.GetUniqueStatement("SELECT COUNT(*) FROM hitokoto_quotes"));
    if (cnt.Step() && cnt.ColumnInt(0) == 0) {
      struct SeedQuote {
        const char* id;
        const char* text;
        const char* from;
        const char* category;
      };
      static constexpr SeedQuote kQuotes[] = {
          {"q1",
           "Programs must be written for people to read, and only incidentally "
           "for machines to execute.",
           "SICP", "cs"},
          {"q2", "Simplicity is prerequisite for reliability.",
           "Edsger W. Dijkstra", "cs"},
          {"q3", "Premature optimization is the root of all evil.",
           "Donald Knuth", "cs"},
          {"q4",
           "Talk is cheap. Show me the code.",
           "Linus Torvalds", "cs"},
          {"q5",
           "Controlling complexity is the essence of computer programming.",
           "Brian Kernighan", "cs"},
          {"q6",
           "Make it work, make it right, make it fast.",
           "Kent Beck", "cs"},
      };
      for (const auto& q : kQuotes) {
        sql::Statement ins(db_.GetUniqueStatement(
            "INSERT OR REPLACE INTO hitokoto_quotes "
            "(id, text, source_from, category, source_kind) "
            "VALUES (?, ?, ?, ?, 'builtin')"));
        ins.BindString(0, q.id);
        ins.BindString(1, q.text);
        ins.BindString(2, q.from);
        ins.BindString(3, q.category);
        ins.Run();
      }
    }
  }

  // Seed default Multi-Account Containers if empty.
  {
    sql::Statement cnt(db_.GetUniqueStatement("SELECT COUNT(*) FROM containers"));
    if (cnt.Step() && cnt.ColumnInt(0) == 0) {
      struct SeedContainer {
        const char* id;
        const char* name;
        const char* color;
      };
      static constexpr SeedContainer kContainers[] = {
          {"personal", "Personal", "#1A73E8"},
          {"study", "Study", "#188038"},
          {"work", "Work", "#E37400"},
      };
      for (const auto& c : kContainers) {
        sql::Statement ins(db_.GetUniqueStatement(
            "INSERT OR REPLACE INTO containers (id, name, color, domains_json) "
            "VALUES (?, ?, ?, '[]')"));
        ins.BindString(0, c.id);
        ins.BindString(1, c.name);
        ins.BindString(2, c.color);
        ins.Run();
      }
    }
  }

  // Seed local Ollama AI provider if no providers exist.
  {
    sql::Statement cnt(
        db_.GetUniqueStatement("SELECT COUNT(*) FROM ai_providers"));
    if (cnt.Step() && cnt.ColumnInt(0) == 0) {
      sql::Statement ins(db_.GetUniqueStatement(
          "INSERT OR REPLACE INTO ai_providers "
          "(id, name, kind, base_url, model, encrypted_key, masked_key, "
          "enabled, updated_at) "
          "VALUES ('ollama-local', 'Local Ollama', 'ollama', "
          "'http://127.0.0.1:11434/v1', 'qwen2.5:7b', X'', '', 1, ?)"));
      ins.BindInt64(0, NowMs());
      ins.Run();
    }
  }
}

MdrRuntimeRuleSnapshot MdrDatabase::LoadRuntimeRuleSnapshot() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  MdrRuntimeRuleSnapshot snap;
  if (!initialized_) {
    return snap;
  }

  {
    sql::Statement s(db_.GetUniqueStatement(
        "SELECT id, host_pattern, kind, selector, payload, enabled "
        "FROM dom_patches WHERE enabled = 1"));
    while (s.Step()) {
      MdrCachedDomPatch p;
      p.id = s.ColumnString(0);
      p.host_pattern = s.ColumnString(1);
      p.kind = s.ColumnString(2);
      p.selector = s.ColumnString(3);
      p.payload = s.ColumnString(4);
      p.enabled = s.ColumnBool(5);
      snap.patches.push_back(std::move(p));
    }
  }

  {
    sql::Statement s(db_.GetUniqueStatement(
        "SELECT id, name, matches_json, run_at, grants_json, code, enabled "
        "FROM userscripts WHERE enabled = 1"));
    while (s.Step()) {
      MdrCachedUserScript sc;
      sc.id = s.ColumnString(0);
      sc.name = s.ColumnString(1);
      sc.matches = ParseStringVector(s.ColumnString(2));
      sc.run_at = s.ColumnString(3);
      sc.grants = ParseStringVector(s.ColumnString(4));
      sc.code = s.ColumnString(5);
      sc.enabled = s.ColumnBool(6);
      snap.scripts.push_back(std::move(sc));
    }
  }

  {
    sql::Statement s(
        db_.GetUniqueStatement("SELECT script_id, k, v FROM userscript_kv"));
    while (s.Step()) {
      snap.script_values[s.ColumnString(0)][s.ColumnString(1)] =
          s.ColumnString(2);
    }
  }

  {
    sql::Statement s(db_.GetUniqueStatement(
        "SELECT id, url_pattern, method, status_code, headers_json, body, "
        "redirect_url, delay_ms, enabled, COALESCE(kind, 'mock') "
        "FROM mock_rules WHERE enabled = 1"));
    while (s.Step()) {
      MdrCachedMockRule r;
      r.id = s.ColumnString(0);
      r.url_pattern = s.ColumnString(1);
      r.method = s.ColumnString(2);
      r.status_code = s.ColumnInt(3);
      r.headers_json = s.ColumnString(4);
      r.body = s.ColumnString(5);
      r.redirect_url = s.ColumnString(6);
      r.delay_ms = s.ColumnInt(7);
      r.enabled = s.ColumnBool(8);
      r.kind = s.ColumnString(9);
      if (r.kind.empty()) {
        r.kind = !r.redirect_url.empty() ? "redirect" : "mock";
      }
      snap.mock_rules.push_back(std::move(r));
    }
  }

  {
    sql::Statement s(
        db_.GetUniqueStatement("SELECT host, json_payload FROM site_prefs"));
    while (s.Step()) {
      MdrCachedSitePref sp;
      sp.host = s.ColumnString(0);
      if (auto parsed = base::JSONReader::ReadDict(
              s.ColumnString(1), base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
        sp.zoom = FindDouble(*parsed, "zoom", 1.0);
        sp.video_rate = FindDouble(*parsed, "videoRate", 1.0);
        sp.user_agent = FindStr(*parsed, "userAgent", "default");
        sp.block_autoplay = FindBool(*parsed, "blockAutoplay", false);
        sp.auto_reader = FindBool(*parsed, "autoReader", false);
        sp.container_id = FindStr(*parsed, "containerId", "");
        sp.god_mode = FindBool(*parsed, "godMode", false);
      }
      snap.site_prefs.push_back(std::move(sp));
    }
  }

  return snap;
}

// ── Annotations ─────────────────────────────────────────────────────────────

base::ListValue MdrDatabase::ListAnnotations(const std::string& doc_hash) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }

  sql::Statement s(
      doc_hash.empty()
          ? db_.GetUniqueStatement(
                "SELECT id, doc_hash, doc_url, doc_title, format, anchor, "
                "quote, note, color, created_at, updated_at "
                "FROM annotations ORDER BY updated_at DESC")
          : db_.GetUniqueStatement(
                "SELECT id, doc_hash, doc_url, doc_title, format, anchor, "
                "quote, note, color, created_at, updated_at "
                "FROM annotations WHERE doc_hash = ? ORDER BY updated_at DESC"));
  if (!doc_hash.empty()) {
    s.BindString(0, doc_hash);
  }
  while (s.Step()) {
    base::DictValue d;
    d.Set("id", s.ColumnString(0));
    d.Set("docHash", s.ColumnString(1));
    d.Set("docUrl", s.ColumnString(2));
    d.Set("docTitle", s.ColumnString(3));
    d.Set("format", s.ColumnString(4));
    d.Set("anchor", s.ColumnString(5));
    d.Set("quote", s.ColumnString(6));
    d.Set("note", s.ColumnString(7));
    d.Set("color", s.ColumnString(8));
    d.Set("createdAt", static_cast<double>(s.ColumnInt64(9)));
    d.Set("updatedAt", static_cast<double>(s.ColumnInt64(10)));
    list.Append(std::move(d));
  }
  return list;
}

base::DictValue MdrDatabase::UpsertAnnotation(const base::DictValue& item) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  const int64_t now = NowMs();
  const std::string id = EnsureId(item);
  const int64_t created = FindInt64(item, "createdAt", now);
  const int64_t updated = FindInt64(item, "updatedAt", now);

  base::DictValue out;
  out.Set("id", id);
  out.Set("docHash", FindStr(item, "docHash"));
  out.Set("docUrl", FindStr(item, "docUrl"));
  out.Set("docTitle", FindStr(item, "docTitle"));
  out.Set("format", FindStr(item, "format", "web"));
  out.Set("anchor", FindStr(item, "anchor"));
  out.Set("quote", FindStr(item, "quote"));
  out.Set("note", FindStr(item, "note"));
  out.Set("color", FindStr(item, "color", "yellow"));
  out.Set("createdAt", static_cast<double>(created));
  out.Set("updatedAt", static_cast<double>(updated));

  if (!initialized_) {
    return out;
  }

  sql::Statement s(db_.GetUniqueStatement(
      "INSERT OR REPLACE INTO annotations "
      "(id, doc_hash, doc_url, doc_title, format, anchor, quote, note, color, "
      "created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"));
  s.BindString(0, id);
  s.BindString(1, FindStr(out, "docHash"));
  s.BindString(2, FindStr(out, "docUrl"));
  s.BindString(3, FindStr(out, "docTitle"));
  s.BindString(4, FindStr(out, "format"));
  s.BindString(5, FindStr(out, "anchor"));
  s.BindString(6, FindStr(out, "quote"));
  s.BindString(7, FindStr(out, "note"));
  s.BindString(8, FindStr(out, "color"));
  s.BindInt64(9, created);
  s.BindInt64(10, updated);
  s.Run();
  return out;
}

bool MdrDatabase::RemoveAnnotation(const std::string& id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return false;
  }
  sql::Statement s(db_.GetUniqueStatement("DELETE FROM annotations WHERE id = ?"));
  s.BindString(0, id);
  return s.Run();
}

std::string MdrDatabase::ExportAnnotationsMarkdown(const std::string& doc_hash) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue items = ListAnnotations(doc_hash);
  std::string md;
  for (size_t i = 0; i < items.size(); ++i) {
    const base::DictValue* d = items[i].GetIfDict();
    if (!d) {
      continue;
    }
    if (i > 0) {
      md.append("\n\n---\n\n");
    }
    const std::string quote = FindStr(*d, "quote");
    const std::string note = FindStr(*d, "note");
    const std::string title = FindStr(*d, "docTitle");
    if (!quote.empty()) {
      md.append("> ").append(quote).append("\n\n");
    }
    if (!note.empty()) {
      md.append(note).append("\n\n");
    }
    if (!title.empty()) {
      md.append("— ").append(title);
    }
  }
  return md;
}

// ── History FTS5 ────────────────────────────────────────────────────────────

base::ListValue MdrDatabase::SearchHistoryFts(const std::string& query,
                                              int limit) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  const int capped = std::clamp(limit <= 0 ? 30 : limit, 1, 200);
  const std::string trimmed =
      std::string(base::TrimWhitespaceASCII(query, base::TRIM_ALL));

  if (trimmed.empty()) {
    sql::Statement s(db_.GetUniqueStatement(
        "SELECT url, title, snippet, visited_at, parent_url "
        "FROM history_meta ORDER BY visited_at DESC LIMIT ?"));
    s.BindInt(0, capped);
    while (s.Step()) {
      base::DictValue d;
      d.Set("url", s.ColumnString(0));
      d.Set("title", s.ColumnString(1));
      d.Set("snippet", s.ColumnString(2));
      d.Set("visitedAt", static_cast<double>(s.ColumnInt64(3)));
      std::string parent = s.ColumnString(4);
      if (!parent.empty()) {
        d.Set("parentUrl", std::move(parent));
      }
      list.Append(std::move(d));
    }
    return list;
  }

  // FTS5 trigram tokenizer requires at least 3 characters for MATCH queries.
  if (trimmed.size() >= 3) {
    sql::Statement s(db_.GetUniqueStatement(
        "SELECT f.url, f.title, "
        "snippet(page_fts, 2, '[', ']', '...', 24), "
        "COALESCE(m.visited_at, 0), COALESCE(m.parent_url, '') "
        "FROM page_fts f LEFT JOIN history_meta m ON f.url = m.url "
        "WHERE page_fts MATCH ? ORDER BY rank LIMIT ?"));
    s.BindString(0, EscapeFts5Phrase(trimmed));
    s.BindInt(1, capped);
    while (s.Step()) {
      base::DictValue d;
      d.Set("url", s.ColumnString(0));
      d.Set("title", s.ColumnString(1));
      d.Set("snippet", s.ColumnString(2));
      d.Set("visitedAt", static_cast<double>(s.ColumnInt64(3)));
      std::string parent = s.ColumnString(4);
      if (!parent.empty()) {
        d.Set("parentUrl", std::move(parent));
      }
      list.Append(std::move(d));
    }
    if (!list.empty()) {
      return list;
    }
  }

  // Fallback substring search (also covers 1–2 char CJK/ASCII queries).
  const std::string like_pattern = "%" + trimmed + "%";
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT url, title, snippet, visited_at, parent_url FROM history_meta "
      "WHERE title LIKE ? OR snippet LIKE ? OR url LIKE ? "
      "ORDER BY visited_at DESC LIMIT ?"));
  s.BindString(0, like_pattern);
  s.BindString(1, like_pattern);
  s.BindString(2, like_pattern);
  s.BindInt(3, capped);
  while (s.Step()) {
    base::DictValue d;
    d.Set("url", s.ColumnString(0));
    d.Set("title", s.ColumnString(1));
    d.Set("snippet", s.ColumnString(2));
    d.Set("visitedAt", static_cast<double>(s.ColumnInt64(3)));
    std::string parent = s.ColumnString(4);
    if (!parent.empty()) {
      d.Set("parentUrl", std::move(parent));
    }
    list.Append(std::move(d));
  }
  return list;
}

bool MdrDatabase::IndexHistoryPage(const base::DictValue& entry) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return false;
  }
  const std::string url = FindStr(entry, "url");
  if (url.empty()) {
    return false;
  }
  const std::string title = FindStr(entry, "title");
  const std::string content = FindStr(entry, "snippet");
  const std::string parent = FindStr(entry, "parentUrl");
  const int64_t visited_at = FindInt64(entry, "visitedAt", NowMs());

  sql::Transaction tx(&db_);
  if (!tx.Begin()) {
    return false;
  }

  {
    sql::Statement meta(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO history_meta "
        "(url, title, snippet, parent_url, visited_at) "
        "VALUES (?, ?, ?, ?, ?)"));
    meta.BindString(0, url);
    meta.BindString(1, title);
    meta.BindString(2, content.substr(0, 600));
    meta.BindString(3, parent);
    meta.BindInt64(4, visited_at);
    meta.Run();
  }
  {
    sql::Statement del(
        db_.GetUniqueStatement("DELETE FROM page_fts WHERE url = ?"));
    del.BindString(0, url);
    del.Run();
  }
  {
    sql::Statement fts(db_.GetUniqueStatement(
        "INSERT INTO page_fts (url, title, content) VALUES (?, ?, ?)"));
    fts.BindString(0, url);
    fts.BindString(1, title);
    fts.BindString(2, content.substr(0, 16384));
    fts.Run();
  }
  return tx.Commit();
}

// ── DOM/CSS Patches ─────────────────────────────────────────────────────────

base::ListValue MdrDatabase::ListPatches(const std::string& host) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  sql::Statement s(
      host.empty()
          ? db_.GetUniqueStatement(
                "SELECT id, host_pattern, kind, selector, payload, enabled, "
                "updated_at FROM dom_patches ORDER BY updated_at DESC")
          : db_.GetUniqueStatement(
                "SELECT id, host_pattern, kind, selector, payload, enabled, "
                "updated_at FROM dom_patches "
                "WHERE host_pattern = ? OR host_pattern = '*' "
                "ORDER BY updated_at DESC"));
  if (!host.empty()) {
    s.BindString(0, host);
  }
  while (s.Step()) {
    base::DictValue d;
    d.Set("id", s.ColumnString(0));
    d.Set("hostPattern", s.ColumnString(1));
    d.Set("kind", s.ColumnString(2));
    std::string sel = s.ColumnString(3);
    if (!sel.empty()) {
      d.Set("selector", std::move(sel));
    }
    d.Set("payload", s.ColumnString(4));
    d.Set("enabled", s.ColumnBool(5));
    d.Set("updatedAt", static_cast<double>(s.ColumnInt64(6)));
    list.Append(std::move(d));
  }
  return list;
}

base::DictValue MdrDatabase::UpsertPatch(const base::DictValue& patch) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  const std::string id = EnsureId(patch);
  const int64_t updated = FindInt64(patch, "updatedAt", NowMs());

  base::DictValue out;
  out.Set("id", id);
  out.Set("hostPattern", FindStr(patch, "hostPattern", "*"));
  out.Set("kind", FindStr(patch, "kind", "css"));
  const std::string selector = FindStr(patch, "selector");
  if (!selector.empty()) {
    out.Set("selector", selector);
  }
  out.Set("payload", FindStr(patch, "payload"));
  out.Set("enabled", FindBool(patch, "enabled", true));
  out.Set("updatedAt", static_cast<double>(updated));

  if (initialized_) {
    sql::Statement s(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO dom_patches "
        "(id, host_pattern, kind, selector, payload, enabled, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)"));
    s.BindString(0, id);
    s.BindString(1, FindStr(out, "hostPattern"));
    s.BindString(2, FindStr(out, "kind"));
    s.BindString(3, selector);
    s.BindString(4, FindStr(out, "payload"));
    s.BindBool(5, FindBool(out, "enabled", true));
    s.BindInt64(6, updated);
    s.Run();
  }
  return out;
}

bool MdrDatabase::RemovePatch(const std::string& id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return false;
  }
  sql::Statement s(db_.GetUniqueStatement("DELETE FROM dom_patches WHERE id = ?"));
  s.BindString(0, id);
  return s.Run();
}

// ── UserScripts ─────────────────────────────────────────────────────────────

base::ListValue MdrDatabase::ListScripts() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT id, name, namespace, version, matches_json, run_at, grants_json, "
      "code, enabled, updated_at FROM userscripts ORDER BY updated_at DESC"));
  while (s.Step()) {
    base::DictValue d;
    d.Set("id", s.ColumnString(0));
    d.Set("name", s.ColumnString(1));
    d.Set("namespace", s.ColumnString(2));
    d.Set("version", s.ColumnString(3));
    d.Set("matches", ParseList(s.ColumnString(4)));
    d.Set("runAt", s.ColumnString(5));
    d.Set("grants", ParseList(s.ColumnString(6)));
    d.Set("code", s.ColumnString(7));
    d.Set("enabled", s.ColumnBool(8));
    d.Set("updatedAt", static_cast<double>(s.ColumnInt64(9)));
    list.Append(std::move(d));
  }
  return list;
}

base::DictValue MdrDatabase::UpsertScript(const base::DictValue& script) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  const std::string id = EnsureId(script);
  const int64_t updated = FindInt64(script, "updatedAt", NowMs());
  const std::string matches_json = SerializeList(script.FindList("matches"));
  const std::string grants_json = SerializeList(script.FindList("grants"));

  base::DictValue out;
  out.Set("id", id);
  out.Set("name", FindStr(script, "name", "Untitled Script"));
  out.Set("namespace", FindStr(script, "namespace", "mdr"));
  out.Set("version", FindStr(script, "version", "1.0.0"));
  out.Set("matches", ParseList(matches_json));
  out.Set("runAt", FindStr(script, "runAt", "document-end"));
  out.Set("grants", ParseList(grants_json));
  out.Set("code", FindStr(script, "code"));
  out.Set("enabled", FindBool(script, "enabled", true));
  out.Set("updatedAt", static_cast<double>(updated));

  if (initialized_) {
    sql::Statement s(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO userscripts "
        "(id, name, namespace, version, matches_json, run_at, grants_json, "
        "code, enabled, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"));
    s.BindString(0, id);
    s.BindString(1, FindStr(out, "name"));
    s.BindString(2, FindStr(out, "namespace"));
    s.BindString(3, FindStr(out, "version"));
    s.BindString(4, matches_json);
    s.BindString(5, FindStr(out, "runAt"));
    s.BindString(6, grants_json);
    s.BindString(7, FindStr(out, "code"));
    s.BindBool(8, FindBool(out, "enabled", true));
    s.BindInt64(9, updated);
    s.Run();
  }
  return out;
}

bool MdrDatabase::RemoveScript(const std::string& id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return false;
  }
  sql::Statement s1(
      db_.GetUniqueStatement("DELETE FROM userscripts WHERE id = ?"));
  s1.BindString(0, id);
  s1.Run();
  sql::Statement s2(
      db_.GetUniqueStatement("DELETE FROM userscript_kv WHERE script_id = ?"));
  s2.BindString(0, id);
  return s2.Run();
}

bool MdrDatabase::ToggleScript(const std::string& id, bool enabled) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return false;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "UPDATE userscripts SET enabled = ?, updated_at = ? WHERE id = ?"));
  s.BindBool(0, enabled);
  s.BindInt64(1, NowMs());
  s.BindString(2, id);
  return s.Run();
}

std::optional<std::string> MdrDatabase::GetScriptValue(
    const std::string& script_id,
    const std::string& key) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return std::nullopt;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT v FROM userscript_kv WHERE script_id = ? AND k = ?"));
  s.BindString(0, script_id);
  s.BindString(1, key);
  if (s.Step()) {
    return s.ColumnString(0);
  }
  return std::nullopt;
}

base::DictValue MdrDatabase::ListScriptValues(const std::string& script_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::DictValue dict;
  if (!initialized_) {
    return dict;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT k, v FROM userscript_kv WHERE script_id = ?"));
  s.BindString(0, script_id);
  while (s.Step()) {
    dict.Set(s.ColumnString(0), s.ColumnString(1));
  }
  return dict;
}

bool MdrDatabase::SetScriptValue(const std::string& script_id,
                                 const std::string& key,
                                 const std::string& value) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return false;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "INSERT OR REPLACE INTO userscript_kv (script_id, k, v) "
      "VALUES (?, ?, ?)"));
  s.BindString(0, script_id);
  s.BindString(1, key);
  s.BindString(2, value);
  return s.Run();
}

// ── Site Prefs ──────────────────────────────────────────────────────────────

base::DictValue MdrDatabase::GetSitePref(const std::string& host) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::DictValue out;
  out.Set("host", host);
  if (!initialized_ || host.empty()) {
    return out;
  }
  sql::Statement s(
      db_.GetUniqueStatement("SELECT json_payload FROM site_prefs WHERE host = ?"));
  s.BindString(0, host);
  if (s.Step()) {
    if (auto parsed = base::JSONReader::ReadDict(
            s.ColumnString(0), base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
      parsed->Set("host", host);
      return std::move(*parsed);
    }
  }
  return out;
}

base::DictValue MdrDatabase::SetSitePref(const base::DictValue& pref) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  const std::string host = FindStr(pref, "host");
  if (FindBool(pref, "delete", false)) {
    DeleteSitePref(host);
    base::DictValue deleted;
    deleted.Set("host", host);
    deleted.Set("deleted", true);
    return deleted;
  }
  base::DictValue merged = GetSitePref(host);
  for (const auto [k, v] : pref) {
    merged.Set(k, v.Clone());
  }
  merged.Set("host", host);
  if (initialized_ && !host.empty()) {
    sql::Statement s(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO site_prefs (host, json_payload, updated_at) "
        "VALUES (?, ?, ?)"));
    s.BindString(0, host);
    s.BindString(1, base::WriteJson(merged).value_or("{}"));
    s.BindInt64(2, NowMs());
    s.Run();
  }
  return merged;
}

bool MdrDatabase::DeleteSitePref(const std::string& host) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_ || host.empty()) {
    return false;
  }
  sql::Statement s(
      db_.GetUniqueStatement("DELETE FROM site_prefs WHERE host = ?"));
  s.BindString(0, host);
  return s.Run();
}

// ── Translation Cache & Glossary ────────────────────────────────────────────

std::optional<std::string> MdrDatabase::GetCachedTranslation(
    const std::string& cache_key) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return std::nullopt;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT translated FROM translation_cache WHERE cache_key = ?"));
  s.BindString(0, cache_key);
  if (s.Step()) {
    return s.ColumnString(0);
  }
  return std::nullopt;
}

bool MdrDatabase::PutCachedTranslation(const std::string& cache_key,
                                       const std::string& target_lang,
                                       const std::string& translated) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return false;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "INSERT OR REPLACE INTO translation_cache "
      "(cache_key, target_lang, translated, updated_at) VALUES (?, ?, ?, ?)"));
  s.BindString(0, cache_key);
  s.BindString(1, target_lang);
  s.BindString(2, translated);
  s.BindInt64(3, NowMs());
  return s.Run();
}

base::ListValue MdrDatabase::ListGlossary() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT term, translation, domain, updated_at FROM glossary "
      "ORDER BY term ASC"));
  while (s.Step()) {
    base::DictValue d;
    d.Set("term", s.ColumnString(0));
    d.Set("translation", s.ColumnString(1));
    d.Set("domain", s.ColumnString(2));
    d.Set("updatedAt", static_cast<double>(s.ColumnInt64(3)));
    list.Append(std::move(d));
  }
  return list;
}

base::DictValue MdrDatabase::UpsertGlossary(const base::DictValue& entry) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  const int64_t now = NowMs();
  base::DictValue out;
  out.Set("term", FindStr(entry, "term"));
  out.Set("translation", FindStr(entry, "translation"));
  out.Set("domain", FindStr(entry, "domain", "general"));
  out.Set("updatedAt", static_cast<double>(now));

  if (initialized_ && !FindStr(out, "term").empty()) {
    sql::Statement s(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO glossary (term, translation, domain, updated_at) "
        "VALUES (?, ?, ?, ?)"));
    s.BindString(0, FindStr(out, "term"));
    s.BindString(1, FindStr(out, "translation"));
    s.BindString(2, FindStr(out, "domain"));
    s.BindInt64(3, now);
    s.Run();
  }
  return out;
}

bool MdrDatabase::RemoveGlossary(const std::string& term) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return false;
  }
  sql::Statement s(db_.GetUniqueStatement("DELETE FROM glossary WHERE term = ?"));
  s.BindString(0, term);
  return s.Run();
}

// ── Clippings ───────────────────────────────────────────────────────────────

base::ListValue MdrDatabase::ListClippings() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT id, url, text_fragment_url, title, excerpt, note, tags_json, "
      "screenshot_data_url, created_at FROM clippings ORDER BY created_at DESC"));
  while (s.Step()) {
    base::DictValue d;
    d.Set("id", s.ColumnString(0));
    d.Set("url", s.ColumnString(1));
    d.Set("textFragmentUrl", s.ColumnString(2));
    d.Set("title", s.ColumnString(3));
    d.Set("excerpt", s.ColumnString(4));
    std::string note = s.ColumnString(5);
    if (!note.empty()) {
      d.Set("note", std::move(note));
    }
    d.Set("tags", ParseList(s.ColumnString(6)));
    std::string shot = s.ColumnString(7);
    if (!shot.empty()) {
      d.Set("screenshotDataUrl", std::move(shot));
    }
    d.Set("createdAt", static_cast<double>(s.ColumnInt64(8)));
    list.Append(std::move(d));
  }
  return list;
}

base::DictValue MdrDatabase::AddClipping(const base::DictValue& clip) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  const std::string id = EnsureId(clip);
  const int64_t created = FindInt64(clip, "createdAt", NowMs());
  const std::string tags_json = SerializeList(clip.FindList("tags"));

  base::DictValue out;
  out.Set("id", id);
  out.Set("url", FindStr(clip, "url"));
  out.Set("textFragmentUrl",
          FindStr(clip, "textFragmentUrl", FindStr(clip, "url")));
  out.Set("title", FindStr(clip, "title"));
  out.Set("excerpt", FindStr(clip, "excerpt"));
  const std::string note = FindStr(clip, "note");
  if (!note.empty()) {
    out.Set("note", note);
  }
  out.Set("tags", ParseList(tags_json));
  const std::string shot = FindStr(clip, "screenshotDataUrl");
  if (!shot.empty()) {
    out.Set("screenshotDataUrl", shot);
  }
  out.Set("createdAt", static_cast<double>(created));

  if (initialized_) {
    sql::Statement s(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO clippings "
        "(id, url, text_fragment_url, title, excerpt, note, tags_json, "
        "screenshot_data_url, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"));
    s.BindString(0, id);
    s.BindString(1, FindStr(out, "url"));
    s.BindString(2, FindStr(out, "textFragmentUrl"));
    s.BindString(3, FindStr(out, "title"));
    s.BindString(4, FindStr(out, "excerpt"));
    s.BindString(5, note);
    s.BindString(6, tags_json);
    s.BindString(7, shot);
    s.BindInt64(8, created);
    s.Run();
  }
  return out;
}

bool MdrDatabase::RemoveClipping(const std::string& id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return false;
  }
  sql::Statement s(db_.GetUniqueStatement("DELETE FROM clippings WHERE id = ?"));
  s.BindString(0, id);
  return s.Run();
}

// ── Anki SM-2 ───────────────────────────────────────────────────────────────

namespace {

base::DictValue ReadAnkiRow(sql::Statement& s) {
  base::DictValue d;
  d.Set("id", s.ColumnString(0));
  d.Set("front", s.ColumnString(1));
  d.Set("back", s.ColumnString(2));
  d.Set("deck", s.ColumnString(3));
  std::string src = s.ColumnString(4);
  if (!src.empty()) {
    d.Set("sourceUrl", std::move(src));
  }
  d.Set("ease", s.ColumnDouble(5));
  d.Set("intervalDays", s.ColumnInt(6));
  d.Set("reps", s.ColumnInt(7));
  d.Set("dueAt", static_cast<double>(s.ColumnInt64(8)));
  return d;
}

}  // namespace

base::ListValue MdrDatabase::ListDueAnki(int limit) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  const int capped = std::clamp(limit <= 0 ? 20 : limit, 1, 200);
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT id, front, back, deck, source_url, ease, interval_days, reps, "
      "due_at FROM anki_cards WHERE due_at <= ? ORDER BY due_at ASC LIMIT ?"));
  s.BindInt64(0, NowMs());
  s.BindInt(1, capped);
  while (s.Step()) {
    list.Append(ReadAnkiRow(s));
  }
  return list;
}

base::ListValue MdrDatabase::ListAllAnki() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT id, front, back, deck, source_url, ease, interval_days, reps, "
      "due_at FROM anki_cards ORDER BY due_at ASC"));
  while (s.Step()) {
    list.Append(ReadAnkiRow(s));
  }
  return list;
}

base::DictValue MdrDatabase::UpsertAnki(const base::DictValue& card) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  const std::string id = EnsureId(card);
  const double ease = FindDouble(card, "ease", 2.5);
  const int interval_days =
      static_cast<int>(FindInt64(card, "intervalDays", 0));
  const int reps = static_cast<int>(FindInt64(card, "reps", 0));
  const int64_t due_at = FindInt64(card, "dueAt", NowMs());

  base::DictValue out;
  out.Set("id", id);
  out.Set("front", FindStr(card, "front"));
  out.Set("back", FindStr(card, "back"));
  out.Set("deck", FindStr(card, "deck", "CS"));
  const std::string src = FindStr(card, "sourceUrl");
  if (!src.empty()) {
    out.Set("sourceUrl", src);
  }
  out.Set("ease", ease);
  out.Set("intervalDays", interval_days);
  out.Set("reps", reps);
  out.Set("dueAt", static_cast<double>(due_at));

  if (initialized_) {
    sql::Statement s(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO anki_cards "
        "(id, front, back, deck, source_url, ease, interval_days, reps, due_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"));
    s.BindString(0, id);
    s.BindString(1, FindStr(out, "front"));
    s.BindString(2, FindStr(out, "back"));
    s.BindString(3, FindStr(out, "deck"));
    s.BindString(4, src);
    s.BindDouble(5, ease);
    s.BindInt(6, interval_days);
    s.BindInt(7, reps);
    s.BindInt64(8, due_at);
    s.Run();
  }
  return out;
}

std::optional<base::DictValue> MdrDatabase::ReviewAnki(const std::string& id,
                                                       int grade) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return std::nullopt;
  }
  sql::Statement sel(db_.GetUniqueStatement(
      "SELECT id, front, back, deck, source_url, ease, interval_days, reps, "
      "due_at FROM anki_cards WHERE id = ?"));
  sel.BindString(0, id);
  if (!sel.Step()) {
    return std::nullopt;
  }
  base::DictValue card = ReadAnkiRow(sel);
  const int g = std::clamp(grade, 1, 4);
  const double cur_ease = FindDouble(card, "ease", 2.5);
  const int cur_interval = static_cast<int>(FindInt64(card, "intervalDays", 0));
  const int cur_reps = static_cast<int>(FindInt64(card, "reps", 0));

  const double next_ease =
      std::max(1.3, cur_ease + (0.1 - (4 - g) * (0.08 + (4 - g) * 0.02)));
  int next_interval = 1;
  if (g == 1) {
    next_interval = 1;
  } else if (cur_reps == 0) {
    next_interval = 1;
  } else if (cur_reps == 1) {
    next_interval = 6;
  } else {
    next_interval =
        std::max(1, static_cast<int>(std::llround(cur_interval * next_ease)));
  }
  const int next_reps = g == 1 ? 0 : cur_reps + 1;
  const int64_t next_due = NowMs() + static_cast<int64_t>(next_interval) * 86400000LL;

  card.Set("ease", next_ease);
  card.Set("intervalDays", next_interval);
  card.Set("reps", next_reps);
  card.Set("dueAt", static_cast<double>(next_due));

  sql::Statement upd(db_.GetUniqueStatement(
      "UPDATE anki_cards SET ease = ?, interval_days = ?, reps = ?, due_at = ? "
      "WHERE id = ?"));
  upd.BindDouble(0, next_ease);
  upd.BindInt(1, next_interval);
  upd.BindInt(2, next_reps);
  upd.BindInt64(3, next_due);
  upd.BindString(4, id);
  upd.Run();
  return card;
}

// ── RSS Feeds ───────────────────────────────────────────────────────────────

base::ListValue MdrDatabase::ListFeeds() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT id, url, title, category, last_fetched_at FROM rss_feeds "
      "ORDER BY category ASC, title ASC"));
  while (s.Step()) {
    base::DictValue d;
    d.Set("id", s.ColumnString(0));
    d.Set("url", s.ColumnString(1));
    d.Set("title", s.ColumnString(2));
    d.Set("category", s.ColumnString(3));
    d.Set("lastFetchedAt", static_cast<double>(s.ColumnInt64(4)));
    list.Append(std::move(d));
  }
  return list;
}

base::DictValue MdrDatabase::AddFeed(const base::DictValue& feed) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  const std::string id = EnsureId(feed);
  const int64_t last_fetched = FindInt64(feed, "lastFetchedAt", 0);

  base::DictValue out;
  out.Set("id", id);
  out.Set("url", FindStr(feed, "url"));
  out.Set("title", FindStr(feed, "title", FindStr(feed, "url")));
  out.Set("category", FindStr(feed, "category", "Tech"));
  out.Set("lastFetchedAt", static_cast<double>(last_fetched));

  if (initialized_) {
    sql::Statement s(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO rss_feeds "
        "(id, url, title, category, last_fetched_at) VALUES (?, ?, ?, ?, ?)"));
    s.BindString(0, id);
    s.BindString(1, FindStr(out, "url"));
    s.BindString(2, FindStr(out, "title"));
    s.BindString(3, FindStr(out, "category"));
    s.BindInt64(4, last_fetched);
    s.Run();
  }
  return out;
}

bool MdrDatabase::RemoveFeed(const std::string& id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return false;
  }
  sql::Statement s1(db_.GetUniqueStatement("DELETE FROM rss_feeds WHERE id = ?"));
  s1.BindString(0, id);
  s1.Run();
  sql::Statement s2(
      db_.GetUniqueStatement("DELETE FROM rss_items WHERE feed_id = ?"));
  s2.BindString(0, id);
  return s2.Run();
}

base::ListValue MdrDatabase::ListFeedItems(const std::string& feed_id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  sql::Statement s(
      feed_id.empty()
          ? db_.GetUniqueStatement(
                "SELECT id, feed_id, title, link, summary, published_at, is_read "
                "FROM rss_items ORDER BY published_at DESC LIMIT 300")
          : db_.GetUniqueStatement(
                "SELECT id, feed_id, title, link, summary, published_at, is_read "
                "FROM rss_items WHERE feed_id = ? "
                "ORDER BY published_at DESC LIMIT 200"));
  if (!feed_id.empty()) {
    s.BindString(0, feed_id);
  }
  while (s.Step()) {
    base::DictValue d;
    d.Set("id", s.ColumnString(0));
    d.Set("feedId", s.ColumnString(1));
    d.Set("title", s.ColumnString(2));
    d.Set("link", s.ColumnString(3));
    d.Set("summary", s.ColumnString(4));
    d.Set("publishedAt", static_cast<double>(s.ColumnInt64(5)));
    d.Set("read", s.ColumnBool(6));
    list.Append(std::move(d));
  }
  return list;
}

bool MdrDatabase::MarkFeedItemRead(const std::string& id, bool read) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return false;
  }
  sql::Statement s(
      db_.GetUniqueStatement("UPDATE rss_items SET is_read = ? WHERE id = ?"));
  s.BindBool(0, read);
  s.BindString(1, id);
  return s.Run();
}

int MdrDatabase::UpsertFeedItems(const std::string& feed_id,
                                 const base::ListValue& items,
                                 int64_t fetched_at) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return 0;
  }
  int added = 0;
  sql::Transaction tx(&db_);
  if (!tx.Begin()) {
    return 0;
  }
  for (const auto& val : items) {
    const base::DictValue* d = val.GetIfDict();
    if (!d) {
      continue;
    }
    const std::string id = EnsureId(*d);
    sql::Statement check(
        db_.GetUniqueStatement("SELECT is_read FROM rss_items WHERE id = ?"));
    check.BindString(0, id);
    const bool already_read = check.Step() ? check.ColumnBool(0) : false;

    sql::Statement ins(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO rss_items "
        "(id, feed_id, title, link, summary, published_at, is_read) "
        "VALUES (?, ?, ?, ?, ?, ?, ?)"));
    ins.BindString(0, id);
    ins.BindString(1, feed_id);
    ins.BindString(2, FindStr(*d, "title"));
    ins.BindString(3, FindStr(*d, "link"));
    ins.BindString(4, FindStr(*d, "summary"));
    ins.BindInt64(5, FindInt64(*d, "publishedAt", fetched_at));
    ins.BindBool(6, already_read || FindBool(*d, "read", false));
    if (ins.Run()) {
      ++added;
    }
  }
  sql::Statement upd(db_.GetUniqueStatement(
      "UPDATE rss_feeds SET last_fetched_at = ? WHERE id = ?"));
  upd.BindInt64(0, fetched_at);
  upd.BindString(1, feed_id);
  upd.Run();
  tx.Commit();
  return added;
}

// ── Bench Scores ────────────────────────────────────────────────────────────

base::DictValue MdrDatabase::RecordBench(const base::DictValue& entry) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  const std::string id = EnsureId(entry);
  const int64_t created = FindInt64(entry, "createdAt", NowMs());
  std::string meta_json = "{}";
  if (const base::DictValue* meta = entry.FindDict("meta")) {
    meta_json = base::WriteJson(*meta).value_or("{}");
  }

  base::DictValue out;
  out.Set("id", id);
  out.Set("test", FindStr(entry, "test"));
  out.Set("score", FindDouble(entry, "score"));
  out.Set("unit", FindStr(entry, "unit"));
  if (auto parsed = base::JSONReader::ReadDict(
          meta_json, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
    out.Set("meta", std::move(*parsed));
  }
  out.Set("createdAt", static_cast<double>(created));

  if (initialized_) {
    sql::Statement s(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO bench_scores "
        "(id, test, score, unit, meta_json, created_at) "
        "VALUES (?, ?, ?, ?, ?, ?)"));
    s.BindString(0, id);
    s.BindString(1, FindStr(out, "test"));
    s.BindDouble(2, FindDouble(out, "score"));
    s.BindString(3, FindStr(out, "unit"));
    s.BindString(4, meta_json);
    s.BindInt64(5, created);
    s.Run();
  }
  return out;
}

base::ListValue MdrDatabase::ListBenchHistory(const std::string& test_name) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  sql::Statement s(
      test_name.empty()
          ? db_.GetUniqueStatement(
                "SELECT id, test, score, unit, meta_json, created_at "
                "FROM bench_scores ORDER BY created_at DESC LIMIT 500")
          : db_.GetUniqueStatement(
                "SELECT id, test, score, unit, meta_json, created_at "
                "FROM bench_scores WHERE test = ? "
                "ORDER BY created_at DESC LIMIT 200"));
  if (!test_name.empty()) {
    s.BindString(0, test_name);
  }
  while (s.Step()) {
    base::DictValue d;
    d.Set("id", s.ColumnString(0));
    d.Set("test", s.ColumnString(1));
    d.Set("score", s.ColumnDouble(2));
    d.Set("unit", s.ColumnString(3));
    if (auto meta = base::JSONReader::ReadDict(
            s.ColumnString(4), base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
      d.Set("meta", std::move(*meta));
    }
    d.Set("createdAt", static_cast<double>(s.ColumnInt64(5)));
    list.Append(std::move(d));
  }
  return list;
}

// ── Course Workspaces ───────────────────────────────────────────────────────

base::ListValue MdrDatabase::ListWorkspaces() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT id, name, color, tabs_json, books_json, updated_at "
      "FROM course_workspaces ORDER BY updated_at DESC"));
  while (s.Step()) {
    base::DictValue d;
    d.Set("id", s.ColumnString(0));
    d.Set("name", s.ColumnString(1));
    d.Set("color", s.ColumnString(2));
    d.Set("tabs", ParseList(s.ColumnString(3)));
    d.Set("books", ParseList(s.ColumnString(4)));
    d.Set("updatedAt", static_cast<double>(s.ColumnInt64(5)));
    list.Append(std::move(d));
  }
  return list;
}

base::DictValue MdrDatabase::SaveWorkspace(const base::DictValue& ws) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  const std::string id = EnsureId(ws);
  const int64_t updated = FindInt64(ws, "updatedAt", NowMs());
  const std::string tabs_json = SerializeList(ws.FindList("tabs"));
  const std::string books_json = SerializeList(ws.FindList("books"));

  base::DictValue out;
  out.Set("id", id);
  out.Set("name", FindStr(ws, "name", "Course"));
  out.Set("color", FindStr(ws, "color", "#1A73E8"));
  out.Set("tabs", ParseList(tabs_json));
  out.Set("books", ParseList(books_json));
  out.Set("updatedAt", static_cast<double>(updated));

  if (initialized_) {
    sql::Statement s(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO course_workspaces "
        "(id, name, color, tabs_json, books_json, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?)"));
    s.BindString(0, id);
    s.BindString(1, FindStr(out, "name"));
    s.BindString(2, FindStr(out, "color"));
    s.BindString(3, tabs_json);
    s.BindString(4, books_json);
    s.BindInt64(5, updated);
    s.Run();
  }
  return out;
}

bool MdrDatabase::RemoveWorkspace(const std::string& id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return false;
  }
  sql::Statement s(
      db_.GetUniqueStatement("DELETE FROM course_workspaces WHERE id = ?"));
  s.BindString(0, id);
  return s.Run();
}

// ── Roadmap DAG ─────────────────────────────────────────────────────────────

base::ListValue MdrDatabase::GetRoadmapGraph() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT id, domain, title, status, lab_id, book_ref, note, deps_json "
      "FROM roadmap_nodes"));
  while (s.Step()) {
    base::DictValue d;
    d.Set("id", s.ColumnString(0));
    d.Set("domain", s.ColumnString(1));
    d.Set("title", s.ColumnString(2));
    d.Set("status", s.ColumnString(3));
    std::string lab = s.ColumnString(4);
    if (!lab.empty()) {
      d.Set("labId", std::move(lab));
    }
    std::string book = s.ColumnString(5);
    if (!book.empty()) {
      d.Set("bookRef", std::move(book));
    }
    std::string note = s.ColumnString(6);
    if (!note.empty()) {
      d.Set("note", std::move(note));
    }
    d.Set("deps", ParseList(s.ColumnString(7)));
    list.Append(std::move(d));
  }
  return list;
}

base::ListValue MdrDatabase::SetRoadmapNodeStatus(const std::string& id,
                                                  const std::string& status) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (initialized_) {
    sql::Statement s(db_.GetUniqueStatement(
        "UPDATE roadmap_nodes SET status = ? WHERE id = ?"));
    s.BindString(0, status);
    s.BindString(1, id);
    s.Run();
  }
  return GetRoadmapGraph();
}

base::ListValue MdrDatabase::UpsertRoadmapNode(const base::DictValue& node) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (initialized_) {
    const std::string id = EnsureId(node);
    sql::Statement s(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO roadmap_nodes "
        "(id, domain, title, status, lab_id, book_ref, note, deps_json) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)"));
    s.BindString(0, id);
    s.BindString(1, FindStr(node, "domain"));
    s.BindString(2, FindStr(node, "title"));
    s.BindString(3, FindStr(node, "status", "todo"));
    s.BindString(4, FindStr(node, "labId"));
    s.BindString(5, FindStr(node, "bookRef"));
    s.BindString(6, FindStr(node, "note"));
    s.BindString(7, SerializeList(node.FindList("deps")));
    s.Run();
  }
  return GetRoadmapGraph();
}

// ── Reader Library ──────────────────────────────────────────────────────────

base::ListValue MdrDatabase::ListBooks() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT path, title, author, format, cover, cfi, fraction, last_read "
      "FROM reader_library ORDER BY last_read DESC LIMIT 200"));
  while (s.Step()) {
    base::DictValue d;
    d.Set("path", s.ColumnString(0));
    d.Set("title", s.ColumnString(1));
    d.Set("author", s.ColumnString(2));
    d.Set("format", s.ColumnString(3));
    std::string cover = s.ColumnString(4);
    if (!cover.empty()) {
      d.Set("cover", std::move(cover));
    }
    std::string cfi = s.ColumnString(5);
    if (!cfi.empty()) {
      d.Set("cfi", std::move(cfi));
    }
    d.Set("fraction", s.ColumnDouble(6));
    d.Set("lastRead", static_cast<double>(s.ColumnInt64(7)));
    list.Append(std::move(d));
  }
  return list;
}

base::DictValue MdrDatabase::UpsertBook(const base::DictValue& book) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  const int64_t last_read = FindInt64(book, "lastRead", NowMs());
  base::DictValue out;
  out.Set("path", FindStr(book, "path"));
  out.Set("title", FindStr(book, "title"));
  out.Set("author", FindStr(book, "author"));
  out.Set("format", FindStr(book, "format", "epub"));
  const std::string cover = FindStr(book, "cover");
  if (!cover.empty()) {
    out.Set("cover", cover);
  }
  const std::string cfi = FindStr(book, "cfi");
  if (!cfi.empty()) {
    out.Set("cfi", cfi);
  }
  out.Set("fraction", FindDouble(book, "fraction", 0.0));
  out.Set("lastRead", static_cast<double>(last_read));

  if (initialized_ && !FindStr(out, "path").empty()) {
    sql::Statement s(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO reader_library "
        "(path, title, author, format, cover, cfi, fraction, last_read) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?)"));
    s.BindString(0, FindStr(out, "path"));
    s.BindString(1, FindStr(out, "title"));
    s.BindString(2, FindStr(out, "author"));
    s.BindString(3, FindStr(out, "format"));
    s.BindString(4, cover);
    s.BindString(5, cfi);
    s.BindDouble(6, FindDouble(out, "fraction", 0.0));
    s.BindInt64(7, last_read);
    s.Run();
  }
  return out;
}

bool MdrDatabase::RemoveBook(const std::string& path) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return false;
  }
  sql::Statement s(
      db_.GetUniqueStatement("DELETE FROM reader_library WHERE path = ?"));
  s.BindString(0, path);
  return s.Run();
}

// ── Hitokoto Quotes ─────────────────────────────────────────────────────────

base::ListValue MdrDatabase::ListQuotes() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT id, text, source_from, category, source_kind "
      "FROM hitokoto_quotes"));
  while (s.Step()) {
    base::DictValue d;
    d.Set("id", s.ColumnString(0));
    d.Set("text", s.ColumnString(1));
    d.Set("from", s.ColumnString(2));
    d.Set("category", s.ColumnString(3));
    d.Set("source", s.ColumnString(4));
    list.Append(std::move(d));
  }
  return list;
}

base::DictValue MdrDatabase::AddQuote(const base::DictValue& quote) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  const std::string id = EnsureId(quote);
  base::DictValue out;
  out.Set("id", id);
  out.Set("text", FindStr(quote, "text"));
  out.Set("from", FindStr(quote, "from"));
  out.Set("category", FindStr(quote, "category", "user"));
  out.Set("source", FindStr(quote, "source", "user"));

  if (initialized_) {
    sql::Statement s(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO hitokoto_quotes "
        "(id, text, source_from, category, source_kind) "
        "VALUES (?, ?, ?, ?, ?)"));
    s.BindString(0, id);
    s.BindString(1, FindStr(out, "text"));
    s.BindString(2, FindStr(out, "from"));
    s.BindString(3, FindStr(out, "category"));
    s.BindString(4, FindStr(out, "source"));
    s.Run();
  }
  return out;
}

base::DictValue MdrDatabase::RandomQuote(const std::string& category) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (initialized_) {
    sql::Statement s(
        category.empty()
            ? db_.GetUniqueStatement(
                  "SELECT id, text, source_from, category, source_kind "
                  "FROM hitokoto_quotes ORDER BY RANDOM() LIMIT 1")
            : db_.GetUniqueStatement(
                  "SELECT id, text, source_from, category, source_kind "
                  "FROM hitokoto_quotes WHERE category = ? "
                  "ORDER BY RANDOM() LIMIT 1"));
    if (!category.empty()) {
      s.BindString(0, category);
    }
    if (s.Step()) {
      base::DictValue d;
      d.Set("id", s.ColumnString(0));
      d.Set("text", s.ColumnString(1));
      d.Set("from", s.ColumnString(2));
      d.Set("category", s.ColumnString(3));
      d.Set("source", s.ColumnString(4));
      return d;
    }
    // A category without quotes: one of any category, not always the same one.
    if (!category.empty()) {
      return RandomQuote(std::string());
    }
  }
  base::DictValue fallback;
  fallback.Set("id", "q2");
  fallback.Set("text", "Simplicity is prerequisite for reliability.");
  fallback.Set("from", "Edsger W. Dijkstra");
  fallback.Set("category", "cs");
  fallback.Set("source", "builtin");
  return fallback;
}

// ── Scratchpad Notes ────────────────────────────────────────────────────────

base::ListValue MdrDatabase::ListPadNotes() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT id, title, content, language, updated_at FROM pad_notes "
      "ORDER BY updated_at DESC"));
  while (s.Step()) {
    base::DictValue d;
    d.Set("id", s.ColumnString(0));
    d.Set("title", s.ColumnString(1));
    d.Set("content", s.ColumnString(2));
    d.Set("language", s.ColumnString(3));
    d.Set("updatedAt", static_cast<double>(s.ColumnInt64(4)));
    list.Append(std::move(d));
  }
  return list;
}

base::DictValue MdrDatabase::UpsertPadNote(const base::DictValue& note) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  const std::string id = EnsureId(note);
  const int64_t updated = FindInt64(note, "updatedAt", NowMs());
  base::DictValue out;
  out.Set("id", id);
  out.Set("title", FindStr(note, "title", "Untitled"));
  out.Set("content", FindStr(note, "content"));
  out.Set("language", FindStr(note, "language", "markdown"));
  out.Set("updatedAt", static_cast<double>(updated));

  if (initialized_) {
    sql::Statement s(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO pad_notes "
        "(id, title, content, language, updated_at) VALUES (?, ?, ?, ?, ?)"));
    s.BindString(0, id);
    s.BindString(1, FindStr(out, "title"));
    s.BindString(2, FindStr(out, "content"));
    s.BindString(3, FindStr(out, "language"));
    s.BindInt64(4, updated);
    s.Run();
  }
  return out;
}

bool MdrDatabase::RemovePadNote(const std::string& id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return false;
  }
  sql::Statement s(db_.GetUniqueStatement("DELETE FROM pad_notes WHERE id = ?"));
  s.BindString(0, id);
  return s.Run();
}

// ── AI Providers & Usage ────────────────────────────────────────────────────

base::ListValue MdrDatabase::ListAiProvidersPublic() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT id, name, kind, base_url, model, length(encrypted_key), "
      "masked_key, enabled FROM ai_providers ORDER BY updated_at DESC"));
  while (s.Step()) {
    base::DictValue d;
    d.Set("id", s.ColumnString(0));
    d.Set("name", s.ColumnString(1));
    d.Set("kind", s.ColumnString(2));
    d.Set("baseUrl", s.ColumnString(3));
    d.Set("model", s.ColumnString(4));
    d.Set("hasKey", s.ColumnInt(5) > 0);
    std::string masked = s.ColumnString(6);
    if (!masked.empty()) {
      d.Set("maskedKey", std::move(masked));
    }
    d.Set("enabled", s.ColumnBool(7));
    list.Append(std::move(d));
  }
  return list;
}

std::vector<MdrAiProviderSecretRow> MdrDatabase::ListAiProvidersWithSecrets() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  std::vector<MdrAiProviderSecretRow> out;
  if (!initialized_) {
    return out;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT id, name, kind, base_url, model, encrypted_key, masked_key, "
      "enabled FROM ai_providers"));
  while (s.Step()) {
    MdrAiProviderSecretRow row;
    row.id = s.ColumnString(0);
    row.name = s.ColumnString(1);
    row.kind = s.ColumnString(2);
    row.base_url = s.ColumnString(3);
    row.model = s.ColumnString(4);
    row.encrypted_key = s.ColumnBlobAsVector(5);
    row.masked_key = s.ColumnString(6);
    row.enabled = s.ColumnBool(7);
    out.push_back(std::move(row));
  }
  return out;
}

std::optional<MdrAiProviderSecretRow> MdrDatabase::GetAiProviderWithSecret(
    const std::string& id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return std::nullopt;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT id, name, kind, base_url, model, encrypted_key, masked_key, "
      "enabled FROM ai_providers WHERE id = ?"));
  s.BindString(0, id);
  if (!s.Step()) {
    return std::nullopt;
  }
  MdrAiProviderSecretRow row;
  row.id = s.ColumnString(0);
  row.name = s.ColumnString(1);
  row.kind = s.ColumnString(2);
  row.base_url = s.ColumnString(3);
  row.model = s.ColumnString(4);
  row.encrypted_key = s.ColumnBlobAsVector(5);
  row.masked_key = s.ColumnString(6);
  row.enabled = s.ColumnBool(7);
  return row;
}

base::DictValue MdrDatabase::SaveAiProvider(
    const base::DictValue& provider,
    std::optional<std::vector<uint8_t>> enc_key,
    const std::string& masked_key) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  const std::string id = EnsureId(provider);

  std::vector<uint8_t> final_key;
  std::string final_masked = masked_key;
  if (enc_key.has_value()) {
    final_key = std::move(*enc_key);
  } else if (auto existing = GetAiProviderWithSecret(id)) {
    final_key = std::move(existing->encrypted_key);
    if (final_masked.empty()) {
      final_masked = std::move(existing->masked_key);
    }
  }

  base::DictValue out;
  out.Set("id", id);
  out.Set("name", FindStr(provider, "name", "Provider"));
  out.Set("kind", FindStr(provider, "kind", "openai"));
  out.Set("baseUrl", FindStr(provider, "baseUrl"));
  out.Set("model", FindStr(provider, "model"));
  out.Set("hasKey", !final_key.empty());
  if (!final_masked.empty()) {
    out.Set("maskedKey", final_masked);
  }
  out.Set("enabled", FindBool(provider, "enabled", true));

  if (initialized_) {
    sql::Statement s(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO ai_providers "
        "(id, name, kind, base_url, model, encrypted_key, masked_key, enabled, "
        "updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"));
    s.BindString(0, id);
    s.BindString(1, FindStr(out, "name"));
    s.BindString(2, FindStr(out, "kind"));
    s.BindString(3, FindStr(out, "baseUrl"));
    s.BindString(4, FindStr(out, "model"));
    s.BindBlob(5, final_key);
    s.BindString(6, final_masked);
    s.BindBool(7, FindBool(out, "enabled", true));
    s.BindInt64(8, NowMs());
    s.Run();
  }
  return out;
}

bool MdrDatabase::RemoveAiProvider(const std::string& id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return false;
  }
  sql::Statement s(
      db_.GetUniqueStatement("DELETE FROM ai_providers WHERE id = ?"));
  s.BindString(0, id);
  return s.Run();
}

bool MdrDatabase::RecordAiUsage(const std::string& provider_id,
                                int prompt_tokens,
                                int completion_tokens) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return false;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "INSERT INTO ai_usage (provider_id, prompt_tokens, completion_tokens, "
      "created_at) VALUES (?, ?, ?, ?)"));
  s.BindString(0, provider_id);
  s.BindInt(1, std::max(0, prompt_tokens));
  s.BindInt(2, std::max(0, completion_tokens));
  s.BindInt64(3, NowMs());
  return s.Run();
}

base::DictValue MdrDatabase::GetAiUsageSummary() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::DictValue summary;
  int64_t total_prompt = 0;
  int64_t total_completion = 0;
  base::DictValue by_provider;

  if (initialized_) {
    sql::Statement s(db_.GetUniqueStatement(
        "SELECT provider_id, COUNT(*), SUM(prompt_tokens), "
        "SUM(completion_tokens) FROM ai_usage GROUP BY provider_id"));
    while (s.Step()) {
      const std::string pid = s.ColumnString(0);
      const int requests = s.ColumnInt(1);
      const int64_t pt = s.ColumnInt64(2);
      const int64_t ct = s.ColumnInt64(3);
      total_prompt += pt;
      total_completion += ct;
      base::DictValue p;
      p.Set("requests", requests);
      p.Set("promptTokens", static_cast<double>(pt));
      p.Set("completionTokens", static_cast<double>(ct));
      by_provider.Set(pid, std::move(p));
    }
  }

  summary.Set("totalPromptTokens", static_cast<double>(total_prompt));
  summary.Set("totalCompletionTokens", static_cast<double>(total_completion));
  summary.Set("byProvider", std::move(by_provider));
  return summary;
}

// ── Multi-Account Containers ────────────────────────────────────────────────

base::ListValue MdrDatabase::ListContainers() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT id, name, color, domains_json FROM containers"));
  while (s.Step()) {
    base::DictValue d;
    d.Set("id", s.ColumnString(0));
    d.Set("name", s.ColumnString(1));
    d.Set("color", s.ColumnString(2));
    d.Set("domains", ParseList(s.ColumnString(3)));
    list.Append(std::move(d));
  }
  return list;
}

base::ListValue MdrDatabase::UpsertContainer(const base::DictValue& profile) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (initialized_) {
    const std::string id = EnsureId(profile);
    sql::Statement s(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO containers (id, name, color, domains_json) "
        "VALUES (?, ?, ?, ?)"));
    s.BindString(0, id);
    s.BindString(1, FindStr(profile, "name", "Container"));
    s.BindString(2, FindStr(profile, "color", "#1A73E8"));
    s.BindString(3, SerializeList(profile.FindList("domains")));
    s.Run();
  }
  return ListContainers();
}

base::ListValue MdrDatabase::DeleteContainer(const std::string& id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (initialized_ && !id.empty()) {
    sql::Statement s(
        db_.GetUniqueStatement("DELETE FROM containers WHERE id = ?"));
    s.BindString(0, id);
    s.Run();
  }
  return ListContainers();
}

// ── Mock Rules ──────────────────────────────────────────────────────────────

base::ListValue MdrDatabase::ListMockRules() {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  base::ListValue list;
  if (!initialized_) {
    return list;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "SELECT id, url_pattern, method, status_code, headers_json, body, "
      "redirect_url, delay_ms, enabled, updated_at, COALESCE(kind, 'mock') "
      "FROM mock_rules ORDER BY updated_at DESC"));
  while (s.Step()) {
    const std::string url_pattern = s.ColumnString(1);
    const std::string body = s.ColumnString(5);
    const std::string redirect_url = s.ColumnString(6);
    std::string kind = s.ColumnString(10);
    if (kind.empty()) {
      kind = !redirect_url.empty() ? "redirect" : "mock";
    }
    base::DictValue d;
    d.Set("id", s.ColumnString(0));
    d.Set("urlPattern", url_pattern);
    d.Set("pattern", url_pattern);
    d.Set("method", s.ColumnString(2));
    d.Set("kind", kind);
    d.Set("statusCode", s.ColumnInt(3));
    if (auto headers = base::JSONReader::ReadDict(
            s.ColumnString(4), base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
      d.Set("headers", std::move(*headers));
    } else {
      d.Set("headers", base::DictValue());
    }
    d.Set("body", body);
    d.Set("redirectUrl", redirect_url);
    d.Set("target", kind == "redirect" ? redirect_url : body);
    d.Set("delayMs", s.ColumnInt(7));
    d.Set("enabled", s.ColumnBool(8));
    d.Set("updatedAt", static_cast<double>(s.ColumnInt64(9)));
    list.Append(std::move(d));
  }
  return list;
}

base::DictValue MdrDatabase::UpsertMockRule(const base::DictValue& rule) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  const std::string id = EnsureId(rule);
  const int64_t updated = FindInt64(rule, "updatedAt", NowMs());
  std::string headers_json = "{}";
  if (const base::DictValue* h = rule.FindDict("headers")) {
    headers_json = base::WriteJson(*h).value_or("{}");
  }

  std::string url_pattern = FindStr(rule, "urlPattern");
  if (url_pattern.empty()) {
    url_pattern = FindStr(rule, "pattern");
  }
  url_pattern =
      std::string(base::TrimWhitespaceASCII(url_pattern, base::TRIM_ALL));

  std::string body = FindStr(rule, "body");
  std::string redirect_url = FindStr(rule, "redirectUrl");
  const std::string target = FindStr(rule, "target");

  const std::string raw_kind = base::ToLowerASCII(FindStr(rule, "kind"));
  std::string kind = "mock";
  if (raw_kind == "mock-json" || raw_kind == "inline-json" ||
      raw_kind == "mock") {
    kind = "mock";
  } else if (raw_kind == "redirect" || raw_kind == "block" ||
             raw_kind == "delay" || raw_kind == "cors-bypass" ||
             raw_kind == "csp-bypass") {
    kind = raw_kind;
  } else if (!raw_kind.empty()) {
    kind = raw_kind;
  } else if (!redirect_url.empty()) {
    kind = "redirect";
  }

  if (kind == "mock" && body.empty() && !target.empty()) {
    body = target;
  }
  if (kind == "redirect" && redirect_url.empty() && !target.empty()) {
    redirect_url = target;
  }

  int delay_ms = static_cast<int>(FindInt64(rule, "delayMs", 0));
  if (kind == "delay" && delay_ms <= 0 && !target.empty()) {
    int parsed_delay = 0;
    if (base::StringToInt(target, &parsed_delay) && parsed_delay > 0) {
      delay_ms = parsed_delay;
    }
  }
  const int status_code =
      static_cast<int>(FindInt64(rule, "statusCode", 200));

  base::DictValue out;
  out.Set("id", id);
  out.Set("urlPattern", url_pattern);
  out.Set("pattern", url_pattern);
  out.Set("method", FindStr(rule, "method", "*"));
  out.Set("kind", kind);
  out.Set("statusCode", status_code);
  if (auto h = base::JSONReader::ReadDict(
          headers_json, base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
    out.Set("headers", std::move(*h));
  } else {
    out.Set("headers", base::DictValue());
  }
  out.Set("body", body);
  out.Set("redirectUrl", redirect_url);
  out.Set("target", kind == "redirect" ? redirect_url : body);
  out.Set("delayMs", delay_ms);
  out.Set("enabled", FindBool(rule, "enabled", true));
  out.Set("updatedAt", static_cast<double>(updated));

  if (initialized_) {
    sql::Statement s(db_.GetUniqueStatement(
        "INSERT OR REPLACE INTO mock_rules "
        "(id, url_pattern, method, kind, status_code, headers_json, body, "
        "redirect_url, delay_ms, enabled, updated_at) "
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"));
    s.BindString(0, id);
    s.BindString(1, url_pattern);
    s.BindString(2, FindStr(out, "method"));
    s.BindString(3, kind);
    s.BindInt(4, status_code);
    s.BindString(5, headers_json);
    s.BindString(6, body);
    s.BindString(7, redirect_url);
    s.BindInt(8, delay_ms);
    s.BindBool(9, FindBool(out, "enabled", true));
    s.BindInt64(10, updated);
    s.Run();
  }
  return out;
}

base::ListValue MdrDatabase::ReplaceMockRules(const base::ListValue& rules) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (initialized_) {
    sql::Transaction tx(&db_);
    if (tx.Begin() && db_.Execute("DELETE FROM mock_rules")) {
      for (const auto& item : rules) {
        if (const base::DictValue* d = item.GetIfDict()) {
          UpsertMockRule(*d);
        }
      }
      tx.Commit();
    }
  }
  return ListMockRules();
}

bool MdrDatabase::RemoveMockRule(const std::string& id) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_) {
    return false;
  }
  sql::Statement s(db_.GetUniqueStatement("DELETE FROM mock_rules WHERE id = ?"));
  s.BindString(0, id);
  return s.Run();
}

// ── Generic Preferences KV ──────────────────────────────────────────────────

base::Value MdrDatabase::GetPreference(const std::string& key) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_ || key.empty()) {
    return base::Value();
  }
  sql::Statement s(
      db_.GetUniqueStatement("SELECT json_val FROM preferences WHERE k = ?"));
  s.BindString(0, key);
  if (s.Step()) {
    if (auto val = base::JSONReader::Read(
            s.ColumnString(0), base::JSON_PARSE_CHROMIUM_EXTENSIONS)) {
      return std::move(*val);
    }
  }
  return base::Value();
}

bool MdrDatabase::SetPreference(const std::string& key,
                                const base::Value& value) {
  DCHECK_CALLED_ON_VALID_SEQUENCE(sequence_checker_);
  if (!initialized_ || key.empty()) {
    return false;
  }
  sql::Statement s(db_.GetUniqueStatement(
      "INSERT OR REPLACE INTO preferences (k, json_val, updated_at) "
      "VALUES (?, ?, ?)"));
  s.BindString(0, key);
  s.BindString(1, base::WriteJson(value).value_or("null"));
  s.BindInt64(2, NowMs());
  return s.Run();
}

}  // namespace mdr
