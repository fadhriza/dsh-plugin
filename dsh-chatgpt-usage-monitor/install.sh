#!/usr/bin/env bash
set -euo pipefail

SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
DST_DIR="${DSH_HOME:-$HOME/.dsh}/plugins/dsh-chatgpt-usage-monitor"

mkdir -p "$DST_DIR"
cp -f "$SRC_DIR"/{package.json,index.mjs,usage-client.mjs,client.js} "$DST_DIR/"

echo "Installed dsh-chatgpt-usage-monitor into: $DST_DIR"
echo "Next: add the entry from cordis.patch.example.yml to ~/.dsh/cordis.patch.yml (replacing \$HOME), then restart DeepSeek Harness."
