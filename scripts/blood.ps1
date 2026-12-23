#requires -Version 5.1
<#
.SYNOPSIS
  Runs Blood on Windows with package hashes adjusted for the local platform.
.DESCRIPTION
  Blood 0.0.19 includes POSIX executable bits in package tree hashes, so the
  canonical package.lock hashes (computed on Linux) differ on Windows for the
  packages that contain executable scripts. This wrapper temporarily substitutes
  the Windows hashes while Blood runs, then restores package.lock unchanged.
  Use it for every Blood command on Windows: .\scripts\blood.ps1 test
#>
param(
    [Parameter(ValueFromRemainingArguments = $true)]
    [string[]]$BloodArgs
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Push-Location $repo
$lockPath = Join-Path $repo 'package.lock'
$originalLock = $null
$swappedLock = $false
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

    if ($IsWindows -or $env:OS -eq 'Windows_NT') {
        $originalBytes = [IO.File]::ReadAllBytes($lockPath)
        $originalLock = [Text.Encoding]::UTF8.GetString($originalBytes)
        $adjusted = $originalLock
        $replacements = @{
            '4f8d49e138781d56a61c6bc8e8cb867a8845fe0a57c2ec169cd82258ec859717' = 'cffe146d78083d6219719cc8c11d5d3c8d4c8c07ca3734d994e1ffbafe092e02'
            '8f73bd1771349e39af4cb4807d2ff1376a2ec146453d9ec428ac1d9b2aa48604' = 'ccc95c3fbe1ae41845434b58f5769eb43d2fc5a40068cf30313259905f2c8458'
        }
        foreach ($entry in $replacements.GetEnumerator()) {
            if ($adjusted.Contains($entry.Key)) {
                $adjusted = $adjusted.Replace($entry.Key, $entry.Value)
            }
        }
        if ($adjusted -ne $originalLock) {
            [IO.File]::WriteAllText($lockPath, $adjusted, (New-Object Text.UTF8Encoding($false)))
            $swappedLock = $true
        }
    }

    & blood @BloodArgs
    $code = $LASTEXITCODE
} finally {
    if ($swappedLock) {
        $utf8 = New-Object Text.UTF8Encoding($false)
        [IO.File]::WriteAllText($lockPath, $originalLock, $utf8)
    }
    Pop-Location
}
exit $code
