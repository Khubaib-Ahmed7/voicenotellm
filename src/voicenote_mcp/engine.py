"""The speech model: where it lives, how it is downloaded, and how it is run."""

import os
import threading
from collections.abc import Callable
from pathlib import Path

import numpy as np
import requests

from .audio import SAMPLE_RATE, VoiceNoteError

# Whisper large-v3-turbo trained for Urdu by Muhammad Umair Mukati (CC BY-SA 4.0). It makes far
# fewer mistakes than the original and writes English words in English letters.
DEFAULT_MODEL = "urdu-whisper-turbo-q5_0"
DEFAULT_MODEL_URL = "https://huggingface.co/umairmukati/urdu-whisper-turbo/resolve/main"
OTHER_MODELS_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main"
GGML_MAGIC = b"lmgg"
SILENCE_PEAK = 0.005

_lock = threading.Lock()
_loaded = {}


def model_dir() -> Path:
    return Path(os.environ.get("VOICENOTE_MODEL_DIR", "~/.cache/voicenote-mcp")).expanduser()


def model_path(name: str) -> Path:
    return model_dir() / f"ggml-{name}.bin"


def active_model() -> str:
    return os.environ.get("VOICENOTE_MODEL") or DEFAULT_MODEL


def download(name: str, progress: Callable[[int, int], None] = lambda done, total: None) -> Path:
    target = model_path(name)
    if target.exists():
        return target
    base = DEFAULT_MODEL_URL if name == DEFAULT_MODEL else OTHER_MODELS_URL
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_suffix(".part")
    try:
        with requests.get(f"{base}/{target.name}", stream=True, timeout=60) as response:
            response.raise_for_status()
            total = int(response.headers.get("Content-Length", 0))
            done = 0
            with partial.open("wb") as out:
                for chunk in response.iter_content(1 << 20):
                    out.write(chunk)
                    done += len(chunk)
                    progress(done, total)
        with partial.open("rb") as f:
            valid = f.read(4) == GGML_MAGIC
        if not valid or (total and done != total):
            raise VoiceNoteError("The model download was incomplete. Run setup again.")
        partial.replace(target)
    except requests.RequestException as error:
        raise VoiceNoteError(
            f"Could not download the speech model ({type(error).__name__}). "
            "Check your internet connection and run setup again."
        ) from error
    finally:
        partial.unlink(missing_ok=True)
    return target


def split(audio: np.ndarray, longest: float = 28) -> list[np.ndarray]:
    """Cut a long note at the quietest moment in the last third of each piece.

    Whisper hears 30 seconds at a time. Left to cut by itself, it drops or invents words there.
    """
    size, frame = int(longest * SAMPLE_RATE), SAMPLE_RATE // 20
    pieces = []
    while audio.size > size:
        start = size * 2 // 3
        window = audio[start : start + (size - start) // frame * frame].reshape(-1, frame)
        cut = start + int(np.argmin((window**2).sum(axis=1))) * frame + frame // 2
        pieces.append(audio[:cut])
        audio = audio[cut:]
    return [*pieces, audio]


def transcribe(audio: np.ndarray, language: str = "ur") -> str:
    name = active_model()
    path = model_path(name)
    if not path.exists():
        raise VoiceNoteError(
            f"The speech model ({name}) is not downloaded yet. "
            "Run this once in a terminal: voicenote-mcp setup"
        )
    with _lock:  # one model, one transcription at a time
        if name not in _loaded:
            from pywhispercpp.model import Model

            _loaded[name] = Model(
                str(path),
                redirect_whispercpp_logs_to=None,
                print_progress=False,
                n_threads=max(4, (os.cpu_count() or 4) // 2),
                # Carrying text between windows makes Whisper repeat itself on long notes.
                n_max_text_ctx=0,
                suppress_nst=True,
            )
        texts = [_hear(_loaded[name], piece, language) for piece in split(audio)]
    return " ".join(text for text in texts if text)


def _hear(model, piece: np.ndarray, language: str) -> str:
    if np.abs(piece).max() < SILENCE_PEAK:
        return ""  # Whisper invents words when given silence
    # Whisper rejects clips shorter than a second, so pad them with silence.
    piece = np.pad(piece, (0, max(0, int(SAMPLE_RATE * 1.1) - piece.size)))
    segments = model.transcribe(piece, language=language)
    return " ".join(s.text.strip() for s in segments if s.text.strip())
