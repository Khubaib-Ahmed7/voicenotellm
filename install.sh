#!/bin/bash
# Installs voicenote-mcp on this Mac and connects it to Claude Code.
# Usage: bash install.sh [private link from the website]
# With a link, new WhatsApp voice notes in Downloads are also sent to it in the background.
set -euo pipefail

main() {
  local link="${1:-}" here source tool
  if [[ "$(uname -s)" == Darwin && "$(uname -m)" != arm64 ]]; then
    echo "This version needs a Mac with an Apple chip (M1 or newer)." >&2
    exit 1
  fi

  export PATH="$HOME/.local/bin:$PATH"
  if ! command -v uv >/dev/null; then
    echo "Installing uv (runs Python tools)..."
    curl -LsSf https://astral.sh/uv/install.sh | sh
  fi

  # Use the downloaded copy if this script is in one, or else the newest version from GitHub.
  here="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
  if [[ -d "$here/src/voicenote_mcp" ]]; then
    source="$here"
  else
    source="https://github.com/Khubaib-Ahmed7/voicenotellm/archive/refs/heads/main.zip"
  fi
  echo "Installing voicenote-mcp..."
  # Use ready-made builds only, so no developer tools are needed.
  uv tool install --force --refresh-package voicenote-mcp --reinstall-package voicenote-mcp \
    --python 3.12 --no-build-package av --no-build-package pywhispercpp --no-build-package numpy \
    "voicenote-mcp @ $([[ "$source" == /* ]] && echo "file://$source" || echo "$source")"
  tool="$(uv tool dir --bin)/voicenote-mcp"

  "$tool" setup

  if command -v claude >/dev/null; then
    claude mcp remove --scope user voicenote >/dev/null 2>&1 || true
    claude mcp add --scope user voicenote -- "$tool"
  fi

  if [[ -n "$link" ]]; then
    "$tool" start "$link"
    echo "Done. Save a WhatsApp voice note to Downloads, then type read in Claude."
  else
    echo "Done. Open a new Claude Code session and say: read my latest voice note"
  fi
}

# Reading nothing from the terminal keeps this safe to run as: curl ... | bash
main "$@" </dev/null
