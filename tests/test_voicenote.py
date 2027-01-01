import os
import plistlib
import sys

import anyio
import av
import numpy as np
import pytest
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from voicenote_mcp import agent, audio, engine, server, watch


def make_note(path, seconds=2.0):
    """Write a tone as 48 kHz mono Opus in an OGG container, like a WhatsApp voice note."""
    t = np.arange(int(48_000 * seconds)) / 48_000
    samples = (np.sin(2 * np.pi * 440 * t) * 12_000).astype(np.int16)
    with av.open(str(path), "w", format="ogg") as out:
        stream = out.add_stream("libopus", rate=48_000, layout="mono")
        for start in range(0, samples.size, 960):
            block = samples[start : start + 960].reshape(1, -1)
            frame = av.AudioFrame.from_ndarray(block, format="s16", layout="mono")
            frame.sample_rate, frame.pts = 48_000, start
            out.mux(stream.encode(frame))
        out.mux(stream.encode(None))
    return path


def test_decodes_opus_to_16k_mono(tmp_path):
    samples = audio.decode(make_note(tmp_path / "note.ogg"))
    assert samples.dtype == np.float32
    assert samples.size / audio.SAMPLE_RATE == pytest.approx(2.0, abs=0.05)
    peak = np.argmax(np.abs(np.fft.rfft(samples))) * audio.SAMPLE_RATE / samples.size
    assert peak == pytest.approx(440, abs=3)


def test_unreadable_file_gives_clear_error(tmp_path):
    bad = tmp_path / "bad.ogg"
    bad.write_bytes(b"not audio")
    with pytest.raises(audio.VoiceNoteError, match="bad.ogg"):
        audio.decode(bad)


def test_latest_picks_newest_audio_oldest_first(tmp_path):
    for age, name in enumerate(["c.txt", "WhatsApp Ptt new.ogg", "b.OPUS", "a.m4a"]):
        (tmp_path / name).touch()
        os.utime(tmp_path / name, (1_000_000 - age, 1_000_000 - age))
    assert [f.name for f in audio.latest(str(tmp_path))] == ["WhatsApp Ptt new.ogg"]
    assert [f.name for f in audio.latest(str(tmp_path), 2)] == ["b.OPUS", "WhatsApp Ptt new.ogg"]


def test_latest_with_no_notes(tmp_path):
    with pytest.raises(audio.VoiceNoteError, match="No voice notes"):
        audio.latest(str(tmp_path))


def test_broken_download_is_not_kept(tmp_path, monkeypatch):
    class Response:
        headers = {}
        __enter__ = lambda self: self
        __exit__ = lambda self, *args: None
        raise_for_status = lambda self: None
        iter_content = lambda self, size: [b"<html>error page</html>"]

    monkeypatch.setenv("VOICENOTE_MODEL_DIR", str(tmp_path))
    monkeypatch.setattr(engine.requests, "get", lambda *args, **kwargs: Response())
    with pytest.raises(audio.VoiceNoteError, match="incomplete"):
        engine.download("x")
    assert list(tmp_path.iterdir()) == []


def test_silence_is_not_sent_to_the_model():
    assert engine._hear(None, np.zeros(48_000, dtype=np.float32), "ur") == ""


def test_long_notes_are_cut_at_pauses_without_losing_audio():
    audio = np.full(engine.SAMPLE_RATE * 60, 0.1, dtype=np.float32)
    audio[24 * engine.SAMPLE_RATE : int(24.5 * engine.SAMPLE_RATE)] = 0
    pieces = engine.split(audio)
    assert 24 <= pieces[0].size / engine.SAMPLE_RATE <= 24.5
    assert all(piece.size <= 28 * engine.SAMPLE_RATE for piece in pieces)
    assert np.array_equal(np.concatenate(pieces), audio)


def test_output_labels_each_note(tmp_path, monkeypatch):
    monkeypatch.setattr(engine, "transcribe", lambda samples, language: "ہوم پیج")
    text = server.transcribe_files([make_note(tmp_path / "one.ogg")], "ur")
    assert text.startswith("[one.ogg | saved ") and text.endswith("| 2s]\nہوم پیج")


def test_watch_sends_new_notes_retries_and_catches_up(tmp_path, monkeypatch):
    monkeypatch.setenv("VOICENOTE_MODEL_DIR", str(tmp_path / "models"))
    downloads = tmp_path / "downloads"
    downloads.mkdir()
    make_note(downloads / "WhatsApp Audio old.opus")
    watch.save_link("https://example.com/api/mcp/" + "k" * 32)
    assert watch.config_file().stat().st_mode & 0o077 == 0
    monkeypatch.setattr(engine, "transcribe", lambda samples: "ہیلو")
    monkeypatch.setattr(watch, "withdraw", lambda note_id: None)
    monkeypatch.setattr(watch, "RETRY_SECONDS", 0)
    sent, online = [], [False]

    def send(file, note_id, text, seconds, at):
        if not online[0]:
            raise watch.CouldNotSend("offline")
        sent.append((file.name, text))

    def run(*steps):
        """Run the watcher, calling one step at each check, then stop it."""
        steps = iter([*steps, None, None])

        def sleep(_):
            try:
                step = next(steps)
            except StopIteration:
                raise KeyboardInterrupt from None
            if step:
                step()

        monkeypatch.setattr(watch.time, "sleep", sleep)
        with pytest.raises(KeyboardInterrupt):
            watch.watch(str(downloads))

    monkeypatch.setattr(watch, "send", send)

    def save_notes():
        make_note(downloads / "WhatsApp Audio new.opus")
        make_note(downloads / "song.ogg")

    run(None, save_notes, None, None, lambda: online.__setitem__(0, True))
    assert sent == [("WhatsApp Audio new.opus", None), ("WhatsApp Audio new.opus", "ہیلو")]

    make_note(downloads / "WhatsApp Audio while off.opus")  # saved while the watcher was stopped
    sent.clear()
    run()
    assert sent[-1] == ("WhatsApp Audio while off.opus", "ہیلو") and len(sent) == 2


def test_background_helper_is_installed_and_removed(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(agent.sys, "platform", "darwin")
    monkeypatch.setattr(agent.Path, "home", lambda: tmp_path)
    monkeypatch.setattr(agent, "_launchctl", lambda *args: calls.append(args[0]) or True)
    agent.start()
    settings = plistlib.loads(agent.plist_file().read_bytes())
    assert settings["ProgramArguments"][1:] == ["watch"] and settings["RunAtLoad"]
    agent.stop()
    assert calls == ["bootout", "bootstrap", "bootout"] and not agent.plist_file().exists()


def test_watch_rejects_a_wrong_link():
    with pytest.raises(audio.VoiceNoteError, match="not a Voicenote link"):
        watch.save_link("https://example.com/")


def test_server_over_stdio(tmp_path):
    """Start the real server as Claude Code does and call it without a model installed."""
    note = make_note(tmp_path / "note.ogg")
    params = StdioServerParameters(
        command=sys.executable,
        args=["-c", "from voicenote_mcp.cli import main; main()"],
        env={**os.environ, "VOICENOTE_MODEL_DIR": str(tmp_path / "none")},
    )

    async def check():
        async with stdio_client(params) as streams, ClientSession(*streams) as session:
            await session.initialize()
            tools = {t.name for t in (await session.list_tools()).tools}
            assert tools == {"transcribe_voice_note", "transcribe_latest_voice_notes"}
            result = await session.call_tool("transcribe_voice_note", {"path": str(note)})
            assert result.is_error
            assert "voicenote-mcp setup" in result.content[0].text

    anyio.run(check)
