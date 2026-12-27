# ADR-0002: mdr-browser 体验、性能、现代化与多端同步演进策略

- **状态**：Implemented（D1–D7 已全部实现、集成并完成 `out/Release` 运行期与 `out/Official` 构建图验收）
- **日期**：2026-12-16
- **前置决策**：[ADR-0001](0001-mdr-browser-foundation.md)
- **目标平台**：Windows 11 x64（Chromium `160.0.8195.19`，32 GB RAM 单机开发约束）

---

## 1. 背景

在 [ADR-0001](0001-mdr-browser-foundation.md) 确立源码级定制架构后，`mdr-browser` 已完成 `mdr://` 内部协议、全格式本地阅读器、BYOK AI 网关、CS 实验沙盒、内置 Mihomo、用户脚本与页面工具箱等核心功能矩阵（详见 [FEATURES.md](../../FEATURES.md)）。

随着浏览器从「功能完备的极客工作台」迈向「可长期作为日常主力的现代浏览器」，我们在使用体验反馈与源码实测审计中识别出四个核心议题：

1. **构建与运行期性能差距**：当前开发期为了快速增量链接关闭了 `is_official_build` 与 PGO，正式使用时的启动速度与 JS/渲染性能低于官方 Chrome 正式版约 15%–30%。
2. **存量自研链路的性能隐患**：审计现有 C++ 与注入脚本发现三处真实运行期开销：
   - `MdrCoreService::ShouldProxyNetworkRequests()` 恒返回 `true`，导致所有 HTTP/HTTPS 子资源在未开启 X-Ray/Mock 时仍绕经主进程 UI 线程代理并拷贝请求头；
   - `mdr-page-agent.js`（87.3 KB）在每次主帧导航无条件跨 IPC 发送并在 `document-end` 拉起隔离 V8 World 全量解析执行；
   - `MdrThemeTinter` 切标签时直接修改全局 `ThemeService` Pref，引发全窗口重绘与多窗口串色。
3. **Windows 原生现代化质感与克制度**：原版 Chromium 在 Windows 11 上仍存在非原生材质、粗灰复古滚动条、顶栏/右键菜单冗长等视觉代差；同时功能池极丰富，必须防范界面过载滑向传统堆砌壳。
4. **多端同步边界**：个人开发无力也无需承担「含 iOS/Android 移动端客户端 + 中心化云后端」的重资产运维，但跨桌面设备（台式机 ↔ 笔记本）的配置/书签/知识沉淀同步与手机端轻量接力属于真实刚需。

---

## 2. 架构决策

### D1. 双构建目录隔离：`out/Release`（开发）与 `out/Official`（发版）分离 *(已落地)*
- **决策**：
  - **`chromium/src/out/Release`**（日常开发）：维持 [args.gn.template](../../args.gn.template) 配置（`is_official_build = false`、`chrome_pgo_phase = 0`、`symbol_level = 0`），保留 `chrome.dll` ~6.6s 极速增量链接；
  - **`chromium/src/out/Official`**（正式发版）：新增 [args.official.gn.template](../../args.official.gn.template)，启用 `is_official_build = true`、`use_thin_lto = true`、`chrome_pgo_phase = 2`（自动复用上游 Chromium 160 `win64` 官方 `.profdata`）并显式锁定 `symbol_level = 0`（32 GB RAM 安全线；若 ThinLTO 链接内存吃紧，保留显式 `use_thin_lto = false` 退回「Official + PGO 无 ThinLTO」的开关）；
  - 在 [build-chrome.ps1](../../build-chrome.ps1) 中通过 `-Official` / `-OutDir` / `-GenOnly` 隔离两套目录的 `mdr_assets.zip` 打包、Mihomo staging、PGO 拉取与 `dist/*-official.exe` 安装包输出，并配套 [launch-mdr.bat](../../launch-mdr.bat)（`--official`）与 [launch-mdr-official.bat](../../launch-mdr-official.bat)。
- **理由**：彻底消除单目录来回切换导致的 59,000+ 步全量重编与开发期 ThinLTO 链接拖慢，同时让正式发版吃满 ThinLTO + PGO + ICF 红利。

### D2. 网络代理层零损耗 Fast-Path（存量改造 · P0）
- **决策**：改造 [mdr_core_service.cc](../../chromium/src/chrome/browser/mdr/mdr_core_service.cc)（`ShouldProxyNetworkRequests`）与 [mdr_proxying_url_loader_factory.cc](../../chromium/src/chrome/browser/mdr/net/mdr_proxying_url_loader_factory.cc)：
  - 当无活跃 `mdr://xray` 订阅者、无已启用 Mock/CORS 规则（且后续原生广告拦截不依赖该路径）时，`MaybeProxyRequest()` 直接返回，不往 `URLLoaderFactoryBuilder` 插入主进程代理，使渲染进程子资源直连 Network Service；
  - 即使代理处于激活态，在 `CreateLoaderAndStart()` 中若未命中规则且无 X-Ray 录制，跳过 `CaptureRequestHeaders()` 字典构造与 `MdrObservingURLLoaderClient::Wrap()`，直接零拷贝透传原始 `client`。
- **理由**：坚守「**不开高级功能 = 零主链路额外开销**」原则，消除常规浏览时主进程 UI 线程的无效 IPC 转发与堆分配。

### D3. `mdr-page-agent.js` 分层懒注入架构（存量改造 · P0）
- **决策**：改造 [mdr_core_service.cc](../../chromium/src/chrome/browser/mdr/mdr_core_service.cc)（`BuildDomainPayloadForUrl`）、[mdr_render_frame_observer.cc](../../chromium/src/chrome/renderer/mdr/mdr_render_frame_observer.cc) 与 `mdr-ui/src/inject/` 构建产物，将单一 87.3 KB 全量注入包拆为两层：
  1. **微内核常驻 Stub（目标 ≤5 KB）**：仅承载用户已启用的轻量被动监听（快捷键唤醒、鼠标手势、划词迷你栏、停留 10s 正文索引）；若用户关闭全部被动开关且当前站点无 DOM Patch/UserScript，则不创建隔离 V8 Context；
  2. **重型工具按需懒注入**：UI/UX 红线标尺、Design Token 解剖、原地阅读重构、DOM 物理破坏、翻译与视频手势增强等模块，仅在 `ExecuteAction()` 真正被用户触发时按需下发并注入执行。
- **理由**：显著降低多标签场景下每标签的隔离 V8 Context 内存、IPC 拷贝与页面加载解析开销。

### D4. 网络层原生广告与追踪器拦截（Built-in Shields · P0）
- **决策**：在已有 [mdr_tracking_strip_throttle.cc](../../chromium/src/chrome/browser/mdr/net/mdr_tracking_strip_throttle.cc)（URL 追踪参数剥离）基础上，新增原生网络层广告与追踪器拦截引擎：
  - 支持 EasyList / EasyPrivacy / uBO 核心网络规则子集（纯本地规则库 + 可选手动更新）与已有 `document-start` CSS 隐藏规则联动；
  - 提供按站点一键暂停/恢复 Shields、屏蔽计数展示与自定义白名单；
  - 匹配引擎采用只读不可变快照与紧凑索引结构，在网络请求拦截路径中零字典拷贝、低微秒级判定，避免重新引入 D2 刚消除的 UI 线程瓶颈。
- **理由**：对真实日常浏览而言，网络层拦截广告脚本与重型第三方追踪器可带来 30%–200% 的网页打开提速与显著内存/CPU 下降，是投入产出比最高的体感性能优化。

### D5. Windows 11 现代化外壳质感与克制交互（P0–P1）
- **决策**：严格对齐 [docs/ui-style.md](../ui-style.md) 的「Material 3 + 渐进显露」定位，系统性抹平与现代浏览器（Arc / Zen / Safari / 新版 Edge）的视觉与手感代差：
  1. **原生窗口材质与视口层次**：接入 Windows 11 原生 DWM Mica / Mica Alt 材质（`DWMWA_SYSTEMBACKDROP_TYPE`），内容区支持柔和微圆角卡片包裹与清晰 Tonal 分层；
  2. **滚动与高刷微动效**：默认启用细长悬浮滚动条（Overlay Scrollbar），调校平滑滚动曲线并统一 Material 3 Emphasized 缓动，尊重 `prefers-reduced-motion`；
  3. **现代空间布局**：将 Chromium 160 原生垂直标签栏（`VerticalTabStripStateController`）与分屏（`MultiContentsView`）升级为一等默认体验，新增可自动收起、鼠标贴边滑出的**紧凑沉浸模式（Compact Mode）**；
  4. **站点自适应取色局部化改造（修存量）**：重构 [mdr_theme_tinter.cc](../../chromium/src/chrome/browser/mdr/ui/mdr_theme_tinter.cc)，停止在切换标签时写全局 `ThemeService` Pref，改为窗口级局部色值覆写 + 150–200ms 平滑色值过渡，彻底解决切标签闪烁与多窗口串色；
  5. **默认克制与新标签瞬开**：默认顶栏只保留极简状态胶囊，精简 Chromium 冗长的原生右键菜单，高级功能统一收口至 `Ctrl+Shift+P` 命令面板与 Hub；`mdr://home` 保证冷/热新标签 16ms 级首屏出图（非首屏卡片与字体延迟加载）。

### D6. 精细化内存管家与主动标签页休眠（Sleeping Tabs · P1）
- **决策**：复用 Chromium 160 原生 `MemorySaver` / `TabLifecycleUnit` 原语，在 `mdr://settings` 提供独立可控的内存/电源策略：
  - 支持按空闲时长（5 / 15 / 30 分钟）自动冻结后台标签并归还物理内存给 OS；
  - 支持按域名/容器/固定标签配置永不休眠白名单；
  - 休眠标签在标签栏以柔和降饱和度状态提示，标签悬停卡片展示实时内存占用。
- **理由**：与已有「24 小时自动归档」形成互补——休眠治“当下开 40 个标签内存暴涨与风扇起飞”，归档治“长期标签堆积”。

### D7. 无中心化 BYOS 多端同步与手机轻量接力（`mdr://sync` · P2）
- **明确非目标（Non-Goal）**：
  - 不自建中心化云同步服务与用户账号体系；
  - 不维护独立 iOS / Android 移动端浏览器客户端；
  - 不同步高危明文密码与大体积缓存/历史二进制。
- **决策**：延续 `mdr://ai` 的 BYOK 自治理念，采用 **BYOS（Bring Your Own Sync）** 架构：
  - **桌面多机同步（台式机 ↔ 笔记本）**：支持用户自带 **WebDAV（坚果云 / NAS / Alist）/ 私有 Git 仓库 / S3·Cloudflare R2 / 本地同步盘（OneDrive / Syncthing）**；本地由用户主密码经强 KDF 派生密钥，使用 **AES-256-GCM 端到端加密（E2EE）** 进行版本化增量同步；
  - **同步范围**：限定为轻量、高价值、易合并数据——**书签、MDR 设置、工作区/固定标签、用户脚本、阅读进度、批注与剪报**；
  - **移动端轻量联动**：批注/剪报/笔记支持**双向同步为标准 Markdown 目录**（直接对接 Obsidian 等移动端 App），并内置**局域网扫码接力**（生成本地二维码，手机扫码即接力打开当前网页或阅读器文章）。
- **理由**：零长期服务器成本与隐私合规风险，同时满足个人多台电脑无缝切换与手机端查看知识沉淀的核心诉求。

---

## 3. 分阶段实施路线图

| 阶段 | 范围 | 验收标准 |
|---|---|---|
| **Stage 1（已完成）** | D1 双 `out/` 目录与官方 `win64` PGO 链路 | `out/Official` 的 `chrome` 与 `mini_installer` 干跑 `exit=0`，`out/Release` 零污染 |
| **Stage 2（已完成）** | D2 网络代理 Fast-Path + D3 `mdr-page-agent.js` 分层懒注入 + D5.4 `MdrThemeTinter` 窗口级局部化 | 常规浏览零额外 UI 线程子资源代理；微内核 4.96 KB，关闭被动项时创建 0 个隔离 V8 Context；切标签不改全局 Pref |
| **Stage 3（已完成）** | D4 网络层原生广告拦截 + D5.1–D5.3 Win11 Mica / Overlay Scrollbar / 紧凑垂直标签 + 顶栏与右键菜单精简 | 223 条网络规则 + 30 条样式规则生效并支持单站暂停；Win11 Mica、圆角视口、垂直标签、紧凑模式与 `mdr://home` 暖加载 8 ms 验收通过 |
| **Stage 4（已完成）** | D6 主动标签休眠控制中心 + `out/Official` 干跑回归 + D7 BYOS 端到端加密同步与扫码接力 | 一键休眠 3/5 标签释放 69.6 MB；双 Profile AES-256-GCM 同步与幂等 Markdown Vault、局域网扫码接力全链路验收通过 |

---

## 4. 性能预算、权衡与风险

### 性能预算（底线红线）
- **空载与冷启动**：`out/Official` 成品空载内存与冷启动耗时不高于同版本原版 Chrome；
- **新标签页响应**：`mdr://home` 触发至首屏绘制保持瞬出，不得因全量加载字体/数据卡片出现明显白屏或掉帧；
- **开发体验**：`out/Release` 常规单文件增量修改链接时间保持在 15s 以内。

### 关键风险与缓解
- **32 GB RAM 下 `out/Official` ThinLTO 峰值内存风险**：`lld-link` 并发链接可能触发高内存占用或换页；已在 `args.official.gn.template` 中预留 `use_thin_lto = false` 降级开关，并强制关闭 `symbol_level`。
- **原生广告拦截误杀导致站点功能异常**：必须提供单站一键关闭 Shields、按规则日志定位拦截项（可联动 `mdr://xray`）及域名白名单。
- **BYOS 冲突处理与密钥遗忘**：同步协议采用按实体（单条书签/单条脚本/单篇批注）细粒度时间戳/版本号合并，避免整库覆盖；端到端加密明确告知主密码不上传且无法找回，提供本地明文/加密恢复备份导出。
