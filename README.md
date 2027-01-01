# voicenote-mcp

Lets Claude Code read WhatsApp voice notes in Urdu, including mixed Urdu and English.

Speech is turned into text on your own Mac with [Whisper](https://github.com/ggml-org/whisper.cpp).
There are no API keys or fees, and the audio never leaves your computer. The transcribed text is
sent to Claude, like anything else you type.

## Install

You need a Mac with an Apple chip (M1 or newer) and [Claude Code](https://code.claude.com/docs).
Download this repository, then run this in its folder:

```bash
bash install.sh
```

The speech model is a one-time download of roughly 0.5 GB. For better accuracy at lower speed, use
the larger model (roughly 1 GB) instead:

```bash
bash install.sh --accurate
```

## Use

1. In WhatsApp on your Mac, save the voice note to Downloads.
2. Open Claude Code in your project and type: `Read my client's latest voice note and list the changes`

You can also say "my last 3 voice notes", or drag an audio file into Claude Code.

To transcribe without Claude:

```bash
voicenote-mcp transcribe ~/Downloads/note.ogg
```

Transcripts contain mistakes. Check names, numbers, prices and dates with your client.

## Settings

| Variable | Purpose |
|---|---|
| `VOICENOTE_MODEL` | Use a specific whisper.cpp model, such as `large-v3-turbo-q5_0`. By default the accurate model is used if it is installed |
| `VOICENOTE_MODEL_DIR` | Where models are stored (default `~/.cache/voicenote-mcp`) |

## Develop

```bash
uv run pytest
```
