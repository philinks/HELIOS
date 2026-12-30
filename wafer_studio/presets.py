"""Named workspaces. Each physical input directory and its draft stay together."""
from pathlib import Path
import re
from shutil import rmtree
from tempfile import mkdtemp
from threading import RLock

from .model import DEFAULT_WAFER, ValidationError, validate_wafer
from .workspace import Workspace
from .sources import safe_child, source_bytes
from .artifacts import load_json, plain_path

# diameter mm, bottom flat mm, field mm, gap um, example family
PRESETS = {
    "mpw": (200, 0, (26, 33), 150, "mpw"),
    "mpw-lab": (200, 0, None, 150, "mpw"),
    "coupons": (200, 0, (22, 33), 100, "coupons"),
    "circle": (50, 0, None, 100, "gallery"),
    "flat100": (100, 32.5, None, 100, "gallery"),
    "flat150": (150, 57.5, None, 100, "gallery"),
    "mixed": (50, 0, None, 100, "mixed"),
    "custom": (300, 0, None, 100, "blank"),
}


def prepare(ws, family, wafer, arrange=True):
    entries = []
    if family in ("gallery", "mixed"):
        entries.extend(ws.demo_entries())
        showcase = ws.assets / "examples" / "showcase"
        try:
            plain_path(showcase)
            for path in sorted(showcase.glob("*.gds")):
                plain_path(path)
                entries.append((path.name, source_bytes(path)))
        except (OSError, ValidationError) as error:
            raise ValidationError("Could not read the installed showcase examples.", field="examples",
                                  hint="Use an intact installation and create the preset again.") from error
    if family in ("coupons", "mixed"):
        entries.extend(ws.demo_entries(silicon=True))
    if family == "mpw":
        entries.extend(ws.demo_entries(mpw=True))
    ws.import_files(entries)
    state = ws.init()
    plan = state["plan"]
    plan["strategy"] = "wide_center"
    plan["wafer"] = validate_wafer(wafer)
    base = state["base_sha256"]
    expected = dict(mpw=6, coupons=6, mixed=26, gallery=20, blank=0)[family]
    if len(state["catalog"]) != expected:
        raise ValidationError("Check the example library and retry.", field="examples")
    if arrange and expected:
        result = ws.action("arrange", dict(plan=plan, mode="balanced", base_sha256=base))
        plan = result["plan"]
        if result["issues"] or len({c["raw_source"] for c in plan["chips"]}) != expected:
            raise ValidationError("The usable area must fit all selected examples.", field="wafer")
    return ws.action("save", dict(plan=plan, base_sha256=base))


class PresetLibrary:
    def __init__(self, home):
        self.home = home
        self.opened = {"": home}
        self.guard = RLock()

    def saved(self):
        folder = safe_child(self.home.root, "presets")
        if not folder.is_dir():
            return []
        found = []
        for entry in sorted(folder.glob("saved-??")):
            if not re.fullmatch("saved-[0-9]{2}", entry.name):
                continue
            try:
                plan = load_json(safe_child(folder, entry.name + "/plan.json"))
                found.append(dict(key=entry.name, wafer=validate_wafer(plan["wafer"]), count=len(plan["chips"])))
            except (ValueError, KeyError, TypeError, OSError):
                continue
        return found

    def workspace(self, key, *, create=False):
        saved = isinstance(key, str) and re.fullmatch("saved-[0-9]{2}", key)
        if not isinstance(key, str) or (key and key not in PRESETS and not saved):
            raise ValidationError("Unknown workspace preset.", field="preset")
        with self.guard:
            if key not in self.opened:
                path = safe_child(self.home.root, "presets/" + key)
                if path.exists() and not (path / "plan.json").is_file():
                    raise ValidationError("The existing preset draft is missing.", code="STALE_PLAN",
                                          field="plan.json",
                                          hint="Restore the preset draft from a known-good copy and reopen it.")
                if not (path / "plan.json").is_file():
                    if saved or not create:
                        raise ValidationError("Open the preset from the workspace menu.", field="preset")
                    with self.home.locked():
                        if not path.exists():
                            folder = self.home.folder("presets")
                            work = Path(mkdtemp(prefix=".seed-", dir=folder))
                            try:
                                demo = Workspace(work, self.home.assets)
                                d, flat, field, gap, family = PRESETS[key]
                                wafer = dict(DEFAULT_WAFER, diameter_mm=d, flat_length_mm=flat, gap_um=gap)
                                if field:
                                    wafer.update(field_width_mm=field[0], field_height_mm=field[1])
                                with demo.locked():
                                    prepare(demo, family, wafer, arrange=key != "mpw-lab")
                                work.rename(path)
                            finally:
                                if work.exists():
                                    rmtree(work)
                        elif not (path / "plan.json").is_file():
                            raise ValidationError("Existing preset folder has no draft. Its files were preserved.")
                self.opened[key] = Workspace(path, self.home.assets, expect_draft=True)
            return self.opened[key]
