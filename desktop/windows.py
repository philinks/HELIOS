"""Embedded Windows engine. Only the parent desktop window owns its lifetime."""
import argparse
import ctypes
import os
import shutil
from uuid import UUID
from pathlib import Path
from tempfile import NamedTemporaryFile
import sys
from threading import Thread

from wafer_studio.artifacts import matches_artifact, plain_path, stale_artifact
from wafer_studio.model import ValidationError
from wafer_studio.server import Server
from wafer_studio.sources import is_link
from wafer_studio.workspace import Workspace


def downloads_directory():
    """Honor the current user's Windows Downloads folder, including redirection."""
    folder = ctypes.c_wchar_p()
    key = UUID("374de290-123f-4565-9164-39c4925e467b").bytes_le
    result = ctypes.windll.shell32.SHGetKnownFolderPath(key, 0, None, ctypes.byref(folder))
    try:
        if result or not folder.value:
            raise OSError("Cannot locate the Windows Downloads folder.")
        return Path(folder.value)
    finally:
        ctypes.windll.ole32.CoTaskMemFree(folder)


def copy_download(stream, directory, artifact):
    staged = None
    try:
        plain_path(directory)
        with NamedTemporaryFile(dir=directory, prefix=".download-", delete=False) as output:
            staged = Path(output.name)
            shutil.copyfileobj(stream, output, 1024 * 1024)
            output.flush()
            os.fsync(output.fileno())
        if not matches_artifact(staged, artifact):
            raise OSError("The new download differs from the verified export.")
        original = Path(artifact.name)
        for index in range(10000):
            name = original.name if not index else f"{original.stem} ({index}){original.suffix}"
            destination = directory / name
            plain_path(directory)
            try:
                if os.name == "nt":
                    staged.rename(destination)
                else:
                    os.link(staged, destination)
            except FileExistsError:
                continue
            return destination
        raise OSError("No free download filename.")
    finally:
        if staged is not None:
            staged.unlink(missing_ok=True)


def reveal_file(path):
    if not path.is_file() or is_link(path):
        raise ValidationError("File not found. Export or download it again.")
    shell, ole = ctypes.windll.shell32, ctypes.windll.ole32
    initialized = ole.CoInitializeEx(None, 2) >= 0
    item = ctypes.c_void_p()
    try:
        if (shell.SHParseDisplayName(str(path), None, ctypes.byref(item), 0, None) != 0
                or shell.SHOpenFolderAndSelectItems(item, 0, None, 0) != 0):
            os.startfile(path.parent)
    finally:
        ole.CoTaskMemFree(item)
        if initialized:
            ole.CoUninitialize()


class DesktopServer(Server):
    def __init__(self, workspace):
        super().__init__(workspace)
        self.downloads = {}

    def desktop_action(self, ws, payload):
        # The UI supplies an artifact identity, never a filesystem path.
        action = payload.get("action")
        key, name = payload.get("export_id"), payload.get("name")
        if action not in ("download", "show_download", "show_export"):
            raise ValidationError("Unknown file action.", field="action")
        with ws.locked():
            with ws.checked_artifact(key, name) as (source, stream, artifact):
                if action == "download":
                    try:
                        target = copy_download(stream, downloads_directory(), artifact)
                    except OSError as error:
                        raise ValidationError("The download could not be written.", code="SERVER_ERROR", field="name",
                                              hint="Check the Downloads folder and available storage, then retry.") from error
                elif action == "show_download":
                    previous, target = self.downloads.get((ws, name), (None, None))
                    if previous != key or target.parent != downloads_directory():
                        raise stale_artifact("Download this file again to the current Downloads folder.")
                else:
                    target = source
                if action != "download":
                    try:
                        if not matches_artifact(target, artifact):
                            raise stale_artifact("The file differs from the verified export.")
                        reveal_file(target)
                    except OSError as error:
                        raise stale_artifact("The file could not be opened safely.") from error
            if action == "download":
                self.downloads[ws, name] = (key, target)
            return {"path": str(target)}


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser()
    parser.add_argument("--workspace", required=True, type=Path)
    parser.add_argument("--demo", action="store_true")
    args = parser.parse_args()
    assets = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[1]))
    if not (assets / "web/index.html").is_file():
        raise RuntimeError("Missing workbench UI in the packaged engine.")
    ws = Workspace(args.workspace, assets)
    with DesktopServer(ws) as server:
        if args.demo:
            with ws.locked():
                ws.demo_inputs()
        else:
            server.presets.workspace("mpw", create=True)

        def parent_closed():
            try:
                sys.stdin.buffer.read()
            finally:
                server.shutdown()

        Thread(target=parent_closed, daemon=True).start()
        print(server.origin + "/", flush=True)
        server.serve_forever(poll_interval=0.10)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print("ERROR " + " ".join(str(error).split())[:600], flush=True)
        raise SystemExit(1)
