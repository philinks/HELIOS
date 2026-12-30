"""Machine-local UI preferences, separate from all workspaces and presets."""

import os
from pathlib import Path
import stat
from tempfile import NamedTemporaryFile
from threading import Lock

from .artifacts import open_regular, plain_path

THEMES = {"dark": b"dark", "light": b"light"}
DEFAULT_THEME = "dark"
_PREFERENCE_LOCK = Lock()


def preference_root():
    if os.name == "nt":
        value = os.environ.get("LOCALAPPDATA")
    else:
        value = os.environ.get("XDG_CONFIG_HOME") or os.environ.get("HOME")
    if not value:
        raise OSError("The local configuration directory is unavailable.")
    root = Path(value)
    if not root.is_absolute() or ".." in root.parts:
        raise OSError("Expected an absolute local configuration directory.")
    if os.name == "nt":
        if (len(root.drive) != 2 or not root.drive[0].isascii() or not root.drive[0].isalpha()
                or root.drive[1] != ":"
                or any(":" in part or part.endswith((".", " ")) for part in root.parts[1:])):
            raise OSError("Expected a local drive path.")
    elif not os.environ.get("XDG_CONFIG_HOME"):
        root /= ".config"
    return root


def directories(directory, *, create=False):
    """Validate each ancestor before touching a descendant."""
    for part in (*reversed(directory.parents), directory):
        try:
            info = part.lstat()
        except FileNotFoundError:
            if not create or part == Path(part.anchor):
                raise
            part.mkdir(mode=0o700, exist_ok=True)
            info = part.lstat()
        if not stat.S_ISDIR(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
            raise OSError("Expected a plain preference directory.")


def check_theme_file(path):
    plain_path(path)
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise OSError("Expected one regular preference file.")
    return info


def read_theme():
    try:
        path = preference_root() / "WaferStudio" / "preferences" / "theme"
        with _PREFERENCE_LOCK:
            directories(path.parent)
            if check_theme_file(path).st_size > 5:
                return DEFAULT_THEME
            with open_regular(path) as stream:
                value = stream.read(6)
        return "light" if value == THEMES["light"] else DEFAULT_THEME
    except (OSError, ValueError, RuntimeError):
        return DEFAULT_THEME


def write_theme(theme):
    value = THEMES[theme]
    path = preference_root() / "WaferStudio" / "preferences" / "theme"
    with _PREFERENCE_LOCK:
        directories(path.parent, create=True)
        try:
            check_theme_file(path)
        except FileNotFoundError:
            pass
        temporary = None
        try:
            with NamedTemporaryFile(dir=path.parent, prefix=".theme-", delete=False) as stream:
                temporary = Path(stream.name)
                stream.write(value)
                stream.flush()
                os.fsync(stream.fileno())
            check_theme_file(temporary)
            try:
                check_theme_file(path)
            except FileNotFoundError:
                pass
            os.replace(temporary, path)
            temporary = None
        finally:
            if temporary is not None:
                # Replacement consumes the staging name. On failure remove only our temp.
                plain_path(temporary)
                temporary.unlink(missing_ok=True)
