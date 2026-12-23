#requires -Version 5.1
<#
.SYNOPSIS
  Builds the BDrive native executable with Blood on Windows.
.DESCRIPTION
  Requires Blood 0.0.19+, Clang 16+ and the Visual Studio C++ build tools.
  Set BLOOD_CC to clang.exe when it is not on PATH. Set BLOOD_STD_STORE when using
  a custom precompiled standard-library store. Uses scripts\blood.ps1 so the
  package.lock hashes match this platform.
#>
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Push-Location $repo
try {
    $blood = Join-Path $PSScriptRoot 'blood.ps1'
    & $blood pkg fetch
    if ($LASTEXITCODE -ne 0) { throw 'blood pkg fetch failed' }
    New-Item -ItemType Directory -Force build | Out-Null
    & $blood build bdrive.main --release -o build/bdrive.exe
    if ($LASTEXITCODE -ne 0) { throw 'blood build failed' }
    Write-Host 'Built build\bdrive.exe'
} finally {
    Pop-Location
}
