"""Run the local browser workbench or verify a portable export."""

import argparse
from pathlib import Path
import os
from shutil import rmtree
import sys
from tempfile import mkdtemp
from threading import Thread
import webbrowser

from . import __version__
from .artifacts import ARTIFACTS, load_json, verify_export, write_export
from .model import ConflictError, ValidationError, digest, encode, validate_plan
from .server import Server
from .sources import is_link
from .workspace import Workspace


def assets_root():
    override = os.environ.get("WAFER_STUDIO_ASSETS")
    if override:
        return Path(override).resolve()
    bundled = Path(__file__).with_name("_assets")
    return bundled.resolve() if bundled.is_dir() else Path(__file__).resolve().parent.parent


def print_json(data, stream=None):
    stream = stream or sys.stdout
    stream.buffer.write(encode(data) + b"\n")
    stream.flush()


def watch_parent(server):
    sys.stdin.buffer.read()
    server.shutdown()


def serve(args):
    ws = Workspace(args.workspace, assets_root())
    if args.demo:
        with ws.locked():
            ws.demo_inputs()
    with Server(ws) as server:
        url = server.origin + "/"
        print(url, flush=True)
        if os.environ.get("WAFER_STUDIO_STDIN_LIFETIME") == "1":
            Thread(target=watch_parent, args=(server,), daemon=True).start()
        if not args.no_browser:
            Thread(target=webbrowser.open, args=(url,), daemon=True).start()
        server.serve_forever(poll_interval=0.15)


def demo(args):
    target = Path(os.path.abspath(args.out))
    if any(is_link(part) for part in (target, *target.parents)):
        raise ValidationError("Demo output cannot use a symbolic link or junction.", field="out")
    target.mkdir(parents=True, exist_ok=True)
    if any(target.iterdir()):
        raise ConflictError("Demo export requires an empty output directory.")
    stage = Path(mkdtemp(prefix=".demo-", dir=target))
    committed = []
    try:
        ws = Workspace(stage, assets_root())
        with ws.locked():
            ws.demo_inputs()
            state = ws.init()
            plan = state["plan"]
            plan["strategy"] = args.strategy
            if args.profile is not None:
                plan["platform"] = {"id": args.profile}
            base = state["base_sha256"]
            reply = ws.action("arrange", dict(plan=plan, base_sha256=base, mode=args.mode))
            plan = reply["plan"]
            trial = ws.action("preview", dict(plan=plan, base_sha256=base))
            catalog, _ = ws.catalog()
            evaluation = ws.evaluate(plan, catalog)
            destination = stage / "delivery"
            destination.mkdir()
            write_export(plan, evaluation, destination, trial["preview_sha256"])
        # The destination is declared empty, so only these paths newly created
        # here are candidates for rollback.
        for name in (*ARTIFACTS[:-1], "inputs", ARTIFACTS[-1]):
            source = ws.inputs if name == "inputs" else destination / name
            path = target / name
            if path.exists() or is_link(path):
                raise ConflictError("Demo output changed while the export was being built.")
            source.rename(path)
            committed.append(path)
    except BaseException:
        for path in reversed(committed):
            if path.is_dir():
                rmtree(path)
            else:
                path.unlink()
        raise
    finally:
        rmtree(stage)
    print_json(dict(ok=True, output=str(target), artifacts=list(ARTIFACTS), stats=reply["stats"]))


def restore(args):
    try:
        plan = validate_plan(load_json(Path(args.snapshot)))
    except (OSError, ValueError) as error:
        raise ValidationError("The restore snapshot cannot be read or validated.", field="snapshot",
                              hint="Preserve the snapshot and select a known-good layout.wafer.json.") from error
    ws = Workspace(args.workspace, assets_root())
    with ws.locked():
        _, base = ws.draft()
        if ws.draft_seen and not args.replace:
            raise ConflictError("A saved plan exists. Use --replace to restore over it.")
        ws.save_draft(plan, base, {})
    print_json(dict(ok=True, plan_sha256=digest(plan)))


def parser():
    root = argparse.ArgumentParser(
        prog="python -m wafer_studio",
        description="Arrange existing GDS dies on a wafer, check placement and export verified wafer-level GDS. "
                    "Device design and optical simulation are outside its scope.",
    )
    root.add_argument("--version", action="version", version=__version__)
    choices = root.add_subparsers(dest="command", required=True)
    server = choices.add_parser("serve", help="Run the local browser or desktop workbench.")
    server.add_argument("--workspace", required=True, type=Path)
    server.add_argument("--demo", action="store_true", help="Load the example GDS directory.")
    server.add_argument("--no-browser", action="store_true")
    server.set_defaults(run=serve)
    sample = choices.add_parser("demo", help="Arrange and export the teaching examples in an empty directory.")
    sample.add_argument("--out", required=True, type=Path)
    sample.add_argument("--strategy", choices=("family_center", "wide_center"), default="family_center")
    sample.add_argument("--mode", choices=("once", "fill", "balanced"), default="fill",
                        help="Place each source once, fill for density, or balance repeats across sources.")
    sample.add_argument("--profile", choices=("generic", "sin", "sio2", "soi", "inp", "ln", "hybrid"))
    sample.set_defaults(run=demo)
    verify = choices.add_parser(
        "verify", help="Verify a portable export without the original workspace inputs.",
        description="Check the four colocated export files, their consistency and GDS readback offline. "
                    "Online retrieval also checks the current workspace export record and live source GDS."
    )
    verify.add_argument("manifest", type=Path)
    verify.set_defaults(run=lambda args: print_json(verify_export(args.manifest)))
    recover = choices.add_parser("restore", help="Restore a portable layout snapshot to a workspace.")
    recover.add_argument("snapshot", type=Path)
    recover.add_argument("--workspace", required=True, type=Path)
    recover.add_argument("--replace", action="store_true")
    recover.set_defaults(run=restore)
    return root


def main():
    args = parser().parse_args()
    try:
        args.run(args)
    except KeyboardInterrupt:
        return 130
    except (OSError, ValueError, RuntimeError) as error:
        message = str(error) if isinstance(error, (ConflictError, ValidationError)) else "Local operation failed."
        print_json(dict(ok=False, error=dict(code=getattr(error, "code", "LOCAL_ERROR"), message=message,
                                            field=getattr(error, "field", None), hint=getattr(error, "hint", None),
                                            issues=getattr(error, "issues", []))), sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
