"""Execute a version 1 HELIOS job from a file or standard input."""

import argparse
from pathlib import Path
import sys

from ..model import encode
from .client import API_VERSION, MAX_JSON, AgentError, bad_job, decode, execute


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise bad_job("Supply --url and --request. Use --help for command syntax.")


def read_job(name):
    try:
        if name == "-":
            data = sys.stdin.buffer.read(MAX_JSON + 1)
        else:
            with Path(name).open("rb") as stream:
                data = stream.read(MAX_JSON + 1)
        if len(data) > MAX_JSON:
            raise bad_job("Job exceeds the 32 MiB JSON limit.")
        return decode(data)
    except (OSError, ValueError, RecursionError):
        raise bad_job("Could not read a valid UTF-8 job JSON document.") from None


def main(argv=None):
    parser = Parser(description=__doc__)
    parser.add_argument("--url", required=True, help="Current http://127.0.0.1:<port>/ startup URL")
    parser.add_argument("--request", required=True, help="UTF-8 job JSON path, or - to read from stdin")
    try:
        args = parser.parse_args(argv)
        reply = dict(ok=True, api_version=API_VERSION, result=execute(args.url, read_job(args.request)), error=None)
        exit_code = 0
    except AgentError as error:
        reply = dict(ok=False, api_version=API_VERSION, result=error.result, error=error.details)
        exit_code = error.exit_code
    try:
        output = encode(reply)
    except (ValueError, RecursionError):
        output = encode(dict(ok=False, api_version=API_VERSION, result=None,
                             error=dict(code="SERVICE_ERROR", message="The local response was not valid JSON.",
                                        hint="Inspect the service and retry with the startup URL.")))
        exit_code = 5
    sys.stdout.buffer.write(output + b"\n")
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
