# MDR-Browser: 一键编译 Chromium 160 Release / Official (chrome.exe / mini_installer) + 打包 mdr_assets.zip + 内置 Mihomo
# 用法：
#   日常开发 (out/Release):   powershell -ExecutionPolicy Bypass -File d:\Projects\mdr-browser\build-chrome.ps1 [-Jobs 15] [-Target chrome|mini_installer] [-SkipUi] [-BumpPatch]
#   正式发版 (out/Official):  powershell -ExecutionPolicy Bypass -File d:\Projects\mdr-browser\build-chrome.ps1 -Official [-Jobs 15] [-Target chrome|mini_installer] [-SkipUi] [-BumpPatch]
#   仅生成 GN 工程:           powershell -ExecutionPolicy Bypass -File d:\Projects\mdr-browser\build-chrome.ps1 -Official -GenOnly

param(
    [int]$Jobs = 15,
    [string]$Target = 'chrome',
    [switch]$Official,
    [string]$OutDir = '',
    [switch]$SkipUi,
    [switch]$BumpPatch,
    [switch]$GenOnly
)

$ErrorActionPreference = 'Continue'
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
$SrcDir = Join-Path $Root 'chromium\src'
$UiDir = Join-Path $Root 'mdr-ui'
$Ninja = Join-Path $SrcDir 'third_party\ninja\ninja.exe'
$GnBat = Join-Path $Root 'depot_tools\gn.bat'
$VersionFile = Join-Path $SrcDir 'chrome\VERSION'

if ([string]::IsNullOrWhiteSpace($OutDir)) {
    $OutDirRel = if ($Official) { 'out/Official' } else { 'out/Release' }
} else {
    $norm = $OutDir.Replace('\', '/').TrimEnd('/')
    $OutDirRel = if ($norm -match '^[A-Za-z]:/' -or $norm -match '^out/') { $norm } elseif ($norm -notmatch '/') { "out/$norm" } else { $norm }
}
$OutDirAbs = if ([System.IO.Path]::IsPathRooted($OutDirRel)) { $OutDirRel } else { Join-Path $SrcDir ($OutDirRel.Replace('/', '\')) }
$IsOfficialProfile = $Official -or ($OutDirRel -match '(^|/)Official$')
$BuildMode = if ($IsOfficialProfile) { 'Official' } else { 'Release' }
$AssetsZip = Join-Path $OutDirAbs 'mdr_assets.zip'
$MihomoDir = Join-Path $OutDirAbs 'mihomo'

function Read-ChromeVersion([string]$Path) {
    $map = @{}
    foreach ($line in (Get-Content -Path $Path)) {
        if ($line -match '^\s*(MAJOR|MINOR|BUILD|PATCH)\s*=\s*(\d+)\s*$') {
            $map[$Matches[1]] = [int]$Matches[2]
        }
    }
    return $map
}

$Ver = Read-ChromeVersion $VersionFile
if ($BumpPatch) {
    $oldVer = "$($Ver.MAJOR).$($Ver.MINOR).$($Ver.BUILD).$($Ver.PATCH)"
    $Ver.PATCH = $Ver.PATCH + 1
    $newVer = "$($Ver.MAJOR).$($Ver.MINOR).$($Ver.BUILD).$($Ver.PATCH)"
    $verContent = "MAJOR=$($Ver.MAJOR)`nMINOR=$($Ver.MINOR)`nBUILD=$($Ver.BUILD)`nPATCH=$($Ver.PATCH)`n"
    [System.IO.File]::WriteAllText($VersionFile, $verContent, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host "`n[$(Get-Date -Format 'HH:mm:ss')] Bumped chrome/VERSION PATCH: $oldVer -> $newVer" -ForegroundColor Yellow
}
$VersionStr = "$($Ver.MAJOR).$($Ver.MINOR).$($Ver.BUILD).$($Ver.PATCH)"
Write-Host "[mdr-browser] Mode: $BuildMode | OutDir: $OutDirRel | Target Version: $VersionStr" -ForegroundColor Cyan

. (Join-Path $Root 'env.ps1')

# Ensure out/<dir>/args.gn exists (seed from template on first run)
$ArgsGnPath = Join-Path $OutDirAbs 'args.gn'
if (-not (Test-Path $ArgsGnPath)) {
    $TemplatePath = if ($IsOfficialProfile) { Join-Path $Root 'args.official.gn.template' } else { Join-Path $Root 'args.gn.template' }
    if (-not (Test-Path $TemplatePath)) {
        Write-Host "[FAILED] Missing args.gn template: $TemplatePath" -ForegroundColor Red
        exit 1
    }
    New-Item -ItemType Directory -Force -Path $OutDirAbs | Out-Null
    Copy-Item -Path $TemplatePath -Destination $ArgsGnPath -Force
    Write-Host "[mdr-browser] Initialized $ArgsGnPath from $TemplatePath" -ForegroundColor Yellow
}

# Ensure official win64 PGO profile is present when args.gn enables PGO
$argsText = Get-Content -Path $ArgsGnPath -Raw
$pgoDisabled = ($argsText -match '(?m)^\s*chrome_pgo_phase\s*=\s*0\b')
$pgoExplicit = ($argsText -match '(?m)^\s*chrome_pgo_phase\s*=\s*2\b')
$officialEnabled = ($argsText -match '(?m)^\s*is_official_build\s*=\s*true\b')
if ($pgoExplicit -or ($officialEnabled -and -not $pgoDisabled)) {
    $pgoTxtPath = Join-Path $SrcDir 'chrome\build\win64.pgo.txt'
    if (Test-Path $pgoTxtPath) {
        $pgoName = (Get-Content -Path $pgoTxtPath -Raw).Trim()
        $pgoDir = Join-Path $SrcDir 'chrome\build\pgo_profiles'
        $pgoFile = Join-Path $pgoDir $pgoName
        if (-not (Test-Path $pgoFile)) {
            Write-Host "`n[$(Get-Date -Format 'HH:mm:ss')] Downloading Chromium win64 PGO profile: $pgoName ..." -ForegroundColor Cyan
            New-Item -ItemType Directory -Force -Path $pgoDir | Out-Null
            $pgoTmp = "$pgoFile.tmp"
            $pgoUrl = "https://storage.googleapis.com/chromium-optimization-profiles/pgo_profiles/$pgoName"
            & curl.exe -fSL --retry 3 -o $pgoTmp $pgoUrl
            if ($LASTEXITCODE -ne 0) {
                Remove-Item -Force $pgoTmp -ErrorAction SilentlyContinue
                Write-Host "[FAILED] Failed to download PGO profile from $pgoUrl (or set chrome_pgo_phase = 0 in $ArgsGnPath)." -ForegroundColor Red
                exit $LASTEXITCODE
            }
            Move-Item -Force $pgoTmp $pgoFile
        }
    }
}

# Run `gn gen` automatically on first build of this out dir (or when -GenOnly is passed)
$BuildNinjaPath = Join-Path $OutDirAbs 'build.ninja'
if ($GenOnly -or -not (Test-Path $BuildNinjaPath)) {
    Write-Host "`n[$(Get-Date -Format 'HH:mm:ss')] Running gn gen $OutDirRel ..." -ForegroundColor Cyan
    Push-Location $SrcDir
    try {
        & $GnBat gen $OutDirRel
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[FAILED] gn gen $OutDirRel exited with code $LASTEXITCODE" -ForegroundColor Red
            exit $LASTEXITCODE
        }
    } finally {
        Pop-Location
    }
    if ($GenOnly) {
        Write-Host "`n[SUCCESS] gn gen completed for $OutDirRel" -ForegroundColor Green
        exit 0
    }
}

if (($Target -eq 'chrome' -or $Target -eq 'mini_installer') -and -not $SkipUi) {
    Write-Host "`n[$(Get-Date -Format 'HH:mm:ss')] Building mdr-ui & packing $OutDirRel/mdr_assets.zip ..." -ForegroundColor Cyan
    Push-Location $UiDir
    try {
        & npm.cmd run build
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[FAILED] mdr-ui npm run build exited with code $LASTEXITCODE" -ForegroundColor Red
            exit $LASTEXITCODE
        }
        & node ..\scripts\build-page-agent.mjs
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[FAILED] build-page-agent.mjs exited with code $LASTEXITCODE" -ForegroundColor Red
            exit $LASTEXITCODE
        }
        & node ..\scripts\pack-mdr-assets.mjs --skip-build --out $AssetsZip
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[FAILED] pack-mdr-assets.mjs exited with code $LASTEXITCODE" -ForegroundColor Red
            exit $LASTEXITCODE
        }
    } finally {
        Pop-Location
    }
}

if ($Target -eq 'chrome' -or $Target -eq 'mini_installer') {
    Write-Host "`n[$(Get-Date -Format 'HH:mm:ss')] Staging built-in Mihomo core & Wintun into $OutDirRel/mihomo ..." -ForegroundColor Cyan
    & node (Join-Path $Root 'scripts\stage-mihomo-core.mjs') --out-dir $MihomoDir
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[FAILED] stage-mihomo-core.mjs exited with code $LASTEXITCODE" -ForegroundColor Red
        exit $LASTEXITCODE
    }
}

if ($Target -eq 'mini_installer') {
    $assetsCheck = $AssetsZip
    if (-not (Test-Path $assetsCheck)) {
        Write-Host "[FAILED] $assetsCheck is missing; run without -SkipUi or pack mdr_assets.zip first." -ForegroundColor Red
        exit 1
    }
    $mihomoCheck = Join-Path $MihomoDir 'mihomo.exe'
    if (-not (Test-Path $mihomoCheck)) {
        Write-Host "[FAILED] $mihomoCheck is missing; stage Mihomo core first." -ForegroundColor Red
        exit 1
    }
    # Force mini_installer_archive to repack whenever mdr_assets.zip or mihomo binaries are newer than chrome.7z.
    $archive7z = Join-Path $OutDirAbs 'chrome.7z'
    if (Test-Path $archive7z) {
        $arcTime = (Get-Item $archive7z).LastWriteTimeUtc
        $assetsTime = (Get-Item $assetsCheck).LastWriteTimeUtc
        $mihomoTime = (Get-Item $mihomoCheck).LastWriteTimeUtc
        if ($assetsTime -gt $arcTime -or $mihomoTime -gt $arcTime) {
            Remove-Item -Path $archive7z -Force -ErrorAction SilentlyContinue
        }
    }
}

Write-Host "`n[$(Get-Date -Format 'HH:mm:ss')] Starting Ninja build: dir='$OutDirRel', target='$Target', -j $Jobs ..." -ForegroundColor Green
$sw = [System.Diagnostics.Stopwatch]::StartNew()
Push-Location $SrcDir
try {
    & $Ninja -C $OutDirRel -j $Jobs $Target
    $code = $LASTEXITCODE
} finally {
    Pop-Location
}
$sw.Stop()

if ($code -eq 0) {
    Write-Host ("`n[SUCCESS] Build '$Target' ($OutDirRel) finished in " + $sw.Elapsed.ToString('hh\:mm\:ss')) -ForegroundColor Green
    $exe = Join-Path $OutDirAbs 'chrome.exe'
    $assets = $AssetsZip
    $installer = Join-Path $OutDirAbs 'mini_installer.exe'
    if ($Target -eq 'mini_installer' -and (Test-Path $installer)) {
        $distDir = Join-Path $Root 'dist'
        New-Item -ItemType Directory -Force -Path $distDir | Out-Null
        $distSuffix = if ($IsOfficialProfile) { '-official' } else { '' }
        $distExe = Join-Path $distDir ("MDR-Browser-Setup-" + $VersionStr + "-x64" + $distSuffix + ".exe")
        Copy-Item -Path $installer -Destination $distExe -Force
        Write-Host "Installer ready: $installer" -ForegroundColor Cyan
        Write-Host "Dist setup ready: $distExe" -ForegroundColor Cyan
    }
    if (Test-Path $exe) {
        Write-Host "Executable ready: $exe" -ForegroundColor Cyan
    }
    if (Test-Path $assets) {
        Write-Host "Assets bundle ready: $assets" -ForegroundColor Cyan
    }
} else {
    Write-Host ("`n[FAILED] Ninja ($OutDirRel) exited with code $code after " + $sw.Elapsed.ToString('hh\:mm\:ss')) -ForegroundColor Red
    exit $code
}
