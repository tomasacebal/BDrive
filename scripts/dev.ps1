#requires -Version 5.1
# Runs BDrive from source on Windows with a development build.
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
Push-Location $repo
try {
    if (-not $env:BDRIVE_PORT) { $env:BDRIVE_PORT = '8080' }
    & (Join-Path $PSScriptRoot 'blood.ps1') run bdrive.main
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
