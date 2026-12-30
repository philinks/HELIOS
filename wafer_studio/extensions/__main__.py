"""JSON CLI for a reviewed, local module registry."""

import argparse
from pathlib import Path
import sys

from . import describe, run
from .protocol import ModuleError, encode, envelope, read_json
from .registry import Registry


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise ModuleError("MODULE_ARGUMENTS", "Invalid module command or arguments.",
                          "Run python -m wafer_studio.extensions --help for valid commands.")


def main(argv=None):
    parser = Parser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True, parser_class=Parser)
    for action in ("list", "doctor", "register", "enable", "disable", "remove", "run"):
        command = commands.add_parser(action)
        if action not in ("list", "doctor"):
            command.add_argument("id")
        if action == "run":
            command.add_argument("--input", type=Path, required=True)

    try:
        args = parser.parse_args(argv)
        if args.action in ("list", "doctor"):
            reply = describe()
            if args.action == "doctor" and reply["ok"]:
                reply["result"] = {"status": "healthy"}
        elif args.action == "run":
            try:
                snapshot = read_json(args.input)
            except (OSError, ValueError, RecursionError):
                raise ModuleError("SNAPSHOT_INVALID", "Could not read the snapshot JSON.",
                                  "Use a readable UTF-8 JSON file no larger than 32 MiB.") from None
            reply = run(args.id, snapshot)
        else:
            modules = Registry().change(args.action, args.id)
            reply = envelope(modules=modules, result=dict(action=args.action, id=args.id))
    except ModuleError as error:
        reply = envelope(error=error)
    except OSError:
        reply = envelope(error=ModuleError("REGISTRY_IO", "Could not edit the module manifest.",
                                           "Check permissions on the development copy and rerun doctor."))
    sys.stdout.buffer.write(encode(reply) + b"\n")
    return 0 if reply["ok"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
