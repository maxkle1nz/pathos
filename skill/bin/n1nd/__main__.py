"""Command-line and stdio entry point."""
import argparse
import json
import sqlite3
import sys

from . import __version__
from .engine import Engine
from .rpc import serve
from .storage import check, encode, MAX


def unique(pairs):
    obj = dict(pairs)
    check(len(obj) == len(pairs), 'duplicate field')
    return obj


def main():
    p = argparse.ArgumentParser(prog='n1nd', allow_abbrev=False, description='Compose local text by reference. Send one JSON object via stdin.')
    p.add_argument('--version', action='version', version=__version__)
    p.add_argument('--root', required=True, help='Trusted local project folder')
    p.add_argument('--team', help='Separate trusted team catalog directory')
    p.add_argument('--curate', action='store_true', help='Enable team publication and retirement with --team --write')
    p.add_argument('--write', action='store_true', help='Enable apply, undo, remember and forget for this invocation')
    p.add_argument('--lite', action='store_true', help='Small MCP catalog and plan summaries')
    p.add_argument('action', choices='scan map reanchor peek compose fill preview replay learn assist share receive discover predict teach route retire remember recall forget plan stitch apply undo mcp'.split())
    p.add_argument('json', nargs='?', help='JSON object, default stdin')
    args = p.parse_args()
    if args.lite and args.action != 'mcp':
        p.error('--lite requires mcp')
    for stream in (sys.stdin, sys.stdout):
        stream.reconfigure(encoding='utf8')
    app = None
    try:
        check(args.write or args.action not in ('apply', 'undo', 'remember', 'forget', 'teach', 'retire'), 'requires --write')
        check(not args.curate or (args.write and args.team), 'requires --team and --write')
        check(args.curate or args.action not in ('teach','retire'), 'requires --curate')
        app = Engine(args.root, team=args.team, curate=args.curate)
        if args.action == 'mcp':
            serve(app.dispatch, sys.stdin, sys.stdout, allow_write=args.write, lite=args.lite, curate=args.curate)
        else:
            raw = args.json if args.json is not None else sys.stdin.read(MAX+1)
            check(len(raw) <= MAX, 'request too large')
            print(encode(app.dispatch(args.action, json.loads(raw, object_pairs_hook=unique))))
        return 0
    except (OSError, ValueError, sqlite3.Error, RecursionError, TypeError) as exc:
        msg = str(exc) if type(exc) is ValueError else type(exc).__name__
        print(encode(dict(error=msg)))
        return 2
    finally:
        if app:
            app.close()


if __name__ == '__main__':
    sys.exit(main())
