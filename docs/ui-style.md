# mdr-browser UI 风格规范（Material 3 / Material You）

> 定位：以 **Material 3（Material You）** 为统一设计语言，顺应 Chromium 160 原生 Views 与 WebUI 底座，同时遵循「克制留白、渐进显露」原则，避免功能堆砌成拥挤工具栏。

---

## 1. 核心原则
- **原生一致**：直接对齐并复用 Chromium 160 内置的 Material 3 语义色（`chrome://theme/colors.css`）与组件规范，让浏览器外壳、弹窗与所有 `mdr://*` 内置页融为一体。
- **渐进显露（Progressive Disclosure）**：默认界面保持极简，高级功能统一收口到 **命令面板（`Ctrl+Shift+P` / 万能地址栏）**、**右侧 Side Sheet 抽屉** 与 **上下文浮层（划词迷你栏 / Glance 快览）**。

---

## 2. 色彩系统（Material 3 Dynamic Color）
- **HCT 动态色板**：支持系统主题色、自定义种子色（Seed Color）及「站点主色调动态取色」，自动派生完整无障碍对比度角色：
  - 容器分层用 **Tonal Surface**（`surface` / `surface-container-low` / `surface-container` / `surface-container-high`）替代浓重黑阴影；
  - 强调与状态统一走 `primary` / `primary-container` / `secondary-container` / `outline-variant`。
- **内置三套快捷预设**：
  - **Material Light**（清爽明亮）
  - **Material Dark**（深灰 Tonal 分层，拒绝纯黑 `#000`）
  - **Warm Paper / Sepia**（低对比暖纸色种子，专供长文与 `mdr://reader` 电子书阅读，与 `turn-reader` 护眼色板衔接）

---

## 3. 布局与组件映射
- **Navigation Rail（左侧垂直标签/导航轨）**：平时折叠为极细图标轨，悬停展开或展示树状路径（Trail），不挤压网页宽度。
- **Top App Bar（极简单行顶栏）**：胶囊形全圆角 Omnibox + 右侧最多 2～3 个紧凑状态胶囊（Mihomo 节点/网速、上帝模式/滤镜激活指示）。
- **Side Sheet（右侧统一滑出抽屉）**：承载目录、批注、翻译对照、CS 沙盒、UI/UX 体检、Mihomo 面板与 Web Panels，统一宽度拖拽与收起体验。
- **Shape（圆角体系）**：按钮/标签胶囊 `full`、输入框/小卡片 `12px`、主面板/对话框/Glance 浮窗 `16–24px`。
- **State Layer**：悬停（8%）、聚焦/按压（10%–12%）统一使用 Material 3 半透明状态层反馈。

---

## 4. 字体与动效
- **内置精选字体库 + 分部位可切换**（不依赖系统预装，换机视觉完全一致，同时支持导入本机自定义字体）：
  - 原生 Views 外壳通过 Windows `AddFontMemResourceEx` + `gfx::FontList` 加载内置字体，`mdr://*` WebUI 通过共享 CSS 变量与 `@font-face` 同步生效；
  - **首批内置精选字体列表（9 款，优先采用 Variable Font / 精选字重控制体积）**：
    - **英文无衬线**：`Inter`、`Quicksand`、`Outfit`
    - **等宽编程**：`Maple Mono`、`Fira Code`、`JetBrains Mono`
    - **中文**：`思源黑体（Source Han Sans SC）`、`鸿蒙黑体（HarmonyOS Sans SC）`、`霞鹜文楷（LXGW WenKai）`
  - 设置页支持按 **4 个独立部位** 分别切换内置字体与字重/字号（实时预览）：
    1. **浏览器外壳 UI**（标签栏、工具栏、菜单、侧边栏）
    2. **地址栏与动态数字**（Omnibox、顶栏网速、FPS HUD、进度百分比，强制 `tabular-nums`）
    3. **阅读正文**（`mdr://reader`、原地阅读模式、笔记，支持中文字体与西文字体分别组合搭配，延续 `turn-reader` 的 `cjk-fix`）
    4. **代码与技术面板**（代码块、CS 沙盒、`mdr://xray`、JSON/日志，等宽字体并支持开关连字 Ligatures）
- **动效（Material 3 Emphasized Easing）**：
  - 进入：`180–250ms cubic-bezier(0.05, 0.7, 0.1, 1.0)`（快速启动、柔和落位）；
  - 退出：`120–160ms cubic-bezier(0.3, 0.0, 0.8, 0.15)`；
  - 全站尊重系统 `prefers-reduced-motion`。

---

## 5. `mdr://*` 内置页统一规范
`mdr://home`、`mdr://reader`、`mdr://lab`、`mdr://roadmap`、`mdr://xray`、`mdr://proxy`、`mdr://scripts`、`mdr://ai`、`mdr://feeds` 共享同一份 Material 3 Design Tokens CSS 变量表。
- **`mdr://home`**：无新闻流零广告，顶部居中 Material 3 Search Bar + 下方 Tonal 卡片（继续阅读、今日 CS 复习卡、课程工作区快捷入口）。
