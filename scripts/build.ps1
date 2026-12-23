#requires -Version 5.1
<#
.SYNOPSIS
  Builds the BDrive native executable with Blood on Windows.
.DESCRIPTION
  Requires Blood 0.0.19+, Clang 16+ and the Visual Studio C++ build tools.
  Set BLOOD_CC to clang.exe when it is not on PATH. Set BLOOD_STD_STORE when using
  a custom precompiled standard-library store.
#>
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Push-Location $repo
try {
    if (-not (Get-Command blood -ErrorAction SilentlyContinue)) {
        $candidate = Join-Path $env:LOCALAPPDATA 'Programs\Blood\bin'
        if (Test-Path (Join-Path $candidate 'blood.exe')) { $env:PATH = "$candidate;$env:PATH" }
        else { throw 'blood was not found on PATH. Install Blood 0.0.19 and try again.' }
    }
    if (-not $env:BLOOD_CC) {
        $llvm = Join-Path $env:LOCALAPPDATA 'Programs\LLVM-21.1.8\bin\clang.exe'
        if (Test-Path $llvm) { $env:BLOOD_CC = $llvm }
    }
    if (-not $env:BLOOD_STD_STORE) {
        $localStore = Join-Path $repo '.blood-stdstore\store'
        if (Test-Path (Join-Path $localStore 'sysroot.k2')) { $env:BLOOD_STD_STORE = $localStore }
    }
    New-Item -ItemType Directory -Force build | Out-Null
    blood pkg fetch
    if ($LASTEXITCODE -ne 0) { throw 'blood pkg fetch failed' }
    blood build bdrive.main --release -o build/bdrive.exe
    if ($LASTEXITCODE -ne 0) { throw 'blood build failed' }
    Write-Host 'Built build\bdrive.exe'
} finally {
    Pop-Location
}
