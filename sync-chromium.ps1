# MDR-Browser: Chromium 160.0.8195.19 官方标准拉取脚本（OpenSSL + HTTP/1.1 + 自动重试）
# 用法：powershell -ExecutionPolicy Bypass -File d:\Projects\mdr-browser\sync-chromium.ps1

$ErrorActionPreference = 'Continue'
$Tag = '160.0.8195.19'
$Branch = 'mdr-160'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$ChromiumDir = Join-Path $Root 'chromium'
$SrcDir = Join-Path $ChromiumDir 'src'

. (Join-Path $Root 'env.ps1')

function Step($msg) {
    Write-Host "`n[$(Get-Date -Format 'HH:mm:ss')] === $msg ===" -ForegroundColor Green
}

# 自动检测本地代理端口（走 127.0.0.1:7890 HTTP 代理 + OpenSSL + HTTP/1.1，避开 WinTun MTU 9000 与 Windows Schannel 断流）
$proxyArgs = @()
$inet = Get-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings" -ErrorAction SilentlyContinue
if ($inet -and $inet.ProxyEnable -eq 1 -and $inet.ProxyServer -and ($inet.ProxyServer -notmatch "=")) {
    $pUrl = if ($inet.ProxyServer -match "^https?://") { $inet.ProxyServer } else { "http://$($inet.ProxyServer)" }
    $proxyArgs = @('-c', "http.proxy=$pUrl")
    $env:HTTP_PROXY = $pUrl
    $env:HTTPS_PROXY = $pUrl
    $env:NO_PROXY = "localhost,127.0.0.1"
    Write-Host "[sync] Using HTTP proxy: $pUrl (OpenSSL + HTTP/1.1)" -ForegroundColor Cyan
}

$gitBase = @(
    '-c', 'http.sslBackend=openssl',
    '-c', 'http.version=HTTP/1.1',
    '-c', 'http.postBuffer=524288000',
    '-c', 'core.deltaBaseCacheLimit=2g',
    '-c', 'http.lowSpeedLimit=100',
    '-c', 'http.lowSpeedTime=180'
) + $proxyArgs

# Stage 1: 浅克隆固定版本 Tag 160.0.8195.19 的 chromium/src（--depth=1，无历史，约 0.8~1.2 GB 压缩包）
Step "Stage 1/3: Fetch chromium/src @ refs/tags/$Tag (depth=1, full blobs)"
New-Item -ItemType Directory -Force -Path $SrcDir | Out-Null
Push-Location $SrcDir
try {
    # 如果之前残留的是 partialClone 仓库，清理重建为标准浅克隆
    if (Test-Path (Join-Path $SrcDir '.git')) {
        $isPromisor = (git config --get remote.origin.promisor 2>$null)
        if ($isPromisor -eq 'true') {
            Write-Host "Cleaning previous partial-clone metadata..." -ForegroundColor Yellow
            Pop-Location
            cmd /c "rd /s /q `"$SrcDir`"" | Out-Null
            New-Item -ItemType Directory -Force -Path $SrcDir | Out-Null
            Push-Location $SrcDir
        }
    }

    if (-not (Test-Path (Join-Path $SrcDir '.git'))) {
        git init
        git remote add origin https://chromium.googlesource.com/chromium/src.git
    }

    $hasTag = (git tag -l $Tag)
    if (-not $hasTag) {
        for ($attempt = 1; $attempt -le 6; $attempt++) {
            Get-ChildItem (Join-Path $SrcDir '.git\objects\pack\tmp_pack_*') -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
            Write-Host "[$(Get-Date -Format 'HH:mm:ss')] Fetching refs/tags/$Tag (attempt $attempt/6)..." -ForegroundColor Cyan
            & git @gitBase fetch --depth=1 --no-tags --progress origin "refs/tags/${Tag}:refs/tags/${Tag}"
            if ($LASTEXITCODE -eq 0) { break }
            Write-Warning "git fetch attempt $attempt/6 failed (exit=$LASTEXITCODE), retrying in 8s..."
            Start-Sleep -Seconds 8
            if ($attempt -eq 6) { throw "git fetch failed after 6 attempts." }
        }
    } else {
        Write-Host "Tag $Tag already fetched locally."
    }

    $headRef = git symbolic-ref --short -q HEAD 2>$null
    if ($headRef -ne $Branch) {
        $null = git show-ref --verify --quiet "refs/heads/$Branch"; $bEx = $LASTEXITCODE
        if ($bEx -eq 0) {
            git checkout -f $Branch
        } else {
            git checkout -b $Branch "refs/tags/$Tag"
        }
        if ($LASTEXITCODE -ne 0) { throw "git checkout failed with exit code $LASTEXITCODE" }
    } else {
        Write-Host "Already on branch $Branch."
    }
} finally {
    Pop-Location
}

# Stage 2: 并发同步 DEPS 所有第三方依赖与 GCS/CIPD 工具链（--no-history）
Step "Stage 2/3: gclient sync --no-history --nohooks -j 16"
Push-Location $ChromiumDir
try {
    $env:GIT_CONFIG_COUNT = "4"
    $env:GIT_CONFIG_KEY_0 = "http.sslBackend"
    $env:GIT_CONFIG_VALUE_0 = "openssl"
    $env:GIT_CONFIG_KEY_1 = "http.version"
    $env:GIT_CONFIG_VALUE_1 = "HTTP/1.1"
    $env:GIT_CONFIG_KEY_2 = "http.lowSpeedLimit"
    $env:GIT_CONFIG_VALUE_2 = "100"
    $env:GIT_CONFIG_KEY_3 = "http.lowSpeedTime"
    $env:GIT_CONFIG_VALUE_3 = "180"

    for ($attempt = 1; $attempt -le 5; $attempt++) {
        & (Join-Path $Root 'depot_tools\gclient.bat') sync --no-history --nohooks -j 16
        if ($LASTEXITCODE -eq 0) { break }
        Write-Warning "[gclient sync] attempt $attempt/5 failed (exit=$LASTEXITCODE), resuming in 10s..."
        Start-Sleep -Seconds 10
        if ($attempt -eq 5) { throw "gclient sync failed after 5 attempts." }
    }

    # Stage 3: 执行 Windows hooks（检测 VS 2026 + SDK 28000 等）
    Step "Stage 3/3: gclient runhooks"
    & (Join-Path $Root 'depot_tools\gclient.bat') runhooks
    if ($LASTEXITCODE -ne 0) { throw "gclient runhooks failed with exit code $LASTEXITCODE" }
} finally {
    Pop-Location
}

Step "ALL DONE! Chromium $Tag is ready in $SrcDir"
