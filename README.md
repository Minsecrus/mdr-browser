# MDR Browser

面向 Windows x64 的 Chromium 定制浏览器。当前源码基于 Chromium `160.0.8195.19`，浏览器版本见 [chrome/VERSION](chromium/src/chrome/VERSION)。

- [功能清单](FEATURES.md)与[代码导览](docs/architecture-map.md)
- [内置 Matrix 使用指南](docs/matrix.md)、[自托管网桥](deploy/matrix-bridges/README.md)与[本机验收](scripts/matrix-test/README.md)
- [WebUI 与原生接口](docs/rpc-contract.md)

![Matrix 单窗口与多账户会话](docs/matrix/merged.png)

## 构建

仓库只跟踪 [Chromium 定制文件及许可清单](scripts/chromium-overlay.txt)。**新克隆先按 [Windows 源码恢复指南](docs/chromium-overlay.md) 恢复上游，准备工具链与内置 Mihomo 所需的四个文件。** 已准备好源码的开发环境可直接执行以下命令。请用 Node.js 22.18+ 和 PowerShell，在仓库根目录运行。

```powershell
npm ci --prefix mdr-ui
if ($LASTEXITCODE -ne 0) { throw "前端依赖安装失败" }
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\build-chrome.ps1 -Target mini_installer -Jobs 12
```

默认构建非 Official 的 `out/Release`，生成 `dist/MDR-Browser-Setup-<版本>-x64.exe`。仅需要开发版浏览器时使用 `-Target chrome`。单独修改前端时可以执行 `npm run pack --prefix mdr-ui`，重启开发版浏览器以加载新资源。访问 `mdr://matrix/` 打开聊天窗口。

## 源码管理

- 完整 Chromium、工具链、下载缓存、安装包、个人配置、网桥实际配置和测试服务器数据均保留在本机。
- 已跟踪的定制文件照常提交。新增 Chromium 文件时，将其相对路径加入清单，再用 `git add -f -- <文件路径>` 单独跟踪。提交前核对清单和暂存区，避免加入整个上游源码树。
- Chromium 许可见 [LICENSE](chromium/src/LICENSE)。Matrix 客户端的 Rave 改编说明和依赖许可见 [实现与许可](docs/matrix.md#实现与许可)。
