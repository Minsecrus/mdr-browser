# mdr-browser 功能清单

> 基线为 Chromium `160.0.8195.19`（Windows x64，[定制文件恢复指南](docs/chromium-overlay.md)）
> 随时往下面加新想法。

## Phase 0：基线打通
- [x] 拉完 `160.0.8195.19` 源码与依赖（全量 59,452 步 `ninja -n chrome` 依赖预演 0 报错通过）
- [x] 零改动编译出首个可运行的 `chrome.exe`（`160.0.8195.19`，`chrome.dll` 340.8 MB 链接仅 6.6s，headless V8/DOM 冒烟测试 exit 0 通过）

## 内置 Matrix 聊天

- [x] [聊天标签页](docs/matrix.md)通过 `mdr://matrix/`、主页、Hub、命令面板和侧栏入口打开，主题、字体和控件与其他内置页一致。每个浏览器配置只保留一个 Matrix 标签页，关闭标签页或所有窗口后在托盘继续收消息，支持未读计数与可选的桌面提醒。
- [x] 支持 OAuth 的服务器（如 matrix.org）在普通标签页完成登录并自动返回，其他服务器使用密码登录。
- [x] 多账户登录、统一收件箱、加密私聊与群聊、邀请和加入、附件、语音消息、表情回应、引用回复、编辑、撤回、置顶和分账户草稿。
- [x] 本机收藏夹、会话文件库和跨账户全文搜索，可手动加载更早的消息。
- [x] 系统加密存储保护本机会话，支持设备表情验证、首次设置加密身份和密钥备份、备份中断后补存及旧设备密钥恢复。
- [x] 网页、批注摘录和右键转发的文字进入所选会话草稿，由用户确认发送。
- [x] [可选自托管网桥](deploy/matrix-bridges/README.md)提供 WhatsApp、Signal、Telegram、Google Messages、Slack、Messenger、Instagram、LinkedIn、Bluesky、X 的服务配置、机器人入口和会话分类。需要部署和分别授权，网桥可读取转发的消息。Google Messages、Messenger 和 Instagram 标为测试版。

## 全格式本地与在线文件阅读器
### 支持格式（拖入/双击/网页直链秒开，不污染 `Download`）
- [x] **电子书阅读器（复用 `D:\Projects\turn-reader`）**：支持 `.epub` / `.mobi` / `.azw3`，前端复用 `turn-reader` + `foliate-js`（CJK 修复、翻页/滚动阻尼、目录/书架/主题），浏览器进程侧以 `URLDataSource` + `NavigationThrottle` 替代 Tauri 胶水层
- [x] **`.txt` 超级阅读器**：自动识别 GBK/GB18030/UTF-8 编码防乱码，正则自动提取章节目录，复用翻页/滚动与进度记忆
- [x] **`.cbz` / `.zip` 漫画与图集**：复用 `foliate-js/comic-book.js`，支持流式读图、双页拼接、日漫右向左翻页与自动裁白边
- [x] **原生 Markdown 阅读器（`.md` / `.mdx`）**：公式（KaTeX）+ Mermaid/Graphviz 图表 + 代码高亮 + 目录大纲
- [x] **增强内置 PDF 阅读器（基于 PDFium，性能 + 体验双优化）**：本地文件走 `mmap`（`base::MemoryMappedFile`）直喂 PDFium、首屏优先 + 多线程前后页预渲染池（消除大扫描书翻页发糊）、文本层与缩略图按需懒加载；支持智能护眼暗黑反色（避免彩色插图反色）、自动裁白边、双栏论文重排/单栏聚焦
- [x] **`.ipynb`（Jupyter Notebook）原生秒开**：免起 Python 服务，直接渲染 Markdown、代码高亮与输出图表/公式
- [x] **结构化数据预览（`.csv` / `.tsv` / `.json` / `.jsonl` / `.sqlite` / `.parquet` / `.arrow` / `.feather`）**：高性能虚拟滚动表格/可折叠树，支持排序、筛选与内置 DuckDB/SQLite WASM SQL 查询
- [x] **科学栅格与多维数组阅读器（`.nc` / `.nc4` / `.cdf` / `.h5` / `.hdf5` / `.he5` / `.tif` / `.tiff` / `.geotiff`）**：内置 NetCDF-3、NetCDF-4/HDF5（`h5wasm`/libhdf5 WASM）与 GeoTIFF 解析，支持 `ncdump -h` CDL 与全局/变量属性透视、2D 伪彩色热力图与真彩 RGB（8 种科学色标含海冰 `Ice`、CF 缩放/缺测与 `flag_meanings` 遮罩、经纬度/投影坐标悬停读数、缩放平移与行/列 1D 剖面）、多维切片动画、同目录多文件时序连播及导出 PNG/CSV
- [x] **压缩包免解压透视（`.zip` / `.tar.gz`）**：内置目录树直接流式预览包内图片、代码、Markdown、PDF，零临时解压垃圾
- [x] **学术与 CS 底层专属格式**：`.djvu`（老版扫描教材）、`.tex` 双栏数学快览、`.bib` 文献卡片与引用导出、`.pcap` / `.pcapng` / `.har` 抓包解析（联动 `mdr://xray`）、`.elf` / `.exe` / `.dll` / `.wasm` 节表与符号表透视、`.vcd` 数字电路波形图
- [x] **AI 模型与工程契约透视**：`.onnx` 神经网络计算图、`.safetensors` / `.gguf` 只读文件头秒看 Tensor 维度与量化元数据、OpenAPI / `.proto` / `.graphql` 交互式接口文档
- [x] **轻量办公、邮件、代码与多媒体文件预览**：`.docx` / `.xlsx` / `.pptx` / `.odp` 快速只读预览与大纲提取、`.eml` / `.msg` 本地邮件渲染、`.srt` / `.vtt` / `.ass` 字幕时间轴与纯文稿导出、`.diff` / `.patch` 并排对比、大 `.log` 级别过滤、`.psd` / `.heic` / `.dds` / `.tga` 专业图像解码、`.ttf` / `.woff2` 字体标本、`.glb` / `.stl` 轻量 3D 模型、`.mid` / `.musicxml` 五线谱与播放

### 论文、教材与跨格式统一工作流
- [x] **Citation & Figure Peek**：悬停 `[12]`、`Fig. 3`、`Theorem 2.1` 原地弹出悬浮卡片预览文末参考文献或对应图表
- [x] **跨页“图钉悬浮”（Pin Figure / Formula）**：框选任意公式或架构图钉在屏幕角落悬浮，跨页对照阅读
- [x] **本地文件热重载并保持页码**：监听本地 `.pdf`（如 LaTeX 编译输出）与 `.md` 改动，无感刷新且停在当前页码和滚动位置
- [x] **同目录侧边文件树**：打开本地文件时侧边栏一键展开所在目录文件树，直接切换同文件夹其他文档
- [x] **统一无侵入批注库**：PDF / EPUB / Markdown / 网页共用同一套荧光笔高亮与批注，按内容哈希存本地 SQLite（绝不篡改原文件），支持按笔记反查原页与导出 Markdown
- [x] **对照阅读双屏联动**：左原版 PDF/EPUB + 右译本或 Markdown 笔记，支持同步滚动与划词摘录
- [x] **网页直链“先看后存”**：在线点击文档先在标签页预览，确认有用再一键收入本地书架
- [x] **内置语音朗读（TTS）+ 句级高亮跟读**：复用 `foliate-js/tts.js`，长文与电子书支持听书模式
- [x] **真·原地阅读模式（Safari Reader View 风格）**：在主视口直接把文章正文原地重构排版（去广告/去侧栏/自定义字体与配色），支持按域名自动开启阅读模式
- [x] **阅读聚焦尺 / 专注遮罩**：柔和压暗非当前阅读区域，读双栏密排文档防串行

## 统一 BYOK 与原生翻译
- [x] **`mdr://ai` 统一 BYOK 模型网关与调度中心**：一次配置任意 OpenAI 兼容 / Anthropic / Gemini / DeepSeek / 本地 Ollama 模型；Key 经 Chromium `OSCrypt`（DPAPI）本地加密且对网页 JS 不可见；支持按任务分流（翻译/推理/总结/制卡）、限流超时自动 Fallback 及 Token 用量看板
- [x] **原生双语对照与划词翻译引擎**：网页与内置 EPUB / Markdown / PDF 通用；自动跳过代码块、LaTeX/MathML 公式与导航栏；支持自定义 CS 专业术语表、本地 SQLite 译文缓存与本地模型离线兜底

## CS 教育与知识沉淀
- [x] **网页 & 电子书代码块一键运行**：采用「双层混合架构」——轻量语言（JS/TS、SQL/SQLite、RISC-V、Python/Pyodide、基础 C）走内置/按需 WASM 沙箱安全秒跑；重型语言（完整 C++、Rust、重型 Python）在用户显式点击 Run 后按需调用本机已装编译器隔离执行并回显输出
- [x] **论文与教材深度阅读辅助**：LaTeX 公式反查、计算机术语划词卡片、一键沉淀至本地 Markdown 笔记
- [x] **划词精准锚点剪报**：划选网页文字/公式/图表一键入库，自动附带 URL + `#:~:text=` 精准高亮锚点 + 截图，支持导出 Markdown / BibTeX
- [x] **本地正文全文历史检索（SQLite FTS5）**：对停留超过 10 秒的页面建立本地轻量正文索引，地址栏直接搜几天前看过的任意内容关键词
- [x] **新标签页间隔重复（轻量 Anki）**：在 `mdr://home` 展示已收藏的 CS 知识点卡片，随手复习巩固
- [x] **`mdr://roadmap` 个人交互 CS 知识图谱**：参考/兼容 `roadmap.sh` 开源路线 JSON 结构，整合 CS 8 大核心主干并支持自定义编辑；每个节点可标学习状态，一键联动打开对应 `mdr://lab` 沙盒、本地书架教材精确页码及 Markdown 笔记/复习卡片
- [x] **`mdr://lab` 离线 CS 学习沙盒（阅读伴生实验台 + 单步时光机 + What-if 反事实推演）**：支持从阅读器/网页划选表达式、字节串、SQL、正则或代码一键发送至右侧分屏沙盒推演，内置统一时间轴步进 UI + WASM 真引擎 + 浏览器真内核直连，覆盖 8 大方向：
  - [x] **数据表示与底层编码**：IEEE-754（FP16/BF16/FP32/FP64）位级拨动、补码/字节序、C/Rust 结构体内存对齐（Struct Padding）、UTF-8/UTF-16/GBK 编码与乱码透视
  - [x] **数据结构与算法**：哈希表冲突/Rehash、AVL/红黑树/B+ 树分裂合并、堆/Trie/并查集、手画图论（BFS/DFS/Dijkstra/A*/拓扑/MST）、DP 状态转移填表器、实测复杂度对比曲线
  - [x] **计组与操作系统**：RISC-V（RV32I）单步可视化模拟器（32 寄存器 + 5 级流水线冒险/转发 + 栈帧内存）、CPU Cache 组相联与 Hit/Miss、多级页表 + TLB 逐位翻译、OS 调度（RR/MLFQ）与死锁演示
  - [x] **计算机网络**：TCP 握手/滑动窗口/拥塞控制（支持手动点丢包看 `cwnd` 锯齿）、CIDR 子网划分、路由最长前缀匹配、DNS 迭代/递归，并一键联动 `mdr://xray` 真实抓包
  - [x] **编译原理与运行时**：正则 → NFA → DFA → 最小化 DFA、AST 与 LL/LR 移进-归约栈、直连内置 V8 透视真实 AST 与 Ignition 字节码
  - [x] **数据库内核**：内置真 SQLite WASM 查询 + B+ 树索引 vs 全表扫描图解、双事务隔离级别与 MVCC ReadView 版本链交互剧场（复现脏读/幻读/死锁）
  - [x] **分布式与系统设计**：Raft 选主与日志复制（可手动断网/杀 Leader）、一致性哈希环、布隆过滤器、令牌桶/漏桶/滑动窗口限流模拟
  - [x] **密码学与 Web 安全靶场**：分组模式对比（ECB vs CBC/GCM）、DH 密钥交换、Merkle Tree 与签名验签、本地完全隔离的 XSS/CSRF/CSP/SQLi 实验页
  - [x] **UI / UX 定律交互实验**：菲茨定律（Fitts's Law 实测）、希克定律（Hick's Law）、格式塔视觉分组、OKLCH vs HSL 感知亮度均匀性对比实验
- [x] **内置极简 RSS 订阅（`mdr://feeds`）**：后台静默订阅技术博客、arXiv 论文更新与 GitHub Releases
- [x] **课程工作区（Course Workspace）**：按课程打包保存对应的教材（EPUB/PDF）、课程网页与实验标签页，一键切换学习上下文

## UI / UX 实用与教学工具箱
- [x] **原生全局取色器与 Design Token 解剖器**：基于原生 `EyeDropper` 的放大镜滴管（支持 `HEX / RGB / HSL / OKLCH` 一键复制），并可一键提取当前网页配色板、字体家族、字号阶梯（Type Scale）、圆角与阴影体系
- [x] **Figma 风格实时标尺与间距红线（Redline Inspector）**：热键悬停任意元素直接绘制 px 间距红线、盒模型（margin/padding）、Flex/Grid 栅格叠加与对齐参考线
- [x] **颜色增强与无障碍（a11y）实时体检**：GPU SkSL 硬件加速色觉增强（Daltonization）与色觉障碍/弱视模拟、全页文字 WCAG / APCA 实时对比度标注、过小点击热区（`<44px`）与缺失 ARIA 提示、全页键盘焦点跳转路径图（Tab Order Map）
- [x] **微动效与缓动曲线实时调校**：联动时间膨胀滑块慢放网页动效，直接拖拽选中元素的 `cubic-bezier` / Spring 缓动曲线实时对比手感

## 内核、网络与开发者工具（S 档）
- [x] **`mdr://xray` 浏览器与网络全链路透视**：将当前网页真实的 DNS → TCP/TLS 握手 → HTTP/2·HTTP/3 → DOM/CSSOM → Layout/Paint 渲染流水线画成教学级交互时间轴
- [x] **Web 机制原理解释器**：对 CORS 预检/拦截、CSP 阻断、Cookie（SameSite/HttpOnly）及 HTTP 缓存（ETag/304）提供直观原理解释
- [x] **无视规则的网络栈拦截与自定义协议**：在 `URLLoaderInterceptor` 注册 `mdr://` / `lab://` 与透明重定向规则，线上请求直连本地 Mock Server，天然绕过 CORS / CSP 限制
- [x] **自动剥离追踪参数**：在网络层与复制链接时自动清理 `?utm_source=...&spm=...&vd_source=...` 等追踪尾巴
- [x] **`mdr://proxy` 内置 Mihomo 内核 + 顶栏网速/节点胶囊 + 增强系统托盘**：开箱内置 `mihomo.exe`（Meta）+ `wintun.dll` + 离线 GeoIP/GeoSite 数据库，支持一键启停/热重载配置、端口冲突自动避让、浏览器代理 / Windows 系统代理 / UAC 提权 TUN 全局接管、关窗托盘保活与安全退出清理；托盘图标带状态角标、实时网速/节点 Tooltip 及右键全套快捷控制（兼支持切换外部控制器），整个浏览器共用一个图标，右键菜单同时列出 Matrix、专注计时、扫码接力和后台扩展的状态，并与 `mdr://xray` 联动
- [x] **全局“时间膨胀”滑块（`0.1x ~ 10x`）**：底层统一缩放 Blink `DOMTimer`、`DocumentAnimationClock`、`Performance::now`、`rAF` 与媒体速率，动效拆解/变速一把拉满
- [x] **全网“可写网页”本地持久化 & 干扰元素一键消除**：用户删改的 DOM 与样式作为 Diff Patch 存本地 SQLite，在 Blink 首次 Paint 前直接注入，零闪烁告别油猴闪白；支持 Safari Distraction Control 风格点选悬浮弹窗/登录框/遮罩一键消除并按域名持久记住
- [x] **多容器标签隔离（Firefox Multi-Account Containers 风格）**：同一窗口内按彩色容器隔离 Cookie / LocalStorage / IndexedDB，支持配置某域名自动归入指定容器，多账号互不串号
- [x] **按站点独立偏好记忆**：针对单个域名独立记住默认缩放比例、默认视频倍速、UA（桌面/手机版）、禁止自动播放与是否自动开启阅读模式
- [x] **原生用户脚本管理器（`mdr://scripts`，内置暴力猴平替）**：原生兼容 `==UserScript==` 规范与 `.user.js` 直接导入，支持 `@match`/`@run-at`（含 `document-start` 零闪烁）与完整 `GM_*` API（`GM_xmlhttpRequest` 无视 CORS、`GM_getValue`/`GM_setValue`、`GM_addStyle`、`GM_registerMenuCommand`、`unsafeWindow`），天然免疫 MV3 权限收紧与页面 CSP 限制
- [x] **原生全能截图工具**：支持一键捕捉整个页面（无拼接超清长图，`Alt+Shift+1`）、捕捉可见部分（`Alt+Shift+3`）、交互式选区截图（`Alt+Shift+4`：支持矩形框选/微调、**手绘封闭多边形透明抠图 PNG**、DOM 元素悬停吸附）、批量捕获所有标签页、批量捕获 URL 列表，并支持导出 PNG/PDF、自动复制剪贴板与写入 Easy Files
- [x] **零外部 FFmpeg 原生三模式录屏（右侧边栏 + 顶栏实时红点胶囊）**：集成在右侧边栏（`Alt+Shift+5` / Hub / 右键菜单），基于 Chromium 原生 WebCodecs GPU 硬件编码 + `mp4-muxer`/`webm-muxer`/`gifenc`，支持：① 正常录屏（屏幕/窗口/标签页 + 可选系统音与麦克风），② 自定义区域录屏（支持矩形框选与**手绘封闭区域**裁剪，含暗幕/纯黑/纯白/毛玻璃背景填充），③ **超高倍速抽帧录屏**（0.1s–60s 间隔抽帧合成 24/30/60fps 流畅视频，支持跳过静止帧与免弹窗标签页直采），录完自动保存 MP4/WebM 到 `Downloads/MDR Recordings/` 并支持一键导出 GIF
- [x] **增强右键上下文菜单（MDR 工具组）**：右键顶层按上下文直出「截取此元素 / 区域·手绘截图 / 双语翻译选中内容 / 浮窗速览链接」，二级「MDR 工具」菜单集成截图与三模式录屏、双语翻译、原地阅读、复制 Markdown 链接、离线单文件 HTML、元素画中画、隐藏元素、原生屏幕取色器、上帝模式、左右分屏、页面资源提取与右侧边栏入口
- [x] **网页“上帝模式”开关**：一键解除禁止复制/右键/选中，及可选屏蔽切屏检测（`visibilityState`）
- [x] **全局着色器与视觉滤镜（Skia / Viz）**：基于 `SkRuntimeEffect`（SkSL）和 DWM 透明，一键切换 E-Ink 墨水屏效果、CRT 扫描线、抠白底毛玻璃
- [x] **任意 DOM“撕下来”悬浮**：放开 Document Picture-in-Picture 限制，框选任意 DOM 抽离为置顶无边框小窗，保留完整 JS 事件循环与实时刷新
- [x] **游戏级性能监控 HUD**：扩展 `cc::HeadsUpDisplayLayerImpl`，半透明角标实时显示 FPS、V8 堆内存曲线、合成层数与主线程 LongTask 阻塞
- [x] **多视口联动预览**：写前端时一键开桌面 + 手机多视口，滚动、点击、输入同步联动
- [x] **原生单文件离线保存 & 素材提取器**：一键把网页打包成自包含离线归档，或列出当前页全部原图/SVG/字体/视频资源直下

## 标签页、交互与氛围感
- [x] **品牌与基础精简**：`mdr://` 内部协议、自定义图标/标题，清理无用弹窗与遥测
- [x] **Glance 悬浮快览**：`Shift + 点击` 链接在当前页正中弹出轻量无边框小窗预览，`Esc` 秒关或一键转正为正式标签
- [x] **树状探索路径（Trail）**：标签页按父子打开关系自动缩进成树，支持一键折叠或归档整条探索分支
- [x] **分叉树状访问历史**：后退再点新链接不覆盖旧前进支路，随时跳回任意分叉路径
- [x] **标签页“待办清零”与自动归档**：超 24 小时未看临时标签自动归档，支持快捷标记 Done 收起
- [x] **原生分屏**：单标签内双网页左右并排浏览
- [x] **侧边常驻 Web Panels（Edge / Vivaldi 风格）**：窗口侧边固定词典/AI/笔记/音乐等常驻网页图标，点击滑出窄屏独立视图不占主标签栏
- [x] **面板编排（`mdr://settings/#hub`）**：拖拽或点选决定每个功能直接显示在 Hub 面板、收进「更多工具」还是不显示，数量不设上限
- [x] **工具栏自由拖拽定制（Firefox 风格）**：支持拖拽调整顶栏按钮顺序、居中地址栏与增减弹性间距
- [x] **万物命令面板式地址栏 + 全局命令面板（`Ctrl+Shift+P`）**：扩展 Omnibox `AutocompleteProvider`，支持 `* `/`% `/`^ ` 单字符精准筛选（书签/标签/历史）、全标签正文检索、`/music next` 遥控后台标签、一键快捷动作
- [x] **超级拖拽（Super Drag）**：拖链接一甩后台新标签打开、拖选中文字一甩新标签搜索、拖图片一甩保存或看原图
- [x] **划词悬浮迷你栏（Mini Menu）**：选中文字原地浮出快捷小图标（复制 / 搜索 / 翻译 / 朗读 / 剪报 / 发到 CS 沙盒）
- [x] **智能复制（Markdown 链接 & 表格）**：`Ctrl+Shift+C` 一键复制当前页为 `[标题](URL)`；复制 HTML 表格支持直接转为 Markdown Table / TSV
- [x] **Easy Files 文件上传快捷浮窗（Opera 风格）**：点击网页上传按钮时直接浮出剪贴板图片、刚截的图与最近 5 个文件，点一下秒传
- [x] **满血视频画中画 & 视频手势增强（Firefox 风格）**：悬浮小窗支持进度条拖动、快进/快退、音量条、同步渲染网页字幕及多画中画窗口；任意网页视频支持双击左右快进/快退 10 秒、长按 2x 倍速松手恢复
- [x] **内核原生 Vim 导航模式**：全页（含内置页/PDF/Shadow DOM）按 `f` 标字母直达点击，`j/k` 平滑滚动、`H/L` 前进后退
- [x] **原生快捷动作链（Command Chains）**：自定义组合宏，一键串联多个浏览器动作
- [x] **内核层鼠标手势**：按住右键滑动执行后退、关标签、回顶等，全站零延迟
- [x] **音频增强（单标签音量 + 底层 DSP 人声增强）**：每标签独立音量条，并支持网课/讲座人声频段增强与去底噪
- [x] **站点主色调自适应顶栏**：自动提取当前网站主色调平滑过渡顶栏配色
- [x] **内置精选字体库与分部位字体切换**：内置 9 款精选字体（英文 `Inter` / `Quicksand` / `Outfit`；等宽 `Maple Mono` / `Fira Code` / `JetBrains Mono`；中文 `思源黑体` / `鸿蒙黑体` / `霞鹜文楷`，同时支持导入本机自定义字体），在设置中可分别独立切换「浏览器外壳 UI / 地址栏与数字 / 阅读正文（中西文分设）/ 代码与技术面板（支持连字开关）」四个部位的字体并实时生效
- [x] **可选“一言（Hitokoto）”氛围语录**：在新标签页（`mdr://home`）及阅读器空白页可选开启（默认开关可控，搭配内置 `霞鹜文楷` 等字体呈现）；支持内置离线精选语录（断网零延迟）、按分类接入 Hitokoto 在线接口、导入个人本地 JSON 句库，以及直接轮播自己在阅读器/网页划词收藏的金句，支持点击换一句、一键复制与按「每次新建 / 每日一句」切换刷新频率
- [x] **DOM 物理引擎破坏模式**：热键触发视口节点重力坍塌堆底，鼠标可抓广告块砸散页面
- [x] **断网小恐龙魔改**：自定义皮肤或小游戏彩蛋
- [x] **`mdr://bench` 内置离线 Human Benchmark**：零广告秒开复刻反应速度（高精度计时 + 屏幕刷新率延迟分析）、数字/词汇/视觉/序列记忆、黑猩猩测试、瞄准训练（可联动菲茨定律分析）、代码/中英文打字测速（WPM），本地 SQLite 持久记录个人历史曲线
- [x] **`mdr://tools` 离线瑞士军刀**：轻量版 DevToys（Base64/URL/Unicode、JWT、JSON↔YAML↔TOML、Cron、时间戳、文本 Diff、文件 MD5/SHA256、二维码生成/识别）、纯本地 PDF 合并/拆分/抽页/旋转、图片格式转换与压缩、自然语言算草本（类 Soulver）与 2D 函数绘图
- [x] **`mdr://hw` 离线硬件与外设检测站**：UFO 屏幕刷新率/拖影/坏点/灰阶检测、键盘全键无冲（NKRO）、鼠标微动双击与真实回报率（Hz）测试、手柄漂移检测、开会前 1 秒麦克风/摄像头/声道自检
- [x] **`mdr://focus` & `mdr://pad` 专注与草稿工具**：番茄钟 + WebAudio 多轨白噪音混音台（顶栏可挂倒计时胶囊，关闭标签页或窗口后在托盘继续计时）、20-20-20 护眼/呼吸引导、秒开自动保存的本地临时草稿纸（支持 Markdown/代码/截图）
- [x] **`mdr://arcade` 3 分钟极简摸鱼街机**：Material 3 纯净离线版无猜扫雷、2048、数独、Wordle、俄罗斯方块、贪吃蛇，及可接入本地 `Gomoku` 五子棋 AI 对战
