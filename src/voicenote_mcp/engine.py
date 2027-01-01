"""The speech model: where it lives, how it is downloaded, and how it is run."""

import os
import threading
from collections.abc import Callable
from pathlib import Path

import numpy as np
import requests

from .audio import SAMPLE_RATE, VoiceNoteError

FAST_MODEL = "large-v3-turbo-q5_0"
ACCURATE_MODEL = "large-v3-q5_0"
MODEL_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-{name}.bin"
GGML_MAGIC = b"lmgg"
SILENCE_PEAK = 0.005

_lock = threading.Lock()
_loaded = {}


def model_dir() -> Path:
    return Path(os.environ.get("VOICENOTE_MODEL_DIR", "~/.cache/voicenote-mcp")).expanduser()


def model_path(name: str) -> Path:
    return model_dir() / f"ggml-{name}.bin"


def active_model() -> str:
    """VOICENOTE_MODEL if set, otherwise the most accurate model that has been downloaded."""
    if name := os.environ.get("VOICENOTE_MODEL"):
        return name
    return ACCURATE_MODEL if model_path(ACCURATE_MODEL).exists() else FAST_MODEL


def download(name: str, progress: Callable[[int, int], None] = lambda done, total: None) -> Path:
    target = model_path(name)
    if target.exists():
        return target
    target.parent.mkdir(parents=True, exist_ok=True)
    partial = target.with_suffix(".part")
    try:
        with requests.get(MODEL_URL.format(name=name), stream=True, timeout=60) as response:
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


def transcribe(audio: np.ndarray, language: str = "ur") -> str:
    name = active_model()
    path = model_path(name)
    if not path.exists():
        raise VoiceNoteError(
            f"The speech model ({name}) is not downloaded yet. "
            "Run this once in a terminal: voicenote-mcp setup"
        )
    # Whisper invents words when given silence.
    if np.abs(audio).max() < SILENCE_PEAK:
        return ""
    # Whisper rejects clips shorter than a second, so pad them with silence.
    if audio.size < SAMPLE_RATE * 1.1:
        audio = np.pad(audio, (0, int(SAMPLE_RATE * 1.1) - audio.size))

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
        segments = _loaded[name].transcribe(audio, language=language)
    return " ".join(s.text.strip() for s in segments if s.text.strip())
