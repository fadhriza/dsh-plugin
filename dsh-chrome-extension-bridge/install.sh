#!/usr/bin/env bash
set -euo pipefail

SRC_DIR="$(cd "$(dirname "$0")" && pwd)"
DSH_ROOT="${DSH_HOME:-$HOME/.dsh}"
DST_DIR="$DSH_ROOT/plugins/dsh-chrome-extension-bridge"
SKILL_DST="$DSH_ROOT/skills/deepseek-in-chrome"

mkdir -p "$DST_DIR" "$SKILL_DST"
cp -f "$SRC_DIR"/{package.json,index.mjs,ws-server.mjs,chrome-mcp-server.mjs,chrome-native-host.mjs} "$DST_DIR/"
chmod +x "$DST_DIR/chrome-mcp-server.mjs" "$DST_DIR/chrome-native-host.mjs"
cp -f "$SRC_DIR/skills/deepseek-in-chrome/SKILL.md" "$SKILL_DST/SKILL.md"

echo "Installed dsh-chrome-extension-bridge into: $DST_DIR"
echo "Installed skill into: $SKILL_DST/SKILL.md"
echo "Chrome Extension folder (Load unpacked in chrome://extensions): $SRC_DIR/chrome-extension"
echo "Next: add the entries from cordis.patch.example.yml to ~/.dsh/cordis.patch.yml (replacing \$HOME), then restart DeepSeek Harness."
