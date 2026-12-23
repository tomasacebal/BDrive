#!/bin/sh
# Builds the BDrive native executable with Blood on Linux/macOS.
set -eu
cd "$(dirname "$0")/.."
if ! command -v blood >/dev/null 2>&1; then
  if [ -x "$HOME/.local/blood/blood" ]; then
    PATH="$HOME/.local/blood:$PATH"
  elif [ -x "$HOME/.blood/bin/blood" ]; then
    PATH="$HOME/.blood/bin:$PATH"
  else
    echo "blood was not found on PATH. Install Blood 0.0.19 first." >&2
    exit 1
  fi
fi
mkdir -p build
if [ -z "${BLOOD_STD_STORE:-}" ] && [ -s ".blood-stdstore/store/sysroot.k2" ]; then
  BLOOD_STD_STORE="$(pwd)/.blood-stdstore/store"
  export BLOOD_STD_STORE
fi
blood pkg fetch
blood build bdrive.main --release -o build/bdrive
echo "Built build/bdrive"
