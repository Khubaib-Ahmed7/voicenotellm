#!/bin/bash
# Installs voicenote-mcp on this Mac and connects it to Claude Code.
# Usage: bash install.sh [--accurate]
set -euo pipefail
cd "$(dirname "$0")"

if [[ "$(uname -s)" == Darwin && "$(uname -m)" != arm64 ]]; then
  echo "This version needs a Mac with an Apple chip (M1 or newer)." >&2
  exit 1
fi

export PATH="$HOME/.local/bin:$PATH"
if ! command -v uv >/dev/null; then
  echo "Installing uv (runs Python tools)..."
  curl -LsSf https://astral.sh/uv/install.sh | sh
fi

echo "Installing voicenote-mcp..."
# Use ready-made builds only, so no developer tools are needed.
uv tool install --force --reinstall-package voicenote-mcp --python 3.12 \
  --no-build-package av --no-build-package pywhispercpp --no-build-package numpy .
TOOL="$(uv tool dir --bin)/voicenote-mcp"

"$TOOL" setup "$@"

if command -v claude >/dev/null; then
  claude mcp remove --scope user voicenote >/dev/null 2>&1 || true
  claude mcp add --scope user voicenote -- "$TOOL"
  echo "Done. Open a new Claude Code session and say: read my latest voice note"
else
  echo "Claude Code was not found. Once it is installed, run:"
  echo "  claude mcp add --scope user voicenote -- \"$TOOL\""
fi
