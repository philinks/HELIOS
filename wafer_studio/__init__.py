"""Public product metadata shared by the engine and desktop build."""

from pathlib import Path
import sys

PRODUCT_NAME = "HELIOS"
__version__ = "0.3.2"


def build_time():
    if not getattr(sys, "frozen", False):
        return None
    path = Path(__file__).with_name("_build_time.txt")
    return path.read_text(encoding="ascii").strip() if path.is_file() else None
