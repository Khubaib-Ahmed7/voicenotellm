"""Command line entry point. With no arguments it runs the MCP server."""

import argparse
import sys

from . import audio, engine, watch


def _show_progress(done: int, total: int) -> None:
    size = f"{done >> 20} MB" + (f" of {total >> 20} MB" if total else "")
    print(f"\r  {size}", end="", flush=True)


def main() -> None:
    parser = argparse.ArgumentParser(prog="voicenote-mcp", description=__doc__)
    commands = parser.add_subparsers(dest="command")
    commands.add_parser("setup", help="download the speech model (once)")
    transcribe = commands.add_parser("transcribe", help="transcribe files without Claude")
    transcribe.add_argument("files", nargs="*", help="default: the newest note in Downloads")
    transcribe.add_argument("--language", default="ur")
    watcher = commands.add_parser(
        "watch", help="send each WhatsApp voice note saved to Downloads to your Claude connector"
    )
    watcher.add_argument("link", nargs="?", help="your private link from the website (once)")
    args = parser.parse_args()

    from .server import server, transcribe_files

    try:
        if args.command == "setup":
            name = engine.active_model()
            print(f"Getting speech model {name}...")
            print(f"\nReady: {engine.download(name, _show_progress)}")
        elif args.command == "transcribe":
            files = [audio.resolve(f) for f in args.files] or audio.latest()
            print(transcribe_files(files, args.language))
        elif args.command == "watch":
            if args.link:
                watch.save_link(args.link)
            watch.watch()
        else:
            server.run()
    except audio.VoiceNoteError as error:
        sys.exit(f"Error: {error}")
    except KeyboardInterrupt:
        sys.exit(130)
