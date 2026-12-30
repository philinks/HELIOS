"""Bind a source checkout to its own isolated Python environment."""

from pathlib import Path
import sysconfig

site = Path(sysconfig.get_path("purelib"))
root = Path(__file__).resolve().parent.parent
# ASCII permits non-ASCII install paths on Python versions that read .pth
# files using the Windows locale.
(site / "wafer_studio_checkout.pth").write_text(
    f"import sys; sys.path.append({ascii(str(root))})\n", encoding="ascii"
)
