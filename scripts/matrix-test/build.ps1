# Build the optional local test server only. Nothing is installed system-wide.
param([switch]$Bridge)
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\.matrix-server'))
New-Item -ItemType Directory -Force -Path $root | Out-Null
$exclude = Join-Path $root '.gitignore'
if (!(Test-Path -LiteralPath $exclude)) {
    [IO.File]::WriteAllText($exclude, "*`n")
}
$original = @{}
foreach ($name in @('GOMODCACHE','GOCACHE','GOBIN','CGO_ENABLED','GOTOOLCHAIN','GOEXPERIMENT')) {
    $original[$name] = [Environment]::GetEnvironmentVariable($name)
}
Push-Location $root
try {
    $env:GOMODCACHE = Join-Path $root 'gomod'
    $env:GOCACHE = Join-Path $root 'cache'
    $env:GOBIN = Join-Path $root 'bin'
    $env:CGO_ENABLED = '0'
    $module = go mod download -json github.com/element-hq/dendrite@v0.15.2 | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or !$module.Dir -or $module.Sum -ne 'h1:lfb7LC5k/YE0EQbRioro/HQMsjoMbfl1KYEtgH3aaIE=') {
        throw 'Could not fetch the pinned Dendrite source'
    }
    Set-Location -LiteralPath $module.Dir
    go install -p 5 ./cmd/dendrite ./cmd/generate-keys ./cmd/generate-config ./cmd/create-account
    if ($LASTEXITCODE -ne 0) { throw 'Dendrite build failed' }
    if ($Bridge) {
        Set-Location -LiteralPath $root
        $env:GOTOOLCHAIN = 'local'
        $env:GOEXPERIMENT = 'jsonv2'
        $env:CGO_ENABLED = '1'
        $bridgeModule = go mod download -json go.mau.fi/mautrix-whatsapp@v0.2612.0 | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0 -or !$bridgeModule.Dir -or $bridgeModule.Sum -ne 'h1:G46WhF1ICzq8oJUD8qt8DSNAQdCOGZJb///+ydB5BzI=') {
            throw 'Could not fetch the pinned mautrix-whatsapp source'
        }
        Set-Location -LiteralPath $bridgeModule.Dir
        go install -p 4 -tags goolm ./cmd/mautrix-whatsapp
        if ($LASTEXITCODE -ne 0) { throw 'Bridge build failed' }
    }
} finally {
    Pop-Location
    foreach ($name in $original.Keys) {
        [Environment]::SetEnvironmentVariable($name, $original[$name])
    }
}
