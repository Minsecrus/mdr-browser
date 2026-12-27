# MDR-Browser Chromium Windows 构建环境初始化脚本
# 用法（在 PowerShell 中 dot-source）：
#   . d:\Projects\mdr-browser\env.ps1

$script:MdrRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$script:DepotTools = Join-Path $script:MdrRoot "depot_tools"

# 1. 将 depot_tools 放在 PATH 最前面（优先于系统 Python / Strawberry ninja）
if ($env:PATH -notlike "$($script:DepotTools);*") {
    $env:PATH = "$($script:DepotTools);$env:PATH"
}

# 2. 指定本地 Visual Studio 2026 与 Windows SDK 路径（适配本机非默认安装目录）
$env:DEPOT_TOOLS_WIN_TOOLCHAIN = "0"
$env:GYP_MSVS_VERSION = "2026"
$env:vs2026_install = "D:\Software\VS\1"
$env:GYP_MSVS_OVERRIDE_PATH = "D:\Software\VS\1"
$env:WINDOWSSDKDIR = "D:\Windows Kits\10"

# 3. 固定版本自用，避免 depot_tools 每次静默自动升级导致意外兼容问题
#    需要手动更新 depot_tools 时可临时设为 1 或在 depot_tools 内 git pull
$env:DEPOT_TOOLS_UPDATE = "0"

# 4. 代理说明：实测不设 HTTP_PROXY（走系统当前直连/TUN 路由）比 127.0.0.1:7890 HTTP 代理快 10 倍以上，
#    因此默认保持 HTTP_PROXY / HTTPS_PROXY 为空。如后续更换为高速 HTTP 代理端口，再取消注释手动指定：
# $env:HTTP_PROXY  = "http://127.0.0.1:7890"
# $env:HTTPS_PROXY = "http://127.0.0.1:7890"
# $env:NO_PROXY    = "localhost,127.0.0.1"

# 5. 快速自检输出
$hasSdk28000 = Test-Path (Join-Path $env:WINDOWSSDKDIR "Include\10.0.28000.0")
$hasDbgHelp  = Test-Path (Join-Path $env:WINDOWSSDKDIR "Debuggers\x64\dbghelp.dll")
$hasVS       = Test-Path (Join-Path $env:vs2026_install "VC\Tools\MSVC")

Write-Host "[mdr-browser] 构建环境已激活:" -ForegroundColor Cyan
Write-Host ("  depot_tools : {0}" -f $script:DepotTools)
Write-Host ("  VS 2026     : {0} ({1})" -f $env:vs2026_install, $(if ($hasVS) { "OK" } else { "MISSING" }))
Write-Host ("  WinSDK Root : {0}" -f $env:WINDOWSSDKDIR)
Write-Host ("  SDK 28000   : {0}" -f $(if ($hasSdk28000) { "OK (10.0.28000.0)" } else { "MISSING - 需安装 Windows 11 SDK 10.0.28000" }))
Write-Host ("  dbghelp.dll : {0}" -f $(if ($hasDbgHelp) { "OK" } else { "MISSING - 需勾选 Debugging Tools for Windows" }))
if ($env:HTTP_PROXY) {
    Write-Host ("  Proxy       : {0}" -f $env:HTTP_PROXY)
}
