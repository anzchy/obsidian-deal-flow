#!/usr/bin/env bash
# 一次性:在仓库之外创建全新的临时 vault 和材料目录。绝不碰你真实的 vault。
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="${S0_ROOT:-$HOME/Documents/01_Coding/obsidian-deal-flow-spike}"
VAULT="$ROOT/vault"
if [ -e "$VAULT" ]; then echo "已存在: $VAULT(如需重建请先手动删除该目录)"; exit 1; fi
mkdir -p "$VAULT/.obsidian/plugins/deal-flow-spike" "$ROOT/materials/示例项目甲/接触材料"
cp -R "$HERE/vault-template/." "$VAULT/"
cp "$HERE/plugin/manifest.json" "$HERE/plugin/main.js" "$VAULT/.obsidian/plugins/deal-flow-spike/"
echo '["deal-flow-spike"]' > "$VAULT/.obsidian/community-plugins.json"
echo "虚构示例文件" > "$ROOT/materials/示例项目甲/接触材料/readme.txt"
echo "已创建: $VAULT"
echo "材料目录: $ROOT/materials/示例项目甲"
