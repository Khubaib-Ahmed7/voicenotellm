"""Transcribe new WhatsApp voice notes as they are saved, and send the text to the connector."""

import json
import re
import subprocess
import sys
import time
import uuid
from pathlib import Path

import requests

from . import audio, engine

LINK = re.compile(r"(https?://[^/\s]+)/api/mcp/([\w-]{32})")
CHECK_SECONDS = 2


def config_file() -> Path:
    return engine.model_dir() / "link.json"


def save_link(link: str) -> None:
    match = LINK.fullmatch(link.strip())
    if not match:
        raise audio.VoiceNoteError("That is not a Voicenote link. Copy it from the website.")
    config_file().parent.mkdir(parents=True, exist_ok=True)
    config_file().touch(mode=0o600)  # the link works like a password
    config_file().write_text(json.dumps({"site": match[1], "key": match[2]}))


def voice_notes(folder: str) -> dict[Path, int]:
    """WhatsApp's voice notes with their sizes. Other audio is left alone."""
    try:
        files = audio.latest(folder, count=200)
    except audio.NoVoiceNotes:
        return {}
    return {f: f.stat().st_size for f in files if f.name.startswith("WhatsApp")}


def send(file: Path, note_id: str, text: str | None, seconds: float, at: int) -> None:
    config = json.loads(config_file().read_text())
    note = {"id": note_id, "name": file.name[:200], "text": text, "seconds": seconds, "at": at}
    try:
        response = requests.post(
            f"{config['site']}/api/notes",
            json=note,
            headers={"Authorization": f"Bearer {config['key']}"},
            timeout=30,
        )
    except requests.RequestException:
        raise audio.VoiceNoteError("The website could not be reached.") from None
    if not response.ok:
        raise audio.VoiceNoteError(f"The website refused the note ({response.status_code}).")


def withdraw(note_id: str) -> None:
    """Stop Claude waiting for a note that will not arrive."""
    config = json.loads(config_file().read_text())
    try:
        requests.delete(
            f"{config['site']}/api/notes",
            params={"id": note_id},
            headers={"Authorization": f"Bearer {config['key']}"},
            timeout=30,
        )
    except requests.RequestException:
        pass


def process(file: Path) -> None:
    note_id, at = str(uuid.uuid4()), int(time.time() * 1000)
    samples = audio.decode(file)
    seconds = samples.size / audio.SAMPLE_RATE
    send(file, note_id, None, seconds, at)  # lets Claude wait for it
    try:
        text = engine.transcribe(samples)
        if not text:
            raise audio.VoiceNoteError("No speech found.")
        send(file, note_id, text, seconds, at)
    except BaseException:
        withdraw(note_id)
        raise


def notify(message: str) -> None:
    print(message, flush=True)
    if sys.platform == "darwin":
        script = 'on run argv\ndisplay notification (item 1 of argv) with title "Voicenote"\nend run'
        subprocess.run(["osascript", "-e", script, message], check=False, capture_output=True)


def watch(folder: str = "~/Downloads") -> None:
    if not config_file().exists():
        raise audio.VoiceNoteError(
            "Give your private link from the website once: voicenote-mcp watch <link>"
        )
    if not engine.model_path(engine.active_model()).exists():
        raise audio.VoiceNoteError("Download the speech model first: voicenote-mcp setup")
    done = set(voice_notes(folder))  # only notes saved from now on are sent
    sizes: dict[Path, int] = {}
    print(f"Watching {folder} for new WhatsApp voice notes. Press Ctrl+C to stop.", flush=True)
    while True:
        time.sleep(CHECK_SECONDS)
        found = voice_notes(folder)
        for file, size in found.items():
            # Wait until the size stops changing, so the file is completely saved.
            if file in done or not size or sizes.get(file) != size:
                continue
            done.add(file)
            try:
                process(file)
                notify(f"Ready. Go to Claude and type: read ({file.name})")
            except audio.VoiceNoteError as error:
                notify(f"{file.name}: {error}")
        sizes = found
