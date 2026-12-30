"""Rebuild all four public generators twice and compare the disk deliverables."""

from __future__ import annotations

import argparse
import hashlib
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

import klayout.db as kdb


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts" / "audit"))
from check_examples import audit  # noqa: E402
from check_device_geometry import inventory  # noqa: E402


GENERATORS = ("generate.py", "showcase/generate.py", "silicon/generate.py", "mpw/generate.py")
CATALOGS = ("catalog.json", "silicon/catalog.json", "mpw/catalog.json")


def canonical_geometry(path: Path) -> tuple:
    layout = kdb.Layout()
    layout.read(str(path))
    cells = []
    for cell in sorted(layout.each_cell(), key=lambda item: item.name):
        shapes = []
        for index in layout.layer_indexes():
            info = layout.get_info(index)
            for shape in cell.shapes(index).each():
                shapes.append((info.layer, info.datatype, shape.to_s()))
        instances = sorted((inst.cell.name, str(inst.cplx_trans), inst.na, inst.nb,
                            str(inst.a), str(inst.b)) for inst in cell.each_inst())
        cells.append((cell.name, str(cell.bbox()), sorted(shapes), instances))
    tops = sorted((top.name, str(top.bbox())) for top in layout.top_cells())
    layers = sorted((layout.get_info(i).layer, layout.get_info(i).datatype)
                    for i in layout.layer_indexes())
    return layout.dbu, tops, layers, cells


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def generated_tree(examples: Path) -> tuple[dict, dict]:
    geometry = {
        path.relative_to(examples).as_posix(): (canonical_geometry(path), digest(path))
        for path in examples.rglob("*.gds")
    }
    catalogs = {name: digest(examples / name) for name in CATALOGS}
    return geometry, catalogs


def compare(label: str, first: tuple, second: tuple) -> list[str]:
    a, catalogs_a = first
    b, catalogs_b = second
    problems = []
    if a.keys() != b.keys():
        problems.append(f"{label}: missing {sorted(a.keys() - b.keys())}, extra {sorted(b.keys() - a.keys())}")
    for path in sorted(a.keys() & b.keys()):
        if a[path][0] != b[path][0]:
            problems.append(f"{label}: hierarchy / geometry differ for {path}")
        if a[path][1] != b[path][1]:
            problems.append(f"{label}: bytes differ for {path}: {a[path][1]} != {b[path][1]}")
    for name in CATALOGS:
        if catalogs_a[name] != catalogs_b[name]:
            problems.append(f"{label}: catalog bytes differ for {name}")
    return problems


def baseline_hash_errors(hashes: Path, geometry: dict) -> list[str]:
    expected = {}
    for line in hashes.read_text(encoding="utf-8-sig").splitlines():
        sha, relative = line.split(maxsplit=1)
        key = relative.strip().replace("\\", "/").removeprefix("examples/")
        if key not in inventory():  # Support older, default-only paths relative to examples/gds.
            key = f"gds/{key}"
        expected[key] = sha.lower()
    expected_keys = (set(inventory()) if any(not key.startswith("gds/") for key in expected)
                     else {key for key in inventory() if key.startswith("gds/")})
    actual = {name: geometry[name][1] for name in expected_keys & geometry.keys()}
    return [] if actual == expected else ["Fresh GDS SHA-256 values differ from the supplied baseline."]


def run(scratch: Path, baseline_hashes: Path | None = None, root: Path = ROOT) -> int:
    scratch = scratch.resolve()
    scratch.mkdir(parents=True, exist_ok=True)
    builds, problems = [], []
    for _ in range(2):
        directory = Path(tempfile.mkdtemp(prefix="examples-rebuild-", dir=scratch))
        examples = directory / "examples"
        shutil.copytree(
            root / "examples", examples,
            ignore=shutil.ignore_patterns("gds", "*.gds", "catalog.json", "__pycache__"),
        )
        assert not any(examples.rglob("*.gds"))
        for entry in GENERATORS:
            script = examples / entry
            subprocess.run([sys.executable, "-E", "-s", "-B", "-X", "utf8", str(script)],
                           check=True, cwd=script.parent)
        problems.extend(f"{directory.name}: {error}" for error in audit(directory))
        build = generated_tree(examples)
        if set(build[0]) != inventory():
            problems.append(f"{directory.name}: rebuilt file set differs from expected 32 GDS")
        builds.append(build)
        print(f"Rebuild evidence: {directory}", flush=True)
    problems.extend(compare("clean build 1 vs clean build 2", builds[0], builds[1]))
    problems.extend(compare("supplied examples vs clean build 1", generated_tree(root / "examples"), builds[0]))
    if baseline_hashes:
        problems.extend(baseline_hash_errors(baseline_hashes, builds[0][0]))
    for problem in problems:
        print(f"FAIL: {problem}")
    if not problems:
        print("PASS: two isolated 32-GDS builds match each other and supplied GDS, hierarchy and catalogs")
    return int(bool(problems))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--scratch", type=Path, required=True)
    parser.add_argument("--baseline-hashes", type=Path)
    parser.add_argument("--root", type=Path, default=ROOT)
    args = parser.parse_args()
    raise SystemExit(run(args.scratch, args.baseline_hashes, args.root))
