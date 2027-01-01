"""Finding voice notes on disk and decoding them for Whisper."""

from pathlib import Path

import av
import numpy as np

SAMPLE_RATE = 16_000
AUDIO_EXTENSIONS = {".ogg", ".opus", ".oga", ".m4a", ".mp3", ".wav", ".aac", ".amr", ".flac"}


class VoiceNoteError(Exception):
    """A problem the user can act on; the message is shown to them."""


class NoVoiceNotes(VoiceNoteError):
    pass


def resolve(path: str) -> Path:
    file = Path(path.strip()).expanduser()
    if not file.is_file():
        raise VoiceNoteError(f"No file at {file}")
    return file


def latest(folder: str = "~/Downloads", count: int = 1) -> list[Path]:
    """The `count` newest audio files in `folder`, oldest first (the order they were sent)."""
    root = Path(folder).expanduser()
    if not root.is_dir():
        raise VoiceNoteError(f"No folder at {root}")
    try:
        entries = list(root.iterdir())
    except PermissionError:
        raise VoiceNoteError(
            f"macOS blocked access to {root}. Allow your terminal app under System Settings > "
            "Privacy & Security > Files and Folders, then try again."
        ) from None
    files = [f for f in entries if f.suffix.lower() in AUDIO_EXTENSIONS and f.is_file()]
    if not files:
        raise NoVoiceNotes(f"No voice notes found in {root}. Save one from WhatsApp first.")
    files.sort(key=lambda f: f.stat().st_mtime)
    return files[-count:]


def decode(file: Path) -> np.ndarray:
    """Decode any supported audio file to 16 kHz mono float32, the format Whisper needs."""
    chunks = []
    try:
        with av.open(str(file)) as container:
            if not container.streams.audio:
                raise VoiceNoteError(f"{file.name} has no audio in it.")
            resampler = av.AudioResampler(format="s16", layout="mono", rate=SAMPLE_RATE)
            for frame in container.decode(audio=0):
                chunks += [f.to_ndarray().reshape(-1) for f in resampler.resample(frame)]
            chunks += [f.to_ndarray().reshape(-1) for f in resampler.resample(None)]
    except av.FFmpegError as error:
        raise VoiceNoteError(f"Could not read {file.name} as audio: {error}") from error
    if not chunks:
        raise VoiceNoteError(f"{file.name} is empty.")
    return np.concatenate(chunks).astype(np.float32) / 32768.0
