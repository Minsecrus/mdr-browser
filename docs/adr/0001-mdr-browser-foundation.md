# ADR-0001: mdr-browser 基线架构与演进策略

- **状态**：Accepted（产品定制方向待细化）
- **日期**：2026-12-14
- **目标平台**：Windows x64（个人自用）

---

## 1. 背景

我们需要构建一个个人自用的定制浏览器 `mdr-browser`，核心诉求：
- 保留完整现代浏览器能力（Chrome 扩展兼容、性能、渲染与音视频体验）；
- 支持突破浏览器扩展（Manifest V3）权限边界的深度定制（如自定义协议、内置原生文档/电子书阅读器、UI 与内核行为改造）；
- 适配单机开发资源（16C / 32 GB RAM / Windows 11 / 本机磁盘预算），避免过高的长期上游同步维护负担。

---

## 2. 架构决策

### D1. 技术路线：直接基于 Chromium 源码二次开发
- **决策**：采用 Chromium 源码级改造，而非 Electron、Tauri/WebView2 或 CEF。
- **理由**：完整保留浏览器原生能力与 Chrome 扩展生态，且可直接访问 Chromium C++ 浏览器进程、网络栈、Views UI、内置 `zip_reader` 与 PDFium。

### D2. 版本策略：固定 Stable Tag 基线
- **决策**：锁定官方稳定版 **`160.0.8195.19`**，在本地分支 `mdr-160` 上演进；采用 `--no-history` + `checkout_configuration="small"` 拉取。
- **理由**：个人自用无需承受 Chromium 每 4 周一次的大版本 rebase 成本；每 6–12 个月按需整体迁移一次新基线即可。

### D3. 构建与环境策略：工作区自包含 + 精简 Release 构建
- **决策**：
  - 将 `depot_tools`、源码（`chromium/src`）、环境脚本（`env.ps1`）、构建模板（`args.gn.template`）全部收口于 `d:\Projects\mdr-browser`，不污染全局系统环境变量；
  - 显式绑定本机 Visual Studio 2026 + Windows 11 SDK `10.0.28000`（含 Debugging Tools for Windows）；
  - 默认采用精简 Release 配置（`is_debug = false`、`symbol_level = 0`、`blink_symbol_level = 0`、`v8_symbol_level = 0`、`proprietary_codecs = true`）。
- **理由**：在 32 GB 内存和常规 SSD 上稳妥跑通链接与构建，将 `out/` 体积压缩 30–60 GB，同时满足日常音视频播放需求。

### D4. 定制开发策略：先通基线，再做低侵入模块化改动
- **Phase 0（基线验证）**：零源码改动编通并运行首个 `chrome.exe`，验证编译链闭环。
- **Phase 1（增量定制，方向待确认）**：所有自研功能优先通过 **独立目录 + WebUI + 自定义内部协议（`mdr://`）+ 最小侵入钩子** 实现，避免大面积魔改 Blink/V8 核心代码。
  - 当前重点候选方向：原生内置文档阅读器（基于 Chromium 自带 `zip_reader` + Blink 免解压渲染 `.epub` / `.md`，并增强内置 PDF 阅读器）、品牌/界面精简化改造。

---

## 3. 权衡与风险

- **收益**：能力上限最高、无扩展沙箱束缚、本地环境隔离且可断点复现。
- **代价与约束**：
  - 首次拉取与全量编译耗时较长（后续增量编译可控）；
  - 固定版本随时间推移会积累已知内核漏洞，**不应用于高风险陌生站点或高敏操作**，需定期换基线；
  - 启用 `proprietary_codecs = true` 仅限个人自用，若对外分发需自行处理专利授权问题。
