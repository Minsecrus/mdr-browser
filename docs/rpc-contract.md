# MDR Browser WebUI <-> C++ RPC Contract (`docs/rpc-contract.md`)

This document is the single source of truth for the bidirectional JSON RPC & Event contract between `mdr://` / `lab://` WebUI pages (`mdr-ui/src/shared/mdr-bridge.ts`) and the Chromium 160 browser process (`chrome/browser/mdr/webui/mdr_message_handler.cc`).

---

## 1. Transport Layer

### Isolated Matrix tab

`mdr://matrix/` uses a separate WebUI controller. The shared `mdr.rpc` handler is unavailable there.
Only the main frame of the profile's one Matrix tab, in a regular profile, can call
`chrome.send('mdr.matrix', [callbackId, action, value])`. All three arguments are strings.
Responses use the same `webUIResponse` callback as other WebUI requests.

| Action | Input | Result |
| --- | --- | --- |
| `load` | Empty string | Decrypted session JSON or null when signed out |
| `save` | Session JSON up to 65,536 bytes | Stores an OSCrypt-protected local profile preference |
| `clear` | Empty string | Clears that preference |
| `appearance` | Empty string | JSON with only `theme`, `fonts` and `chromeColors` from the settings snapshot. Later changes arrive as the WebUI event `mdr.appearance` |
| `open` | `home` or `settings` | Opens that built-in page. Any other value is rejected |
| `running` | `1` or `0` | Signed in. Keeps the live page after its tab or the last window is closed, if the shared keep-in-tray switch is on |
| `draft` | Empty string | Consumes the pending browser share once, or returns an empty string |
| `oauth` | Authorization URL with a `state`, or an empty string to cancel | Opens the page in a new tab. Resolves with the redirect URL once the user finishes. A new request replaces a pending one |
| `unread`, `notify` | Nonnegative decimal count | Updates the profile badge. Only `notify` requests a desktop alert |

The renderer reads both a legacy device object and an array of devices. Changes
to that array use a profile-local Web Lock. Each device owns a distinct crypto
database and a separate exclusive lock. Signing out of the last account clears
the preference. The native side treats the sealed JSON as opaque.

OAuth uses the loopback redirect `http://127.0.0.1/mdr-matrix/callback`. A navigation throttle
cancels a main-frame navigation to it in the same regular profile, before any request is sent,
if its `state` matches the pending sign-in. That tab is then closed and the Matrix tab activated.
No local port is opened. The renderer keeps the PKCE verifier and checks `state` again.

The browser signals incoming drafts with a payload-free `mdr-matrix-draft` event.
The renderer also checks for a draft on startup and focus. Opening the URL in any way
activates the profile's existing Matrix tab, or loads it if there is none. A duplicated or
restored second copy closes itself. The page cannot navigate its own tab or embed frames,
and page tools (text extraction, user scripts, X-Ray, mock rules) do not reach it.

### Request (WebUI -> C++ Browser Process)

Primary transport (used by `mdr-bridge.ts`):
```js
window.chrome.send('mdr.rpc', [callbackId, method, paramsObject])
```

Alternate compatible transport (also accepted by `MdrMessageHandler`):
```js
window.chrome.send('mdrRpc', [callbackId, { method, params }])
```

- `callbackId`: unique `string` (e.g. `"mdr_rpc_1_m4x..."`).
- `method`: dot-separated RPC method name (e.g. `"db.annotations.list"`).
- `params`: JSON object (`base::DictValue`), optional (defaults to `{}`).

### Response (C++ Browser Process -> WebUI)

`MdrMessageHandler` invokes Chromium's standard `WebUIMessageHandler` promise settlement:
- Success: `ResolveJavascriptCallback(base::Value(callback_id), result_value)` -> invokes `window.cr.webUIResponse(callbackId, true, result)`
- Failure: `RejectJavascriptCallback(base::Value(callback_id), base::Value(error_message))` -> invokes `window.cr.webUIResponse(callbackId, false, errorMessage)`

### Push Events (C++ Browser Process -> WebUI)

`MdrMessageHandler` broadcasts asynchronous server-pushed events via:
```cpp
FireWebUIListener("mdr.event", base::DictValue().Set("channel", channel).Set("payload", std::move(payload)));
```
Which invokes `window.cr.webUIListenerCallback('mdr.event', { channel, payload })` and dispatches to `mdrBridge.on(channel, cb)`.

| Event `channel` | Payload Shape | Trigger |
|---|---|---|
| `settings:changed` | `MdrSettingsSnapshot` | Profile settings, theme, or 4-slot font config updated |
| `file:changed` | `{ watchId, path, mtimeMs }` | Debounced (200ms) local file modification from `MdrFileWatcherService` |
| `ai:chunk` | `{ streamId, delta, done, error?, promptTokens?, completionTokens? }` | SSE token chunk from `MdrHttpGateway::StreamChat` |
| `glossary:changed` | `{}` | Glossary term added or removed in SQLite |
| `selection:text` | `{ text, url, seq?, timestampMs? }` | Text sent from page selection mini-menu to Translator |
| `xray:event` | `XrayNetworkEvent` | Real-time network request/response telemetry on observed tab |
| `proxy:state` | `MihomoCoreStatus` | Built-in Mihomo core lifecycle, port, Browser/System/TUN proxy & tray state |
| `proxy:traffic` | `{ uploadBps, downloadBps, activeNode, activeGroup, running, connected, mode }` | Mihomo traffic snapshot |
| `browser:command` | `{ commandId, args }` | Command palette or hotkey action |
| `page:dwell` | `{ url, title }` | Page indexed into FTS5 history after 10s dwell |
| `shields:blocked` | `{ id, tabId, url, host, pageHost, initiatorHost, resourceType, rule, timestampMs, tabBlocked, totalBlocked }` | Request blocked by Built-in Shields (ADR-0002 D4) |
| `shields:changed` / `shields:updated` | `ShieldsStatus` | Shields global/cosmetic/allowlist/custom rules updated |
| `memory:stats` | `{ policy, summary }` | Sleeping Tabs / Memory Saver sweep or policy update (ADR-0002 D6) |
| `sync:state` | `SyncStatusSnapshot` | BYOS sync status, history, or config changed (ADR-0002 D7) |
| `sync:handoff` | `LanHandoffStatus` | Ephemeral LAN QR Handoff server started, updated, or expired |

---

## 2. RPC Method Catalog

### 2.1 `settings.*` (Profile Preferences, Theme, Fonts, Site Prefs)

| Method | Params | Returns | Notes |
|---|---|---|---|
| `settings.getAll` | `{}` | `MdrSettingsSnapshot` | Theme, 4-slot fonts, locale, adaptiveTopbar, stripTrackingParams, hitokoto*, customFonts |
| `settings.update` | `{ patch: Partial<MdrSettingsSnapshot> }` | `MdrSettingsSnapshot` | Deep-merges `theme` & `fonts`, persists to Profile `PrefService`, broadcasts `settings:changed`. `hubLayout` is `{ panel, more, hidden }`, ordered tile ids from `mdr-ui/src/shared/hub-layout.ts` |
| `settings.getTheme` | `{}` | `MdrThemeConfig` | Returns current theme config |
| `settings.setTheme` | `{ theme: Partial<MdrThemeConfig> }` | `MdrThemeConfig` | Updates & persists theme config |
| `settings.getFonts` | `{}` | `MdrFontConfig` | Returns 4-slot font config (`uiSans`, `readingBody`, `cjk`, `mono`, sizes, ligatures) |
| `settings.setFonts` | `{ fonts: Partial<MdrFontConfig> }` | `MdrFontConfig` | Updates 4-slot font config |
| `settings.importCustomFont` | `{}` | `{ name, path } \| null` | Opens native `.ttf/.otf/.woff2` file dialog and records custom font |
| `settings.getSitePrefs` | `{ host: string }` | `SitePreference` | Per-domain zoom, videoRate, userAgent, blockAutoplay, autoReader, containerId, godMode |
| `settings.setSitePrefs` | `{ pref: SitePreference }` | `SitePreference` | Persists per-domain preferences to SQLite `site_prefs` |

### 2.2 `db.*` (Unified SQLite + FTS5 Store in `User Data/Default/mdr_store.db`)

| Namespace | Methods | Params -> Returns |
|---|---|---|
| `db.annotations.*` | `list`, `upsert`, `remove`, `exportMarkdown` | `{ docHash? }` -> `AnnotationRecord[]`; `{ item }` -> `AnnotationRecord`; `{ id }` -> `null`; `{ docHash? }` -> `string` |
| `db.history.*` | `searchFts`, `indexPage` | `{ query, limit? }` -> `HistoryHit[]` (FTS5 trigram); `{ entry }` -> `null` |
| `db.patches.*` | `list`, `upsert`, `remove` | `{ host? }` -> `WebPatchRecord[]`; `{ patch }` -> `WebPatchRecord`; `{ id }` -> `null` |
| `db.scripts.*` | `list`, `upsert`, `remove`, `toggle`, `getValue`, `setValue` | `{}` -> `UserScriptRecord[]`; `{ script }` -> `UserScriptRecord`; `{ id }` -> `null`; `{ id, enabled }` -> `null`; `{ scriptId, key }` -> `string \| null`; `{ scriptId, key, value }` -> `null` |
| `db.clippings.*` | `list`, `add`, `remove` | `{}` -> `ClippingRecord[]`; `{ clip }` -> `ClippingRecord`; `{ id }` -> `null` |
| `db.anki.*` | `listDue`, `listAll`, `upsert`, `review` | `{ limit? }` -> `AnkiCard[]`; `{}` -> `AnkiCard[]`; `{ card }` -> `AnkiCard`; `{ id, grade: 1..4 }` -> `AnkiCard \| null` (SM-2) |
| `db.feeds.*` | `listFeeds`, `addFeed`, `removeFeed`, `listItems`, `markRead`, `refresh` | Feed CRUD + `rss.refresh` poll |
| `db.bench.*` | `record`, `history` | `{ entry }` -> `BenchRecord`; `{ test? }` -> `BenchRecord[]` |
| `db.workspaces.*` | `list`, `save`, `remove` | Course Workspace tab/book/folder CRUD |
| `db.roadmap.*` | `getGraph`, `setNodeStatus`, `upsertNode` | CS Roadmap DAG CRUD |
| `db.books.*` | `list`, `upsert`, `remove` | Reader library shelf & reading progress (`cfi`, `fraction`) |
| `db.quotes.*` | `list`, `add`, `random` | Quotes for Hitokoto: the user's own, and a few built-in ones for callers other than the WebUI, whose library is `mdr-ui/src/shared/hitokoto-library.ts` |
| `db.pad.*` | `list`, `upsert`, `remove` | Scratchpad / Markdown notes |
| `db.glossary.*` | `list`, `upsert`, `remove` | Bilingual translation terminology table |
| `db.preferences.*` | `get`, `set` | Generic JSON key-value store (`{ key }` -> `any`, `{ key, value }` -> `null`) |

### 2.3 `ai.*` (BYOK Encrypted Gateway & SSE Streaming)

API keys are NEVER returned in plaintext to WebUI; they are encrypted at rest via Chromium's `os_crypt_async::Encryptor` (Windows DPAPI) and only `hasKey: boolean` / masked preview (`sk-***xxxx`) is exposed.

| Method | Params | Returns |
|---|---|---|
| `ai.listProviders` | `{}` | `AiProviderConfig[]` (with `hasKey`, never raw key) |
| `ai.saveProvider` | `{ provider: AiProviderConfig, apiKey?: string }` | `AiProviderConfig` |
| `ai.removeProvider` | `{ id: string }` | `null` |
| `ai.getRouting` | `{}` | `AiRoutingConfig` (`translate`, `reasoning`, `summary`, `cards`, `fallback[]`) |
| `ai.setRouting` | `{ routing: AiRoutingConfig }` | `AiRoutingConfig` |
| `ai.getUsage` | `{}` | `AiUsageSummary` |
| `ai.chat` | `{ task?, providerId?, messages, streamId? }` | `{ text, promptTokens, completionTokens }` (+ `ai:chunk` events if `streamId` provided) |
| `ai.translate` | `{ text, targetLang?, glossary? }` | `{ translated, cached }` (SQLite `translation_cache` backed) |
| `ai.consumePendingSelection` | `{}` | `{ text, url, seq, timestampMs } \| null` (drains cached selection after cold Side Sheet open) |

### 2.4 `fs.*` (Local Filesystem, Tokenized Zero-Copy Streaming, Watcher, Compiler Runner, Clipboard)

| Method | Params | Returns |
|---|---|---|
| `fs.listDir` | `{ dirPath: string }` | `DirEntry[]` (capped & path-normalized) |
| `fs.watchFile` | `{ filePath: string }` | `{ watchId: string }` (parent dir `FilePathWatcher` + 200ms debounce -> `file:changed`) |
| `fs.unwatchFile` | `{ watchId: string }` | `null` |
| `fs.readFileUrl` | `{ filePath: string }` | `string` (`mdr://file/<token>/<basename>`, HTTP 206 byte-range capable) |
| `fs.readText` | `{ filePath: string, encoding?: string }` | `{ text, detectedEncoding }` (auto-detects UTF-8 BOM, UTF-16LE/BE, UTF-8, GBK/Windows-1252 fallback) |
| `fs.openFileDialog` | `{ filters?: string[] }` | `string \| null` (native Windows Open File dialog) |
| `fs.runCode` | `{ language: 'cpp'\|'c'\|'rust'\|'python', code, stdin? }` | `CodeRunResult` (explicit-click gated, Windows Job Object sandboxed, 10s timeout, isolated temp dir) |
| `fs.recentFiles` | `{ limit?: number }` | `DirEntry[]` (recent local files for Easy Files / Reader shelf) |
| `fs.clipboard` | `{}` | `{ text?: string, imageDataUrl?: string }` |
| `fs.copyText` | `{ text: string }` | `null` |

### 2.5 `net.*`, `proxy.*`, `rss.*`, `hitokoto.*` (Network, Mock Rules, Mihomo, RSS, Hitokoto)

| Method | Params | Returns |
|---|---|---|
| `net.xray.snapshot` / `browser.xray` | `{ tabId?: number }` | `XrayTraceSnapshot` (latest trace + recent entries for tab) |
| `net.xray.list` | `{ tabId?: number, limit?: number }` | `XrayNetworkEvent[]` |
| `net.xray.clear` | `{ tabId?: number }` | `null` |
| `net.xray.setRecording` | `{ enabled: boolean }` | `{ enabled, active }` (ADR-0002 D2 fast-path recording gate; `mdr://xray` also auto-subscribes while open) |
| `net.mock.list` | `{}` | `MockRule[]` |
| `net.mock.upsert` | `{ rule: MockRule }` | `MockRule` |
| `net.mock.remove` | `{ id: string }` | `null` |
| `net.corsBypass.set` | `{ host: string, enabled: boolean }` | `{ host, enabled }` |
| `net.corsBypass.list` | `{}` | `string[]` |
| `proxy.status` / `browser.proxy.status` | `{ endpoint?: string }` | `ProxyStatus` (Mihomo REST API `/proxies`) |
| `proxy.selectNode` / `browser.proxy.selectNode` | `{ group, node, endpoint? }` | `null` (`PUT /proxies/<group>`) |
| `proxy.testDelay` / `browser.proxy.testDelay` | `{ node, testUrl?, timeoutMs?, endpoint? }` | `{ delayMs: number }` (`GET /proxies/<node>/delay`) |
| `proxy.mihomoConfig` | `{ endpoint?: string, secret?: string }` | `MihomoCoreStatus` (updates external endpoint/secret, empty secret clears pref) |
| `proxy.core.status` | `{}` | `MihomoCoreStatus` (built-in core status, ports, Browser/System/TUN proxy toggles, PID, version) |
| `proxy.core.start` | `{ yaml?: string, tun?: boolean }` | `MihomoCoreStatus` (auto-provisions GeoIP/Wintun, conflict-free ports, UAC TUN if requested) |
| `proxy.core.stop` | `{}` | `MihomoCoreStatus` (stops managed core, restores Browser/Windows System proxy) |
| `proxy.core.restart` | `{}` | `MihomoCoreStatus` |
| `proxy.core.applyYaml` | `{ yaml: string, startIfStopped?: boolean }` | `{ ok, status, error?, coreStatus }` (persists profile, merges runtime overrides, hot-reloads or starts core) |
| `proxy.core.updateSettings` | `MihomoCoreSettingsPatch` | `MihomoCoreStatus` (live updates coreMode, ports, browserProxy, systemProxy, tunEnabled, allowLan, autoStart, keepAlive. `keepAlive` is the shared keep-in-tray switch for Mihomo, Matrix, the focus timer and the LAN handoff) |
| `proxy.core.logs` | `{}` | `{ logs: string }` (tail of `<ProfileDir>/MDR/mihomo/mihomo.log`) |
| `proxy.core.copyEnv` | `{ shell?: 'powershell'\|'cmd'\|'bash' }` | `{ command: string }` (copies terminal proxy export command to clipboard) |
| `rss.refresh` | `{ feedId?: string }` | `{ fetchedFeeds, addedItems }` |
| `hitokoto.fetch` | `{ source?: 'builtin'\|'online'\|'quotes'\|'local', category?: string }` | `QuoteEntry` |

### 2.6 `browser.*` (Tabs, Navigation, Commands, Capture, Dilation, Shaders, HUD, Audio, Containers, PiP, God Mode)

| Method | Params | Returns |
|---|---|---|
| `browser.tabs` | `{}` | `BrowserTabInfo[]` (all tabs in current Profile windows) |
| `browser.openUrl` | `{ url, background?, glance?, split? }` | `null` |
| `browser.shareToMatrix` | `{ text? }` | Opens the Matrix tab with a draft up to 16 KiB. Empty text uses the active HTTP(S) page title and URL. Requires a regular profile and a URL without embedded credentials for page sharing. No message is sent. |
| `browser.commands` | `{}` | `{ id, label, shortcut?, category }[]` |
| `browser.runCommand` | `{ commandId, args? }` | `null` |
| `browser.capture` | `{ mode: 'full'\|'visible'\|'area'\|'allTabs', format?: 'png'\|'pdf' }` | `{ ok, path?, dataUrl? }` |
| `browser.setDilation` | `{ rate: number, tabId?: number }` | `{ rate: number }` (pushes via `MdrRenderFrame::SetTimeDilation` -> `WebView::SetMdrTimeDilation`) |
| `browser.setShader` | `{ preset: string, presetId?: number, intensity?: number }` | `null` (persists to profile pref `mdr.shader.*` for `cpp-engine` Viz compositor) |
| `browser.setHud` | `{ enabled: boolean }` | `null` (persists to `mdr.hud.enabled` for `cpp-engine` HUD) |
| `browser.setAudio` | `{ tabId, volume, voiceBoost?, denoise? }` | `null` (persists per-tab audio control prefs / signals audio pipeline) |
| `browser.containers.list` | `{}` | `ContainerProfile[]` |
| `browser.containers.upsert` | `{ profile: ContainerProfile }` | `ContainerProfile[]` |
| `browser.openPipDom` | `{ selector?: string, tabId?: number }` | `null` (enables unrestricted Document PiP + tears off DOM element via `MdrRenderFrame::TearOffElement`) |
| `browser.toggleGodMode` | `{ enabled: boolean, tabId?: number }` | `null` (pushes `MdrRenderFrame::SetGodModeVisibilitySpoof` + executes unlock agent) |

### 2.7 `shields.*` / `net.shields.*` (ADR-0002 D4 Built-in Network-Layer Shields)

| Method | Params | Returns |
|---|---|---|
| `shields.getStatus` / `shields.status` | `{ host?: string, tabId?: number }` | `{ enabled, cosmeticEnabled, host, hostPaused, totalBlocked, tabBlocked, ruleCount, builtinRuleCount, customRuleCount, networkRuleCount, cosmeticRuleCount, pausedHosts, customRules, recentBlocked }` |
| `shields.setEnabled` | `{ enabled: boolean }` | `ShieldsStatus` |
| `shields.setCosmeticEnabled` | `{ enabled: boolean }` | `ShieldsStatus` |
| `shields.setHostPaused` | `{ host: string, paused: boolean }` | `ShieldsStatus` |
| `shields.setCustomRules` | `{ rules: string }` | `ShieldsStatus` |
| `shields.getCustomRules` | `{}` | `string` |
| `shields.getLog` / `shields.recentBlocked` | `{ tabId?: number, limit?: number }` | `ShieldsBlockedEntry[]` |
| `shields.clearStats` | `{}` | `null` |

### 2.8 `shell.*` (ADR-0002 D5 Windows 11 Modern Shell)

| Method | Params | Returns |
|---|---|---|
| `shell.getState` | `{}` | `{ micaMode, roundedViewport, overlayScrollbar, verticalTabs, compactMode, declutterContextMenu }` |
| `shell.update` | `{ shell?: Partial<MdrShellConfig> } \| Partial<MdrShellConfig>` | `MdrShellConfig` (applies live Mica/Mica Alt, rounded viewport, Fluent Overlay Scrollbar, vertical tabs, compact mode, context menu de-clutter) |
| `shell.toggleCompactMode` | `{ enabled?: boolean }` | `{ compactMode: boolean }` |
| `shell.toggleVerticalTabs` | `{ enabled?: boolean }` | `{ verticalTabs: boolean }` |

### 2.9 `memory.*` (ADR-0002 D6 Sleeping Tabs / Memory Saver)

| Method | Params | Returns |
|---|---|---|
| `memory.getDashboard` | `{}` | `{ policy, summary, tabs }` |
| `memory.getPolicy` | `{}` | `MemorySaverPolicy` (`enabled`, `idleTimeoutMinutes`, `allowlistHosts`, `excludePinnedTabs`, `excludeAudibleTabs`, `fadeSleepingTabs`) |
| `memory.setPolicy` / `memory.updatePolicy` | `{ policy?: Partial<MemorySaverPolicy> } \| Partial<MemorySaverPolicy>` | `MemorySaverPolicy` |
| `memory.getTabStats` | `{}` | `{ totalMemoryMb, sleepingCount, activeCount, estimatedSavedMb, summary, tabs }` |
| `memory.sleepInactiveNow` / `memory.sleepNow` | `{}` | `{ sleptCount, freedMemoryMb, skippedCount, summary }` |
| `memory.sleepTab` | `{ tabId: number }` | `{ ok: boolean }` |
| `memory.wakeTab` | `{ tabId: number }` | `{ ok: boolean }` |
| `memory.refresh` | `{}` | `null` (triggers `TabResourceUsageCollector` immediate refresh) |
| `memory.addAllowlist` / `memory.removeAllowlist` | `{ host: string }` | `{ ok: boolean, policy }` |

### 2.10 `sync.*` (ADR-0002 D7 Decentralized BYOS Sync, E2EE, Markdown Vault & LAN QR Handoff)

Provider secrets & optional remembered E2EE passphrase are stored encrypted via `MdrSecretStore` (OSCryptAsync / Windows DPAPI) and never returned in plaintext. Passwords, AI API keys, and binary caches are explicitly excluded.

| Method | Params | Returns |
|---|---|---|
| `sync.getStatus` | `{}` | `SyncStatusSnapshot` (sanitized config, E2EE state, entity toggles, sync history, LAN handoff status) |
| `sync.saveConfig` | `{ config?: SyncConfigPatch } \| SyncConfigPatch` | `SyncStatusSnapshot` |
| `sync.setPassphrase` | `{ passphrase: string, remember?: boolean, clearRemembered?: boolean }` | `{ ok, status }` |
| `sync.lockPassphrase` | `{}` | `{ ok, status }` |
| `sync.testConnection` | `{ config?: SyncConfigPatch }` | `{ ok, provider, latencyMs?, httpStatus?, message }` |
| `sync.runNow` | `{ dryRun?: boolean, passphrase?: string }` | `SyncRunResult` (`ok`, `pulled`, `pushed`, `deleted`, `conflicts`, `entities`, `status`) |
| `sync.exportBackup` | `{ encrypted?: boolean, passphrase?: string, filePath?: string }` | `BackupExportResult` |
| `sync.importBackup` | `{ content?: string, filePath?: string, passphrase?: string, mode?: 'merge'\|'replace' }` | `BackupImportResult` |
| `sync.vault.sync` | `{ vaultPath?: string, direction?: 'bidirectional'\|'export'\|'import' }` | `VaultSyncResult` |
| `sync.handoff.start` | `{ url: string, title?: string, content?: string, ttlSeconds?: number, loopbackOnly?: boolean }` | `LanHandoffStatus` |
| `sync.handoff.stop` | `{}` | `LanHandoffStatus` |
| `sync.handoff.status` | `{}` | `LanHandoffStatus` |
| `sync.clearHistory` | `{}` | `SyncStatusSnapshot` |
| `sync.pickFolder` | `{}` | `{ path?: string } \| null` (native Windows `SELECT_FOLDER` picker) |

---

## 3. Tokenized Local File Streaming (`mdr://file/<token>/<filename>`)

- Registered via `MdrFileRegistry` (`chrome/browser/mdr/webui/mdr_file_registry.h`) when:
  1. `MdrDocumentNavigationThrottle` intercepts a local `file://` navigation for a supported reader extension, OR
  2. WebUI calls `fs.readFileUrl({ filePath })`.
- Token format: 128-bit cryptographically random hex (`crypto::RandBytes` / `base::UnguessableToken`).
- Security invariants enforced by `MdrFileURLLoaderFactory`:
  1. Initiator origin MUST have scheme `mdr` or `lab` (arbitrary web origins receive `net::ERR_ACCESS_DENIED`).
  2. Strict path normalization rejecting `..`, null bytes, drive/UNC escapes, and sibling paths escaping the registered parent directory.
  3. Zero RAM copy: streams directly from disk via `mojo::FileDataSource` (`SetRange(start, end)`) + `mojo::DataPipeProducer`, returning `HTTP 206 Partial Content` + `Content-Range` + `Accept-Ranges: bytes` for byte-range requests (EPUB zip central directory, Parquet footers, GGUF headers, SQLite pages, large PDFs/videos).
