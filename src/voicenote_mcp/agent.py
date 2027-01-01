"""Keeps `voicenote-mcp watch` running in the background on a Mac, from login onwards."""

import os
import plistlib
import shutil
import subprocess
import sys
from pathlib import Path

from .audio import VoiceNoteError

LABEL = "com.voicenote.watch"


def plist_file() -> Path:
    return Path.home() / "Library/LaunchAgents" / f"{LABEL}.plist"


def _launchctl(*args: str) -> bool:
    return subprocess.run(["launchctl", *args], capture_output=True, check=False).returncode == 0


def _require_mac() -> None:
    if sys.platform != "darwin":
        raise VoiceNoteError("This works on a Mac only. Use: voicenote-mcp watch")


def start() -> None:
    _require_mac()
    program = shutil.which("voicenote-mcp") or os.path.abspath(sys.argv[0])
    log = str(Path.home() / "Library/Logs/voicenote.log")
    plist_file().parent.mkdir(parents=True, exist_ok=True)
    plist_file().write_bytes(
        plistlib.dumps(
            {
                "Label": LABEL,
                "ProgramArguments": [program, "watch"],
                "RunAtLoad": True,
                "KeepAlive": True,
                "ThrottleInterval": 30,
                "StandardOutPath": log,
                "StandardErrorPath": log,
            }
        )
    )
    user = f"gui/{os.getuid()}"
    _launchctl("bootout", f"{user}/{LABEL}")  # replaces a running copy, if there is one
    # Stopping the old copy can take a moment, so starting may need a second try.
    for _ in range(5):
        if _launchctl("bootstrap", user, str(plist_file())):
            return
        subprocess.run(["sleep", "1"], check=False)
    raise VoiceNoteError("macOS did not start the background helper. Restart your Mac and retry.")


def stop() -> None:
    _require_mac()
    _launchctl("bootout", f"gui/{os.getuid()}/{LABEL}")
    plist_file().unlink(missing_ok=True)
