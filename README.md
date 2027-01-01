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

The speech model is a one-time download of roughly 0.5 GB. It is
[Urdu Whisper turbo](https://huggingface.co/umairmukati/urdu-whisper-turbo) by Muhammad Umair
Mukati (CC BY-SA 4.0), which is trained for Urdu and writes English words in English letters.

## Use

1. In WhatsApp on your Mac, save the voice note to Downloads.
2. Open Claude Code in your project and type: `Read my client's latest voice note and list the changes`

You can also say "my last 3 voice notes", or drag an audio file into Claude Code.

### Skip the website

On a Mac, the website's "Have a Mac?" section gives you one command that installs everything and
connects it to your private link. From then on, a background helper sends every WhatsApp voice note
you save to Downloads, including ones saved while it was off. Files not named `WhatsApp…` are
ignored. Save a note, then type `read` in Claude.

If this tool is already installed, give it your link once:

```bash
voicenote-mcp start <your private link>
```

`voicenote-mcp stop` turns it off. Its log is in `~/Library/Logs/voicenote.log`.

To transcribe without Claude:

```bash
voicenote-mcp transcribe ~/Downloads/note.ogg
```

Transcripts contain mistakes. Check names, numbers, prices and dates with your client.

## Website and Claude connector

[`web/`](web) is a website that does the same job without installing anything. Speech is
turned into text in the visitor's browser by
[Urdu GigaAM](https://huggingface.co/umairmukati/urdu-gigaam) (MIT) and
[Urdu FastConformer](https://huggingface.co/umairmukati/urdu-fastconformer) (CC BY 4.0, based on
NVIDIA's parakeet-tdt_ctc-110m), so audio is not uploaded. The two mishear different words, and Claude
compares them. Each visitor gets a private link to add to Claude as a
custom connector, which reads only the transcripts sent from their
browser.

To deploy it free on [Vercel](https://vercel.com/new):

1. Import this repository and set **Root Directory** to `web`.
2. In the project's **Storage** tab, add an **Upstash Redis** database and connect it to the project.
3. Redeploy, so the site picks up the database settings.

To work on it locally:

```bash
cd web && npm install && npm run dev
```

## WhatsApp agent

Forward a voice note to a WhatsApp chat instead of opening the website. The site owner sets it up
once, and anyone can then connect with one button: see [WHATSAPP.md](WHATSAPP.md).

## Settings

| Variable | Purpose |
|---|---|
| `VOICENOTE_MODEL` | Use a specific whisper.cpp model, such as `large-v3-turbo-q5_0`. Run `voicenote-mcp setup` after changing it |
| `VOICENOTE_MODEL_DIR` | Where models are stored (default `~/.cache/voicenote-mcp`) |

## Develop

```bash
uv run pytest
```
