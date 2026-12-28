# Matrix 本机验收

这里用 Dendrite 和真实的 Matrix JS SDK 验证客户端，测试服务不随浏览器打包。需要 Windows、Go、Node.js 22.18+，以及已安装依赖的 `mdr-ui`。在项目根目录执行下列命令。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/matrix-test/build.ps1
node scripts/matrix-test/serve.mjs
```

构建脚本将 Go 模块、缓存和测试程序放在 `.matrix-server` 下。服务器仅监听 `http://127.0.0.1:18008`，关闭联邦通信、公开注册、访客与用量统计。每次启动都创建新数据库和服务密钥。等到 `Matrix ready` 出现后，在另一个终端运行下列命令。

```powershell
node scripts/matrix-test/encrypted.mjs
```

脚本会用两个不同账号登录、邀请、加入房间，使用临时内存密钥双向收发消息，检查线上事件是否加密、接收方是否还原出预期正文。这个测试独立于浏览器。

若要在两个独立浏览器环境中验证客户端的真实收发、附件解密、重载恢复和失败重试，请运行 [渲染进程回归测试](ENGINE.md)。

## 自动测试已打包的浏览器

确认 `chromium/src/out/Release` 内的浏览器和资源包均已更新。保持上面的服务运行，在项目根目录的另一个终端执行以下命令。

```powershell
npm install --prefix .matrix-test --no-save --ignore-scripts playwright-core@1.66.1
node --test mdr-ui/tests/matrix-filters.test.mjs
node scripts/matrix-test/native.mjs
node scripts/matrix-test/native-microphone.mjs
node scripts/matrix-test/client.mjs --accounts
node scripts/matrix-test/client.mjs
node scripts/matrix-test/client.mjs --features
node scripts/matrix-test/oauth.mjs
node scripts/matrix-test/background.mjs
node scripts/matrix-test/attachments.mjs
```

`native.mjs` 在临时目录复制程序并嵌入最小测试页，检查单个标签页、无痕隔离、X-Ray 排除、OSCrypt、草稿消费、外链、页面跳转限制和关闭后重开。它不需要 Dendrite。原有 Release 资源包保持不变。

`native-microphone.mjs` 使用 Release 登录页、虚拟音频源和浏览器自己的权限提示，检查拒绝会被记住，以及仅允许一次时的录音回放。无头模式会拒绝所有权限提示，因此会在独立的 Windows 桌面上打开真实窗口。不会使用真实麦克风。

`client.mjs` 用临时浏览器配置启动 Release，在标签页中登录、转发文字、分享网页、检查草稿、单个标签页和主题跟随，随后和本机第二个 SDK 设备进行加密对话，重启浏览器检查历史解密并退出登录。截图保存在 `.matrix-test/captures`。测试账号没有建立密钥备份，查询 `room_keys/version` 返回 404 属于预期。多次运行时，新设备可能没有之前其他测试设备的历史密钥。需要全新会话时重新启动测试服务器。

`--accounts` 检查双账号添加、相同房间的草稿隔离、切换账号取消转发、全局搜索定位、合并列表开关、两次重启和单独退出。`--features` 发送测试消息并由另一账户核对服务器事件，检查编辑、收藏、跨房间搜索、文件库、撤回与收藏隐私。两种模式请分别执行。测试会修改本机演示数据。

`oauth.mjs` 在 Dendrite 前启动一个只监听本机的 OAuth 服务器，按 matrix.org 的规则检查客户端登记和 PKCE。访问令牌 4 秒到期，更新令牌只能使用一次。脚本检查拒绝授权、伪造和过期的回调、到期后的消息与附件、重启恢复、添加第二个账户后回到 Matrix，以及退出时撤销令牌。本机 80 端口空闲时还会确认回调没有发出网络请求。

`background.mjs` 在独立的 Windows 桌面上打开真实窗口，检查 Matrix 和专注计时在关闭标签页与所有窗口后继续运行、重新打开时保留原页面和草稿、标签页打开别的网页后重新启动、共用开关关闭后停止，以及暂停计时、退出账户或退出浏览器后进程正常结束。它还核对两个浏览器配置和后台扩展始终只产生一个托盘图标，以及提示中的未读数和点击图标的结果。

`background.mjs` 和 `native-microphone.mjs` 由 `desktop.mjs` 转到自己的桌面上运行，窗口和托盘图标不会出现在当前屏幕。`desktop.ps1` 在那里代替任务栏接收并记录图标。右键菜单需要前台权限，在独立桌面上无法打开，请手动检查。Windows 默认不让应用容器写入新建的桌面，而 Chromium 的网络进程沙箱就是应用容器，所以 `desktop.ps1` 让这个桌面沿用正常桌面的权限。

`attachments.mjs` 粘贴真实的图片和文件，检查暂存、按顺序发送、上传失败后退回输入框、缩略图、放大查看，以及文本、表格、PDF、音频和视频在聊天内展开后不会被新消息打断。

### 直接验收安装包

完成非 Official 的 `mini_installer` 构建后，在项目根目录执行下列命令。需要 Python 3.11+ 和 Chromium 源码中的 Windows x64 版 7-Zip。

```powershell
python scripts/matrix-test/verify-installer.py --client
```

脚本在临时目录解出安装包，核对内层归档、浏览器、Mihomo、界面和许可证，随后使用解出的 `Chrome-bin/chrome.exe` 运行 `client.mjs` 的三组测试、`oauth.mjs`、`background.mjs` 和 `attachments.mjs`。请使用新启动的 `serve.mjs`，且不要事先运行其他会发送消息的测试。省略 `--client` 时只校验文件。整个过程不会安装浏览器。

### 语音、设备验证和备份

以下两项测试通过 Vite 加载源模块，使用 Playwright 的独立浏览器环境，每项建议使用新启动的测试服务器。备份测试每次需要全新数据。

```powershell
node scripts/matrix-test/voice-smoke.mjs
node scripts/matrix-test/trust.mjs
```

语音测试覆盖录音、试听、取消、重试、加密传输、接收端播放及不合规音频拦截。设备测试覆盖首次创建身份和备份、另一台设备恢复旧消息、表情验证、首次备份中断与最后一次密钥写入失败后的补存。恢复密钥只在临时测试环境使用。

## 用浏览器实测

1. 用独立临时浏览器配置打开 `mdr://matrix/`。服务器填 `http://127.0.0.1:18008`，账号填 `lin`，测试密码为 `Mdr_Demo_2026!`。仅用于本机虚构账号，请勿放入真实凭据或私密内容。
2. 检查八个预置会话，打开「白昼设计室」检查文字和表情反应。可测试搜索、切换会话、草稿、已读及回复。
3. 执行 `node scripts/matrix-test/encrypted.mjs --peer`，等到 `Ready` 出现后，用浏览器在「棱镜 · 加密讨论」中发送一条新文字。另一个客户端将在解密成功时回复「收到，我这边能正常解密。🔐」。脚本发出回复后退出，五分钟内没有收到消息也会退出。务必在浏览器确认回复内容。
4. 保持同一个服务进程运行，重启浏览器并复用刚才的临时配置，检查登录状态和密文历史能否恢复。

测试结束后退出客户端并在服务终端按 Ctrl+C。服务端的 SQLite 数据库、临时密钥与日志保存在各次运行的 `.matrix-server/run-*` 目录，均可在退出后清理，不要发布。重启服务器会换一套数据库和密钥，需要全新的浏览器测试配置。

## 可选的真实桥接管理房间

在另一个终端中使用 Go 1.26 和 64 位 MinGW GCC 构建应用服务。下面以端口 18009 为例，保留 18008 上的独立测试环境。

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts/matrix-test/build.ps1 -Bridge
$env:MDR_MATRIX_TEST_PORT = '18009'
node scripts/matrix-test/serve.mjs --bridge
```

脚本启动独立的 Dendrite v0.15.2 和官方 mautrix-whatsapp v0.2612.0。机器人只监听本机 29318 端口。脚本以 `lin` 的身份邀请机器人，核对欢迎语中的管理房间标记，发送 `help` 并检查回复。成功后使用一份独立的浏览器测试配置登录 `http://127.0.0.1:18009` 的 `lin`，即可查看 `@whatsappbot:127.0.0.1:18009` 的真实管理对话。

桥仅授权测试账号执行命令，未授权登录 WhatsApp，关闭了远程配置 API 和统计。不要在此环境输入第三方凭据。Dendrite 声明支持的 Matrix 版本低于当前桥的要求，脚本仅为本机测试使用上游的 `--ignore-unsupported-server` 兼容选项。以上检查只覆盖应用服务注册、管理对话和命令回复，不覆盖外部账号登录、跨网收发或生产部署兼容性。

## 可选的网络标记和过滤测试

如需同时预置 `portaltest` 和 `portalpeer` 两个隔离测试账号，启动 `serve.mjs` 时加 `--portals`，可与 `--bridge` 一起使用。等到服务就绪后在另一个终端用 Node.js 22.18+ 执行下列命令。端口需与服务一致。

```powershell
$env:MDR_MATRIX_TEST_PORT = '18009'
node scripts/matrix-test/portals.mjs
```

测试脚本在十个本地 Matrix 房间中模拟 `m.bridge` 和 `uk.half-shot.bridge` 协议标签。它直接调用客户端的房间与消息处理、网络识别和过滤代码，检查每个房间的双向 Matrix 消息、网络别名及排除条件。可以再用 `portaltest` 和同一测试密码查看界面。十种协议标签都是测试数据，没有连接相应外部网络。

若服务用 `node scripts/matrix-test/serve.mjs --bridge --portals` 启动，跑完上述脚本后还可以在同一测试终端运行以下检查。

```powershell
$env:MDR_MATRIX_TEST_PORT = '18009'
node scripts/matrix-test/client.mjs --portals
node scripts/matrix-test/client.mjs --bridge
```

第一条客户端命令检查十个本机模拟房间的网络筛选器。第二条命令通过界面查找 WhatsApp 网桥机器人，进入已经有 `help` 回复的管理对话。实际部署使用[可选网桥套件](../../deploy/matrix-bridges/README.md)，不使用这里的演示账号和服务。
