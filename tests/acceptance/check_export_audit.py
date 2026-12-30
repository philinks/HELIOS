"""Small positive and tampered fixtures for the independent C export auditor."""

from __future__ import annotations

import argparse
import copy
import json
import math
import shutil
import sys
from pathlib import Path

import klayout.db as kdb

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts" / "audit"))
from check_export import (  # noqa: E402
    AuditError,
    canonical_digest,
    check_export,
    independently_measure_coverage,
    verify_fill_pattern,
    verify_fill,
)
from check_examples import audit as audit_examples  # noqa: E402


def write_json(path: Path, value: dict) -> None:
    path.write_text(json.dumps(value, ensure_ascii=False, sort_keys=True,
                               separators=(",", ":")) + "\n", encoding="utf-8")


def rebind_fixture(export: Path, plan: dict, manifest: dict) -> None:
    plan_path = export / "layout.wafer.json"
    manifest_path = export / "manifest.json"
    write_json(plan_path, plan)
    manifest["plan_sha256"] = canonical_digest(plan)
    manifest["preview_sha256"] = canonical_digest(
        {"engine_version": manifest["engine_version"], "plan": plan})
    manifest["artifacts"]["layout.wafer.json"] = __import__("hashlib").sha256(
        plan_path.read_bytes()).hexdigest()
    manifest.pop("manifest_sha256", None)
    manifest["manifest_sha256"] = canonical_digest(manifest)
    write_json(manifest_path, manifest)


def style_fixture(source: Path, destination: Path) -> Path:
    shutil.copytree(source, destination)
    plan_path = destination / "layout.wafer.json"
    manifest_path = destination / "manifest.json"
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    first = plan["chips"][0]
    style = {"raw_source": first["raw_source"],
             "source_sha256": first["source_sha256"],
             "color": "#234567", "tags": ["C1 style fixture"]}
    plan["styles"] = [style]
    manifest["styles"] = plan["styles"]
    first["color"] = "#abcdef"
    first["tags"] = ["single chip", "review"]
    for placement in manifest["placements"]:
        if placement["id"] == first["id"]:
            placement["color"] = first["color"]
            placement["tags"] = first["tags"]
    rebind_fixture(destination, plan, manifest)
    return destination / "wafer.gds"


def check_fill_fixtures() -> None:
    pattern_layout = kdb.Layout()
    pattern_layout.dbu = 0.001
    horizontal = pattern_layout.create_cell("HORIZONTAL")
    horizontal_layer = pattern_layout.layer(11, 0)
    for y in (-20_000, 0, 20_000):
        horizontal.shapes(horizontal_layer).insert(
            kdb.Path([kdb.Point(-50_000, y), kdb.Point(50_000, y)], 2_000))
    verify_fill_pattern(pattern_layout, horizontal, horizontal_layer,
                        {"pattern": "horizontal", "pitch_um": 20, "width_um": 2})

    vertical = pattern_layout.create_cell("VERTICAL")
    vertical_layer = pattern_layout.layer(12, 0)
    for x in (-20_000, 0, 20_000):
        vertical.shapes(vertical_layer).insert(
            kdb.Path([kdb.Point(x, -50_000), kdb.Point(x, 50_000)], 2_000))
    verify_fill_pattern(pattern_layout, vertical, vertical_layer,
                        {"pattern": "vertical", "pitch_um": 20, "width_um": 2})

    diagonal = pattern_layout.create_cell("DIAGONAL")
    diagonal_layer = pattern_layout.layer(13, 0)
    unit = math.sqrt(0.5)
    for phase in (-20_000, 0, 20_000):
        center_x, center_y = -phase * unit, phase * unit
        along_x, along_y = 50_000 * unit, 50_000 * unit
        points = [kdb.Point(round(center_x - along_x), round(center_y - along_y)),
                  kdb.Point(round(center_x + along_x), round(center_y + along_y))]
        diagonal.shapes(diagonal_layer).insert(kdb.Path(points, 2_000))
    verify_fill_pattern(pattern_layout, diagonal, diagonal_layer,
                        {"pattern": "diagonal", "pitch_um": 20, "width_um": 2})

    staggered = pattern_layout.create_cell("STAGGERED")
    staggered_layer = pattern_layout.layer(14, 0)
    for row, y in enumerate((-20_000, 0, 20_000)):
        offset = 0 if row % 2 else 20_000
        for x in (-52_500 + offset, -12_500 + offset, 27_500 + offset):
            staggered.shapes(staggered_layer).insert(
                kdb.Path([kdb.Point(x, y), kdb.Point(x + 25_000, y)], 2_000))
    verify_fill_pattern(pattern_layout, staggered, staggered_layer,
                        {"pattern": "staggered", "pitch_um": 20, "width_um": 2,
                         "dash_um": 40, "duty": 0.625})

    layout = kdb.Layout()
    layout.dbu = 0.001
    top = layout.create_cell("FILL_AUDIT_FIXTURE")
    original = layout.layer(1, 0)
    duplicate = layout.layer(3, 0)
    curved = layout.layer(20, 0)
    fill_layer = layout.layer(2, 0)
    rectangle = kdb.Box(-10_000, -10_000, 10_000, 10_000)
    top.shapes(original).insert(rectangle)
    top.shapes(duplicate).insert(rectangle)
    polygon = kdb.Polygon([
        kdb.Point(round(40_000 + 8_000 * math.cos(index * math.tau / 64)),
                  round(8_000 * math.sin(index * math.tau / 64)))
        for index in range(64)
    ])
    top.shapes(curved).insert(polygon)
    safe = layout.layer(901, 0)
    safe_points = [kdb.Point(round(100_000 * math.cos(math.tau * i / 2048)),
                             round(100_000 * math.sin(math.tau * i / 2048)))
                   for i in range(2049)]
    top.shapes(safe).insert(kdb.Path(safe_points, 1))
    for y in (-60_000, -40_000, 40_000, 60_000):
        top.shapes(fill_layer).insert(kdb.Path(
            [kdb.Point(-75_000, y), kdb.Point(75_000, y)], 2_000))
    before = (top.shapes(original).size(), top.shapes(duplicate).size(), top.shapes(curved).size(),
              tuple(sorted(str(shape.to_s()) for shape in top.shapes(original).each())))
    fill = {"enabled": True, "pattern": "horizontal", "width_um": 2,
            "pitch_um": 20, "clearance_um": 8, "dash_um": 100,
            "duty": 0.5, "layer": [2, 0], "measure_layers": [[1, 0], [3, 0]],
            "avoid_layers": None}
    plan = {"fill": fill}
    manifest = {
        "fill": fill,
        "fill_layer": [2, 0],
        "auxiliary_layers": {"physical": [900, 0], "safe": [901, 0]},
        "inputs": [{"layers": [[1, 0], [3, 0], [20, 0]]}],
        "context": {"safe_radius_um": 100, "protected_boxes": [[30, -10, 50, 10]]},
    }
    measured = independently_measure_coverage(layout, top, manifest)
    manifest["coverage"] = measured
    result = verify_fill(layout, top, plan, manifest, None)
    assert result["enabled"] and result["coverage"]["overlap_um2"] == 0
    assert abs(result["coverage"]["original_um2"] - 400) < 1e-6
    assert [layer["area_um2"] for layer in result["coverage"]["by_layer"]] == [400, 400]
    assert abs(result["coverage"]["fill_um2"] - 1200) < 1e-3
    after = (top.shapes(original).size(), top.shapes(duplicate).size(), top.shapes(curved).size(),
             tuple(sorted(str(shape.to_s()) for shape in top.shapes(original).each())))
    assert before == after, "Fill fixture changed original geometry."

    bad_layout = kdb.Layout()
    bad_layout.dbu = layout.dbu
    bad_top = bad_layout.create_cell("FILL_OVERLAP_NEGATIVE")
    bad_top.shapes(bad_layout.layer(1, 0)).insert(
        kdb.Box(-10_000, -10_000, 10_000, 10_000))
    bad_top.shapes(bad_layout.layer(2, 0)).insert(
        kdb.Path([kdb.Point(-5_000, 0), kdb.Point(5_000, 0)], 2_000))
    bad_safe = bad_layout.layer(901, 0)
    bad_top.shapes(bad_safe).insert(kdb.Path(safe_points, 1))
    negative = copy.deepcopy(manifest)
    negative["fill"]["pitch_um"] = 500
    negative["coverage"] = independently_measure_coverage(bad_layout, bad_top, negative)
    try:
        verify_fill(bad_layout, bad_top, plan, negative, None)
    except AuditError:
        pass
    else:
        raise AssertionError("Overlapping fill fixture was accepted.")

    protected = copy.deepcopy(manifest)
    protected["context"]["protected_boxes"] = [[-80, 38, 80, 42]]
    try:
        verify_fill(layout, top, plan, protected, None)
    except AuditError:
        pass
    else:
        raise AssertionError("Fill entering a protected region was accepted.")


def check_disabled_coverage_fixture() -> None:
    layout = kdb.Layout()
    layout.dbu = 0.001
    top = layout.create_cell("FILL_DISABLED_COVERAGE")
    top.shapes(layout.layer(1, 0)).insert(kdb.Box(-10_000, -10_000, 10_000, 10_000))
    safe_points = [kdb.Point(round(100_000 * math.cos(math.tau * i / 2048)),
                             round(100_000 * math.sin(math.tau * i / 2048)))
                   for i in range(2049)]
    top.shapes(layout.layer(901, 0)).insert(kdb.Path(safe_points, 1))
    fill = {"enabled": False, "pattern": "horizontal", "width_um": 2,
            "pitch_um": 20, "clearance_um": 8, "measure_layers": None,
            "avoid_layers": None}
    plan = {"fill": fill}
    manifest = {"fill": fill, "fill_layer": None,
                "auxiliary_layers": {"physical": [900, 0], "safe": [901, 0]},
                "inputs": [{"layers": [[1, 0]]}],
                "context": {"safe_radius_um": 100, "protected_boxes": []}}
    measured = independently_measure_coverage(layout, top, manifest)
    manifest["coverage"] = measured
    result = verify_fill(layout, top, plan, manifest, None)
    assert not result["enabled"]
    assert result["coverage"]["original_um2"] == measured["original_um2"]
    assert result["coverage"]["fill_um2"] == 0

    forged = copy.deepcopy(manifest)
    forged["coverage"]["original_um2"] += 100.0
    try:
        verify_fill(layout, top, plan, forged, None)
    except AuditError:
        pass
    else:
        raise AssertionError("Forged source area was accepted with fill disabled.")


def check_protection_tamper(scratch: Path) -> None:
    copy_root = scratch / "example protection tamper"
    example_tree = copy_root / "examples"
    if copy_root.exists():
        shutil.rmtree(copy_root)
    shutil.copytree(ROOT / "examples", example_tree)
    catalog_path = example_tree / "catalog.json"
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    target = next(row for row in catalog["devices"]
                  if row["raw_source"] == "Lithium-Niobate/facet-test-coupon.gds")
    target["protect_boxes"][0] = [0, 0, 1, 1]
    write_json(catalog_path, catalog)
    problems = audit_examples(copy_root)
    if not any("positive-area intersection" in problem for problem in problems):
        raise AssertionError("Protect-box geometry tamper was not rejected.")


def run(export: Path, scratch: Path) -> None:
    scratch.mkdir(parents=True, exist_ok=True)
    baseline = check_export(export / "manifest.json")
    print(f"PASS: clean export ({baseline['placements']} placements, per-layer XOR empty)")

    style_copy = scratch / "style export"
    if style_copy.exists():
        shutil.rmtree(style_copy)
    gds_before = style_fixture(export, style_copy)
    gds_hash = __import__("hashlib").sha256(gds_before.read_bytes()).hexdigest()
    styled = check_export(style_copy / "manifest.json")
    assert __import__("hashlib").sha256(gds_before.read_bytes()).hexdigest() == gds_hash
    print("PASS: source and per-chip color/tag metadata persists while wafer GDS bytes remain unchanged")

    plan_path = style_copy / "layout.wafer.json"
    manifest_path = style_copy / "manifest.json"
    plan = json.loads(plan_path.read_text(encoding="utf-8"))
    plan["chips"][0]["color"] = "red"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    rebind_fixture(style_copy, plan, manifest)
    try:
        check_export(manifest_path)
    except AuditError:
        print("PASS: invalid style color tamper was rejected")
    else:
        raise AssertionError("Invalid style color fixture was accepted.")

    check_fill_fixtures()
    print("PASS: fill coverage union, overlap, width direction, pitch, clearance, protection and unchanged-source fixtures")
    check_disabled_coverage_fixture()
    print("PASS: disabled fill still recomputes source/per-layer/union coverage; forged area is rejected")
    check_protection_tamper(scratch)
    print("PASS: protect-box tamper with only a bbox-level touch was rejected by positive-area geometry")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--scratch", type=Path, required=True)
    args = parser.parse_args()
    run(args.manifest.resolve().parent, args.scratch)
