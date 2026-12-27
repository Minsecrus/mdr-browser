# 在 Windows 上恢复 Chromium 源码

Git 中的 `chromium/src/` 只保存 [清单](../scripts/chromium-overlay.txt) 列出的 MDR 定制文件和 Chromium 许可证。完整上游源码从固定版本的官方压缩包恢复。工具链、下载缓存、浏览器用户数据和 `out/` 构建产物留在本地。

**新克隆先执行恢复脚本。** 缺少解包标记时，`prepare-chromium-from-tarball.py` 会直接解包到 `chromium/src/`，可能覆盖定制文件。`sync-chromium.ps1` 会在该目录操作上游 Git 并强制检出，也不适用于此流程。

## 首次恢复

在 Windows x64 上准备 Python 3.11 或更高版本、`tar.exe` 和用于下载的 `curl.exe`。建议把仓库克隆到较短的本地路径，预留下载分片、压缩包、完整源码和后续构建所需的磁盘空间。在仓库根目录打开 PowerShell，恢复期间暂停编辑 `chromium/src/`，关闭占用该目录的程序。

```powershell
python scripts/restore-chromium-overlay.py --download
if ($LASTEXITCODE -ne 0) { throw "Chromium 源码恢复失败" }
```

`--download` 仅在缺少压缩包时调用 [分片下载脚本](../fetch-resumable.py)。如果已有官方原包，把它放到 `downloads/chromium-160.0.8195.19.tar.xz`，也可以用下面的离线流程。第一步只读检查清单和压缩包，第二步执行恢复。

```powershell
python scripts/restore-chromium-overlay.py --check
if ($LASTEXITCODE -ne 0) { throw "请检查定制文件和压缩包" }
python scripts/restore-chromium-overlay.py
if ($LASTEXITCODE -ne 0) { throw "Chromium 源码恢复失败" }
```

脚本核对文件长度 `4819274836` 字节和 [官方 SHA-256](https://commondatastorage.googleapis.com/chromium-browser-official/chromium-160.0.8195.19.tar.xz.hashes) 值 `243a744c8bc415360efcb3ff19e3bd22bba32bf49d2ab4b837a685b751fff69a`。校验失败时保留现有文件，请先移开错误的压缩包再重新下载。

## 保护已有工作和处理中断

- 已有 `chromium/src/DEPS` 和内容正确的 `.mdr_tarball_160.0.8195.19_ok` 时，脚本直接退出，连 `--download` 和 `--check` 也会跳过。此判断只识别已解包的目录，无法验证整个源码树的完整性。
- 标记不全、清单中有文件缺失、出现额外文件或目录、遇到链接或 Windows 重解析点时，脚本停止。保留有疑问的工作目录，在另一个干净克隆中恢复。
- 脚本在同盘的 `chromium/.mdr-restore-*` 中解包，核对上游版本和 `DEPS` 后按清单复制本地文件，并复核文件内容。清单里的未提交编辑也会保留。上游版本为 `160.0.8195.19`，重放后的 `chrome/VERSION` 使用 MDR 自己的版本号。
- 切换前脚本再次核对清单和原文件，把原目录重命名为 `chromium/.mdr-overlay-backup-*`，再将临时目录改名为 `src`。第二步失败时会尝试回滚。如果意外中断后 `src` 缺失，先核对日志中的备份名和备份内容，把对应的备份目录改名回 `src` 后重试。若 `src` 仍存在，保留它并先检查其内容。确认恢复和本地改动无误后，再自行清理不再需要的临时目录和备份。

## 准备 Windows 构建工具

源码恢复成功后，将 Chromium 的 `depot_tools` 放在仓库根目录。若已有该目录，保留本机安装。下列命令用于没有安装副本的新克隆，固定到本项目开发环境使用的工具版本。

```powershell
git clone https://chromium.googlesource.com/chromium/tools/depot_tools.git depot_tools
if ($LASTEXITCODE -ne 0) { throw "depot_tools 下载失败" }
git -C depot_tools checkout --detach 6cd960f098bf518beda9848c4fc0b75ca5124f82
if ($LASTEXITCODE -ne 0) { throw "depot_tools 版本切换失败" }
```

检查 [env.ps1](../env.ps1) 和 [prepare-chromium-from-tarball.py](../prepare-chromium-from-tarball.py) 中的本地路径。当前分别使用 Visual Studio 2026 的 `D:\Software\VS\1` 和 Windows SDK 的 `D:\Windows Kits\10`。请按实际安装位置调整两处，确认已安装 MSVC、Windows SDK 10.0.28000.0 和 Debugging Tools for Windows。

```powershell
. .\env.ps1
python prepare-chromium-from-tarball.py
if ($LASTEXITCODE -ne 0) { throw "Windows 工具链准备失败" }
```

准备脚本会识别恢复标记并跳过源码解包，随后下载 GCS 和 CIPD 依赖、准备 `rc.exe` 并检查本机工具链。需要打包内置 Mihomo 时，还需按 [资源准备脚本](../scripts/stage-mihomo-core.mjs) 的要求把 `mihomo.exe`、`wintun.dll`、`geoip.metadb`、`geosite.dat` 放进 `downloads/mihomo/`。

## 维护清单

新增或移除定制文件时同步更新 `scripts/chromium-overlay.txt`。使用 UTF-8，每行一个以 `chromium/src/` 开头的仓库相对路径，分隔符使用正斜杠。仅逐个跟踪需要重放的文件，避免批量添加整个上游目录。移除清单中的上游文件后，下次干净恢复会保留上游原版。升级上游时同时更新两个 Python 脚本中的版本、标记和压缩包信息，重新核对清单并在独立克隆中测试。
