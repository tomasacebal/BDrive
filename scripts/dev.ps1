#requires -Version 5.1
# Runs BDrive from source on Windows with a development build.
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Push-Location $repo
try {
    if (-not (Get-Command blood -ErrorAction SilentlyContinue)) {
        $candidate = Join-Path $env:LOCALAPPDATA 'Programs\Blood\bin'
        if (Test-Path (Join-Path $candidate 'blood.exe')) { $env:PATH = "$candidate;$env:PATH" }
        else { throw 'blood was not found on PATH.' }
    }
    if (-not $env:BLOOD_CC) {
        $llvm = Join-Path $env:LOCALAPPDATA 'Programs\LLVM-21.1.8\bin\clang.exe'
        if (Test-Path $llvm) { $env:BLOOD_CC = $llvm }
    }
    if (-not $env:BLOOD_STD_STORE) {
        $localStore = Join-Path $repo '.blood-stdstore\store'
        if (Test-Path (Join-Path $localStore 'sysroot.k2')) { $env:BLOOD_STD_STORE = $localStore }
    }
    if (-not $env:BDRIVE_PORT) { $env:BDRIVE_PORT = '8080' }
    blood run bdrive.main
} finally {
    Pop-Location
}
