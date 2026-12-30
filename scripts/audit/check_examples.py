"""Independent geometry and externally configured privacy checks for examples."""

from __future__ import annotations

import argparse
from collections import Counter
import hashlib
import json
from pathlib import Path
from typing import Any

import klayout.db as kdb


if __package__:
    from .check_device_geometry import SIPH, inventory, layer_set, read_gds
else:
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from check_device_geometry import SIPH, inventory, layer_set, read_gds


EXPECTED_COUNT = 14
ROTATIONS = {
    "SiN": [0, 1, 2, 3],
    "SiO2": [0, 2],
    "SOI": [0, 2],
    "InP": [0],
    "Lithium-Niobate": [0, 2],
    "Hybrid": [0, 1, 2, 3],
}


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def intersects_with_positive_area(polygon: kdb.Polygon, box: kdb.Box) -> bool:
    intersection = kdb.Region(polygon) & kdb.Region(box)
    return intersection.area() > 0


def audit(root: Path) -> list[str]:
    examples = root / "examples"
    catalog_path = examples / "catalog.json"
    catalog = json.loads(catalog_path.read_text(encoding="utf-8-sig"))
    devices = catalog.get("devices", [])
    errors = []
    if len(devices) != EXPECTED_COUNT:
        errors.append(f"Expected {EXPECTED_COUNT} devices, found {len(devices)}.")
    gds_root = (examples / "gds").resolve()
    catalog_paths = [row["raw_source"] for row in devices]
    if len(catalog_paths) != len(set(catalog_paths)):
        errors.append("Catalog repeats a raw_source path.")
    gds_paths = {path.relative_to(gds_root).as_posix()
                 for path in (examples / "gds").rglob("*.gds")}
    if gds_paths != set(catalog_paths):
        errors.append("GDS files and catalog paths differ; missing or orphan GDS may exist.")

    for device in devices:
        relative = device["raw_source"]
        path = (gds_root / relative).resolve()
        try:
            path.relative_to(gds_root)
        except ValueError:
            errors.append(f"GDS path escapes the examples root: {relative}")
            continue
        if not path.is_file():
            errors.append(f"Missing GDS: {relative}")
            continue
        if sha256(path) != device["source_sha256"]:
            errors.append(f"SHA-256 mismatch: {relative}")

        layout = kdb.Layout()
        layout.read(str(path))
        tops = list(layout.top_cells())
        if len(tops) != 1:
            errors.append(f"Expected one top cell: {relative}")
            continue
        top = tops[0]
        bounds = top.bbox()
        width, height = bounds.width() * layout.dbu, bounds.height() * layout.dbu
        if bounds.empty() or not 4000 <= width <= 10000 or not 2000 <= height <= 6000:
            errors.append(f"Invalid or non-millimeter die bbox: {relative}")
        if not abs(layout.dbu - 0.001) <= 1e-12:
            errors.append(f"Unexpected output DBU: {relative}")
        if (abs(width - device["w_um"]) > layout.dbu
                or abs(height - device["h_um"]) > layout.dbu):
            errors.append(f"Catalog dimensions differ from GDS bbox: {relative}")

        instances = list(top.each_inst())
        if (len(instances) != 1 or instances[0].na * instances[0].nb != 35
                or {instances[0].na, instances[0].nb} != {5, 7}):
            errors.append(f"Expected 35 instances in a 7 by 5 array: {relative}")
        if len(instances) == 1 and not instances[0].is_complex():
            transforms = instances[0].cell_inst.each_trans()
            got = sorted((t.angle, t.is_mirror(), t.disp.x, t.disp.y) for t in transforms)
            expected = sorted((0, False, x * 900000, y * 600000)
                              for x in range(-3, 4) for y in range(-2, 3))
            if got != expected:
                errors.append(f"DEFAULT_ARRAY_TRANSFORM: {relative}: {got}")
        elif len(instances) == 1:
            errors.append(f"DEFAULT_ARRAY_TRANSFORM: {relative}: complex array transform")
        actual_layers = [[layout.get_info(index).layer, layout.get_info(index).datatype]
                         for index in layout.layer_indexes()]
        if actual_layers != device.get("layers"):
            errors.append(f"Layer metadata differs from GDS: {relative}")
        if device["allowed_rots"] != ROTATIONS[relative.split("/")[0]]:
            errors.append(f"Allowed rotations differ from platform example: {relative}")
        check_access(relative, device, width, height, layout.dbu, errors)
        check_access_shapes(relative, device, top, layout, errors)
        check_protection(relative, device, top, layout, errors)

    duplicates: dict[str, list[dict[str, Any]]] = {}
    for device in devices:
        duplicates.setdefault(Path(device["raw_source"]).name, []).append(device)
    same_names = [rows for rows in duplicates.values() if len(rows) > 1]
    if not same_names or any(len({row["source_sha256"] for row in rows}) < 2
                             for rows in same_names):
        errors.append("No different-content same-basename identity fixture was found.")
    errors.extend(audit_other_libraries(examples))
    return errors


def audit_other_libraries(examples: Path) -> list[str]:
    errors = []
    expected = inventory()
    file_set = {p.relative_to(examples).as_posix() for p in examples.rglob("*.gds")}
    if file_set != expected:
        errors.append(f"DEVICE_FILESET: missing {sorted(expected - file_set)}, extra {sorted(file_set - expected)}")
    for family, platform in (("silicon", "SiPh"), ("mpw", "MPW")):
        group = examples / family
        try:
            devices = json.loads((group / "catalog.json").read_text(encoding="utf-8-sig"))["devices"]
        except (OSError, ValueError, KeyError) as exc:
            errors.append(f"CATALOG_READ: {family}: {exc}")
            continue
        wanted = {f"{platform}/{name}.gds" for name in SIPH}
        if Counter(row["raw_source"] for row in devices) != Counter(wanted):
            errors.append(f"CATALOG_FILESET: {family}")
        for row in devices:
            raw = row["raw_source"]
            if raw not in wanted:
                continue
            path = group / "gds" / raw
            if not path.is_file():
                errors.append(f"Missing GDS: {family}/{raw}")
                continue
            if sha256(path) != row["source_sha256"]:
                errors.append(f"SHA-256 mismatch: {family}/{raw}")
            try:
                layout, top = read_gds(path)
                coupon, block, rows, _, _ = SIPH[path.stem]
                expected_dims = coupon if family == "silicon" else block
                bounds = top.bbox()
                measured = (bounds.width() * layout.dbu, bounds.height() * layout.dbu)
                if measured != expected_dims or (row["width_um"], row["height_um"]) != measured:
                    errors.append(f"CATALOG_BBOX: {family}/{raw}: {measured}, expected {expected_dims}")
                if row["allowed_rots"] != [0, 2]:
                    errors.append(f"CATALOG_ROTATIONS: {family}/{raw}")
                expected_layers = {(1, 0), (10, 0)} if family == "silicon" else {(1, 0), (2, 0), (10, 0)}
                if layer_set(top) != expected_layers:
                    errors.append(f"CATALOG_LAYERS: {family}/{raw}: {sorted(layer_set(top))}")
                if family == "mpw" and row.get("test_rows") != rows:
                    errors.append(f"CATALOG_ROWS: {family}/{raw}: expected {rows}")
            except (ValueError, RuntimeError, KeyError) as exc:
                errors.append(f"GDS_READ: {family}/{raw}: {exc}")
    for key in sorted(item for item in expected & file_set if item.startswith("showcase/")):
        try:
            layout, top = read_gds(examples / key)
            if layer_set(top) != {(1, 0)} or list(top.each_inst()):
                errors.append(f"SHOWCASE_PRIMITIVES: {key}: expected single 1/0 cell")
        except (RuntimeError, ValueError) as exc:
            errors.append(f"GDS_READ: {key}: {exc}")
    return errors


def check_access_shapes(relative: str, device: dict[str, Any], top: kdb.Cell,
                        layout: kdb.Layout, errors: list[str]) -> None:
    bounds = top.bbox()
    cx, cy = (bounds.left + bounds.right) / 2, (bounds.bottom + bounds.top) / 2
    for kind, number in (("optical", 30), ("probe", 40)):
        index = layout.find_layer(number, 0)
        shapes = [] if index is None else [
            shape.bbox() for shape in top.shapes(index).each()
            if shape.is_path() or shape.is_box() or shape.is_polygon()]
        # Access belongs to its own layer envelope. For example a probe pad
        # can extend farther west than a correctly aligned optical lane.
        actual = []
        if kind == "optical":
            western = min((box.left for box in shapes), default=None)
            actual = [("W", tuple(round((p - cy) * layout.dbu, 6) for p in (box.bottom, box.top)))
                      for box in shapes if box.left == western]
        else:
            north = max((box.top for box in shapes), default=None)
            actual = [("N", tuple(round((p - cx) * layout.dbu, 6) for p in (box.left, box.right)))
                      for box in shapes if box.top == north]
        declared = [(a["side"], tuple(round(p, 6) for p in a["span_um"]))
                    for a in device.get("access", []) if a["kind"] == kind]
        if Counter(actual) != Counter(declared):
            errors.append(f"ACCESS_GEOMETRY: {relative}: {kind} declared spans {declared}, GDS edge spans {actual}")


def check_access(relative: str, device: dict[str, Any], width: float,
                 height: float, dbu: float, errors: list[str]) -> None:
    for access in device.get("access", []):
        span = access.get("span_um", [])
        if len(span) != 2 or not span[0] < span[1]:
            errors.append(f"Malformed access span: {relative}")
            continue
        edge_half = height / 2 if access["side"] in ("W", "E") else width / 2
        if span[0] < -edge_half - dbu or span[1] > edge_half + dbu:
            errors.append(f"Access span exceeds physical bbox: {relative}")
        layer = 30 if access["kind"] == "optical" else 40
        if [layer, 0] not in device["layers"]:
            errors.append(f"Access metadata has no corresponding GDS layer: {relative}")


def check_protection(relative: str, device: dict[str, Any], top: kdb.Cell,
                     layout: kdb.Layout, errors: list[str]) -> None:
    protected_layers = {10, 20, 40}
    polygons = []
    for layer_index in layout.layer_indexes():
        info = layout.get_info(layer_index)
        if info.layer in protected_layers:
            region = kdb.Region(top.begin_shapes_rec(layer_index))
            polygons.extend(region.each())
    bounds = top.bbox()
    center_x = (bounds.left + bounds.right) / 2
    center_y = (bounds.bottom + bounds.top) / 2
    for values in device.get("protect_boxes", []):
        if len(values) != 4:
            errors.append(f"Malformed protect box: {relative}")
            return
        x0, y0, x1, y1 = values
        if x0 >= x1 or y0 >= y1:
            errors.append(f"Non-positive protect box: {relative}")
            return
        box = kdb.Box(round(x0 / layout.dbu + center_x),
                      round(y0 / layout.dbu + center_y),
                      round(x1 / layout.dbu + center_x),
                      round(y1 / layout.dbu + center_y))
        if not any(intersects_with_positive_area(poly, box) for poly in polygons):
            errors.append(f"Protect box has no positive-area intersection with pad geometry: {relative}")
            return


def privacy_scan(root: Path, terms_file: Path) -> list[str]:
    terms = [line.strip().encode("utf-8").lower()
             for line in terms_file.read_text(encoding="utf-8-sig").splitlines()
             if line.strip() and not line.lstrip().startswith("#")]
    hits = []
    for path in root.rglob("*"):
        if not path.is_file():
            continue
        try:
            data = path.read_bytes().lower()
        except OSError:
            hits.append(f"Unreadable file: {path}")
            continue
        if any(term in data for term in terms):
            hits.append(f"Externally supplied review term matched: {path.relative_to(root)}")
    return hits


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--privacy-terms", type=Path)
    args = parser.parse_args()
    problems = audit(args.root)
    if args.privacy_terms:
        problems.extend(privacy_scan(args.root, args.privacy_terms))
    for problem in problems:
        print(f"FAIL: {problem}")
    if not problems:
        print("PASS: 32 GDS, 26 catalog hashes, top cells, transforms, layers, access, protection and bboxes")
    return int(bool(problems))


if __name__ == "__main__":
    raise SystemExit(main())
