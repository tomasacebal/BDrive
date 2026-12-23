#requires -Version 5.1
<#
.SYNOPSIS
  Packages BDrive release artifacts under dist\release\v<version>.
.DESCRIPTION
  Creates the Windows x86-64 binary bundle, a web-assets bundle and SHA256SUMS.txt.
  Run scripts\build.ps1 first so build\bdrive.exe exists.
#>
param(
    [string]$Version = "0.1.0",
    [string]$Binary = "",
    [string]$OutDir = ""
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Push-Location $repo
try {
    if (-not $Binary) { $Binary = Join-Path $repo 'build\bdrive.exe' }
    if (-not $OutDir) { $OutDir = Join-Path $repo "dist\release\v$Version" }
    if (-not (Test-Path $Binary)) { throw "Built binary not found: $Binary. Run scripts\build.ps1 first." }
    if (-not (Test-Path (Join-Path $repo 'web\index.html'))) { throw 'web\index.html not found.' }

    if (Test-Path $OutDir) { Remove-Item -Recurse -Force $OutDir }
    $stage = Join-Path $OutDir 'stage'
    $appStage = Join-Path $stage "bdrive-$Version-windows-x86_64"
    $webStage = Join-Path $stage "bdrive-$Version-web"
    New-Item -ItemType Directory -Force $appStage | Out-Null
    New-Item -ItemType Directory -Force (Join-Path $webStage 'web') | Out-Null

    Copy-Item $Binary (Join-Path $appStage 'bdrive.exe')
    foreach ($dir in @('web', 'deploy', 'docs', 'third_party')) {
        Copy-Item (Join-Path $repo $dir) (Join-Path $appStage $dir) -Recurse
    }
    foreach ($file in @('README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'THIRD_PARTY_NOTICES.md', 'Dockerfile', 'docker-compose.yml', 'package.blood', 'package.lock')) {
        Copy-Item (Join-Path $repo $file) (Join-Path $appStage $file)
    }
    Copy-Item (Join-Path $repo 'web\*') (Join-Path $webStage 'web') -Recurse

    $appZip = Join-Path $OutDir "bdrive-$Version-windows-x86_64.zip"
    $webZip = Join-Path $OutDir "bdrive-$Version-web.zip"
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [System.IO.Compression.ZipFile]::CreateFromDirectory($appStage, $appZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)
    [System.IO.Compression.ZipFile]::CreateFromDirectory($webStage, $webZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

    $sums = @()
    foreach ($file in @($appZip, $webZip)) {
        $hash = (Get-FileHash -Algorithm SHA256 -Path $file).Hash.ToLowerInvariant()
        $sums += "$hash  $(Split-Path -Leaf $file)"
    }
    $sumsPath = Join-Path $OutDir 'SHA256SUMS.txt'
    [System.IO.File]::WriteAllLines($sumsPath, $sums, (New-Object System.Text.UTF8Encoding($false)))
    Remove-Item -Recurse -Force $stage

    Write-Host "Created release artifacts in $OutDir"
    foreach ($file in @($appZip, $webZip, $sumsPath)) {
        $item = Get-Item $file
        Write-Host ("  {0} ({1:N0} bytes)" -f $item.FullName, $item.Length)
    }
} finally {
    Pop-Location
}
