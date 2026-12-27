# Matrix 渲染进程回归测试

先按 [README.md](README.md) 编译并启动本机 Dendrite。服务终端出现 `Matrix ready` 后，在项目根目录的另一个 PowerShell 中执行以下命令。

```powershell
npm install --prefix .matrix-test --no-save --ignore-scripts playwright-core@1.66.1
node scripts/matrix-test/engine-smoke.mjs
```

需要 Node.js 22.13+ 和已安装依赖的 `mdr-ui`。默认使用 `chromium/src/out/Release/chrome.exe`。可用 `$env:MDR_MATRIX_TEST_BROWSER` 指定其他 Chromium 可执行文件。使用非默认测试端口时，将 `$env:MDR_MATRIX_TEST_PORT` 设置为与服务器相同的值。

测试创建两个独立、临时的无头浏览器环境，用本机虚构账号 `zoe` 和 `chen` 登录。脚本发起加密私聊、创建群聊、发送消息及附件、加载 30 条以外的历史，验证编辑、撤回、越权拒绝、失败回滚与重试。重载时还会测试旧版单设备登录格式，并用 `yue` 模拟本机密钥丢失，检查明确移除后另一个账号仍能解密。结束时退出测试房间和会话，检查加密数据库已清除。测试会修改本机演示数据，适合在独立的测试服务器上运行。

页面直接加载客户端的 `engine.ts`，通过 Vite 的临时内存凭据接口模拟重载。该测试覆盖真实的 WASM 加密、IndexedDB 和跨账号消息传输。它还用本机虚构账号模拟管理机器人，核对私密管理对话不会自动发送指令，当历史变成公开可见时会阻止发送并拒绝复用。原生窗口、OSCrypt 凭据保存和界面验收见 [README.md](README.md) 中的 `native.mjs` 和 `client.mjs`。
