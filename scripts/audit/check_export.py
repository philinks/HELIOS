"""Independent audit of a HELIOS export and its original GDS inputs."""

from __future__ import annotations

import argparse
import csv
import hashlib
import heapq
import json
import math
import re
import stat
import sys
from dataclasses import dataclass
from fractions import Fraction
from itertools import count
from os import fstat
from pathlib import Path
from typing import Any

import klayout.db as kdb

if __package__:
    from .edge_clearance import clearance_ticks, first_violation
else:
    # Isolated Python mode omits the script directory from sys.path.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from edge_clearance import clearance_ticks, first_violation


ARTIFACTS = ("wafer.gds", "layout.wafer.json", "placements.csv", "manifest.json")
CSV_FIELDS = ("id", "raw_source", "source_sha256", "x", "y", "rot", "col_id", "cell")
CSV_PROTECTED = {"id", "raw_source", "col_id"}
PLAN_EXTENSIONS = {"groups": list, "column_spacing_layers": list, "write_title_to_gds": bool}
PRE_EXTENSION_VERSION = "0.1.0"
COLOR = re.compile(r"^#[0-9a-fA-F]{6}$")
MAX_SOURCE_BYTES = 128 * 1024 * 1024
RESERVED = {"CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"} | {
    prefix + number for prefix in ("COM", "LPT") for number in "123456789鹿虏鲁"
}


class AuditError(ValueError):
    pass


class FillClearanceError(AuditError):
    def __init__(self, details: dict[str, Any]):
        self.details = details
        layer, datatype = details["source_layer"]
        if details["kind"] == "overlap":
            message = f"Fill overlaps selected source geometry on layer {layer}/{datatype}."
        else:
            message = (f"Fill clearance from selected source layer {layer}/{datatype} is below "
                       f"{details['minimum_dbu']} DBU.")
        super().__init__(message)


def digest_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def file_hash(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def canonical_digest(value: Any) -> str:
    data = json.dumps(value, ensure_ascii=False, sort_keys=True,
                      separators=(",", ":"), allow_nan=False).encode("utf-8")
    return digest_bytes(data)


def read_json(path: Path) -> Any:
    with path.open("r", encoding="utf-8-sig") as stream:
        return json.load(stream)


def is_link(path: Path) -> bool:
    info = path.lstat()
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def source_path(root: Path, raw: str) -> Path:
    if not isinstance(raw, str) or not raw or len(raw) > 1024:
        raise AuditError(f"Invalid source path: {raw!r}")
    parts = raw.split("/")
    if any(
        part in ("", ".", "..") or part.endswith((" ", "."))
        or part.partition(".")[0].rstrip().upper() in RESERVED
        or any(ch in '\\:*?"<>|' or not ch.isprintable() for ch in part)
        for part in parts
    ) or not parts[-1].lower().endswith(".gds"):
        raise AuditError(f"Invalid source path: {raw!r}")
    path = root
    for part in parts:
        path = path / part
        if is_link(path):
            raise AuditError(f"Source path contains a filesystem link: {raw!r}")
    if not path.resolve().is_relative_to(root):
        raise AuditError(f"Source path escapes the input root: {raw!r}")
    return path


def catalog_sources(root: Path) -> dict[tuple[str, str], tuple[float, float]]:
    """Recover the usable GDS catalog from disk, including unplaced files."""
    catalog = {}
    sizes_by_digest = {}
    for directory, children, names in root.walk(follow_symlinks=False):
        children[:] = [name for name in children if not is_link(directory / name)]
        for name in names:
            if not name.lower().endswith(".gds"):
                continue
            raw = (directory / name).relative_to(root).as_posix()
            try:
                path = source_path(root, raw)
                if not path.is_file():
                    continue
                with path.open("rb") as stream:
                    info = fstat(stream.fileno())
                    if not stat.S_ISREG(info.st_mode) or info.st_size > MAX_SOURCE_BYTES:
                        continue
                    data = stream.read(info.st_size)
                    if len(data) != info.st_size or stream.read(1):
                        continue
                if not data.startswith(b"\x00\x06\x00\x02"):
                    continue
                sha = digest_bytes(data)
                if sha not in sizes_by_digest:
                    layout = kdb.Layout()
                    layout.read_bytes(data)
                    tops = layout.top_cells()
                    if len(tops) != 1 or not math.isfinite(layout.dbu):
                        continue
                    box = tops[0].bbox()
                    grid = Fraction(str(layout.dbu)).limit_denominator(10**12)
                    if box.empty() or not box.width() or not box.height() or grid <= 0:
                        continue
                    sizes_by_digest[sha] = float(box.width() * grid), float(box.height() * grid)
                catalog[raw, sha] = sizes_by_digest[sha]
            except (AuditError, OSError, RuntimeError):
                # Invalid catalog entries don't count. A binding to one still fails.
                continue
    return catalog


def layer_tuple(layout: kdb.Layout, index: int) -> tuple[int, int]:
    info = layout.get_info(index)
    return info.layer, info.datatype


def open_single_top(path: Path) -> tuple[kdb.Layout, kdb.Cell]:
    layout = kdb.Layout()
    layout.read(str(path))
    tops = list(layout.top_cells())
    if len(tops) != 1 or tops[0].bbox().empty():
        raise AuditError(f"Expected a nonempty single top cell in {path.name}.")
    return layout, tops[0]


def verify_plan_style(plan: dict[str, Any]) -> None:
    seen = set()
    for style in plan.get("styles", []):
        key = style["raw_source"], style["source_sha256"]
        if key in seen:
            raise AuditError(f"Duplicate style source key: {key[0]}")
        seen.add(key)
        verify_style_values(style, "source style")
    for chip in plan["chips"]:
        verify_style_values(chip, f"chip {chip['id']}")


def verify_style_values(row: dict[str, Any], label: str) -> None:
    color = row.get("color")
    if color is not None and (not isinstance(color, str) or not COLOR.fullmatch(color)):
        raise AuditError(f"Invalid color in {label}.")
    tags = row.get("tags", [])
    if (not isinstance(tags, list) or len(tags) > 12
            or any(not isinstance(tag, str) or not tag.strip() or len(tag) > 32 for tag in tags)
            or len(tags) != len(set(tags))):
        raise AuditError(f"Invalid tags in {label}.")


def verify_artifacts(root: Path, manifest: dict[str, Any]) -> None:
    if set(manifest["artifacts"]) != set(ARTIFACTS[:-1]):
        raise AuditError("Manifest artifact list does not contain exactly the three deliverables.")
    for name in ARTIFACTS[:-1]:
        path = root / name
        if not path.is_file() or file_hash(path) != manifest["artifacts"].get(name):
            raise AuditError(f"Artifact hash mismatch: {name}")
    claimed = manifest.get("manifest_sha256")
    body = dict(manifest)
    body.pop("manifest_sha256", None)
    if canonical_digest(body) != claimed:
        raise AuditError("Manifest digest mismatch.")


def csv_field(key: str, value: Any) -> Any:
    if key in CSV_PROTECTED and isinstance(value, str) and value.startswith(("=", "+", "-", "@")):
        return "'" + value
    return value


def verify_csv(path: Path, placements: list[dict[str, Any]], dbu: float) -> None:
    with path.open("r", encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        if tuple(reader.fieldnames or ()) != CSV_FIELDS:
            raise AuditError("CSV header does not match the export schema.")
        rows = list(reader)
    expected = {csv_field("id", row["id"]): row for row in placements}
    if len(expected) != len(placements):
        raise AuditError("Ambiguous CSV chip ID after formula protection.")
    if len(rows) != len(placements):
        raise AuditError("CSV and manifest placement counts differ.")
    for row in rows:
        if None in row or any(value is None for value in row.values()):
            raise AuditError("CSV row has missing or extra fields.")
        target = expected.pop(row["id"], None)
        if target is None:
            raise AuditError(f"Unknown or repeated CSV chip ID: {row['id']}")
        for key in ("raw_source", "source_sha256", "col_id", "cell"):
            wanted = csv_field(key, target[key])
            if row[key] != ("" if wanted is None else wanted):
                raise AuditError(f"CSV {key} differs for {row['id']}.")
        if int(row["rot"]) != target["rot"]:
            raise AuditError(f"CSV rotation differs for {row['id']}.")
        for axis in ("x", "y"):
            if not math.isclose(float(row[axis]), float(target[axis]), rel_tol=0,
                                abs_tol=dbu / 2 + 1e-8):
                raise AuditError(f"CSV {axis} differs for {row['id']}.")


def source_region(cell: kdb.Cell, layer_index: int) -> kdb.Region:
    # A lazy Region on a text-only layer can report nonempty with zero
    # polygons. Compare labels in tree_signature and only mask shapes here.
    shapes = cell.begin_shapes_rec(layer_index)
    shapes.shape_flags = kdb.Shapes.SAll & ~kdb.Shapes.STexts
    return kdb.Region(shapes)


def gds_properties(element: Any) -> tuple[tuple[str, str], ...]:
    return tuple(sorted((str(key), repr(value)) for key, value in element.properties().items()))


def shape_record(shape: kdb.Shape, scale: float) -> tuple[Any, ...]:
    properties = gds_properties(shape)
    if shape.is_text():
        text = shape.text
        trans = text.trans
        return ("text", text.string, round(trans.disp.x * scale, 9),
                round(trans.disp.y * scale, 9), trans.rot, trans.is_mirror(),
                text.halign, text.valign, text.font, round(text.size * scale, 9), properties)
    if shape.is_path():
        path = shape.path
        points = tuple((round(point.x * scale, 9), round(point.y * scale, 9))
                       for point in path.each_point())
        return ("path", points, round(path.width * scale, 9),
                round(path.bgn_ext * scale, 9), round(path.end_ext * scale, 9),
                path.round, properties)
    polygon = shape.polygon
    hull = tuple((round(point.x * scale, 9), round(point.y * scale, 9))
                 for point in polygon.each_point_hull())
    holes = tuple(tuple((round(point.x * scale, 9), round(point.y * scale, 9))
                        for point in polygon.each_point_hole(index))
                  for index in range(polygon.holes()))
    return "polygon", hull, holes, properties


def tree_signature(cell: kdb.Cell, scale: float, memo: dict[int, Any]) -> Any:
    if cell.cell_index() in memo:
        return memo[cell.cell_index()]
    layout = cell.layout()
    local = []
    for layer_index in layout.layer_indexes():
        shapes = cell.shapes(layer_index)
        if not shapes.is_empty():
            rows = tuple(sorted((shape_record(shape, scale) for shape in shapes.each()), key=repr))
            local.append(((layout.get_info(layer_index).layer,
                           layout.get_info(layer_index).datatype), rows))
    children = []
    for instance in cell.each_inst():
        trans = instance.cplx_trans
        vector_a, vector_b = instance.a, instance.b
        children.append((
            tree_signature(instance.cell, scale, memo),
            round(trans.disp.x * scale, 9), round(trans.disp.y * scale, 9),
            round(trans.angle, 9), round(trans.mag, 9), trans.is_mirror(),
            instance.na, instance.nb,
            round(vector_a.x * scale, 9), round(vector_a.y * scale, 9),
            round(vector_b.x * scale, 9), round(vector_b.y * scale, 9),
            gds_properties(instance)))
    result = tuple(sorted(local, key=repr)), tuple(sorted(children, key=repr)), gds_properties(cell)
    memo[cell.cell_index()] = result
    return result


def box_outside_circle(box: tuple[float, float, float, float], radius: float,
                       tolerance: float) -> bool:
    return any(math.hypot(x, y) > radius + tolerance
               for x in (box[0], box[2]) for y in (box[1], box[3]))


def zone_limits(wafer, radius):
    """Recompute usable extents in microns from the independent plan fields."""
    flat = wafer.get("flat_length_mm", 0) * 500
    bottom = radius
    if flat:
        physical = wafer["diameter_mm"] * 500
        if not 0 < flat < physical:
            raise AuditError("Invalid flat chord.")
        bottom = math.sqrt(physical**2 - flat**2) - wafer["edge_exclusion_mm"] * 1000
        if bottom <= 0:
            raise AuditError("Flat exclusion covers the wafer centre.")
    x, y = (wafer.get(k, 0)*500 for k in ("field_width_mm", "field_height_mm"))
    if x or y:
        if not (min(x, y) > 0 and y <= bottom + 1e-8 and math.hypot(x, y) <= radius + 1e-8):
            raise AuditError("Exposure field exceeds the wafer or flat allowance.")
        return x, y, y, 4*x*y
    area = math.pi * radius**2
    if flat:
        half_angle = math.acos(min(1, bottom/radius))
        area -= radius**2 * (half_angle - math.sin(2*half_angle)/2)
    return radius, radius, bottom, area


def distance(first: tuple[float, ...], second: tuple[float, ...]) -> float:
    dx = max(0.0, first[0] - second[2], second[0] - first[2])
    dy = max(0.0, first[1] - second[3], second[1] - first[3])
    return math.hypot(dx, dy)


def intersects(first: tuple[float, ...], second: tuple[float, ...], *, closed: bool = False) -> bool:
    if closed:
        return not (first[2] < second[0] or second[2] < first[0]
                    or first[3] < second[1] or second[3] < first[1])
    return (first[0] < second[2] and second[0] < first[2]
            and first[1] < second[3] and second[1] < first[3])


def transform_box(box: tuple[float, ...], rotation: int,
                  x: float, y: float) -> tuple[float, ...]:
    points = ((box[0], box[1]), (box[0], box[3]),
              (box[2], box[1]), (box[2], box[3]))
    transformed = []
    for px, py in points:
        for _ in range(rotation):
            px, py = -py, px
        transformed.append((px + x, py + y))
    return (min(px for px, _ in transformed), min(py for _, py in transformed),
            max(px for px, _ in transformed), max(py for _, py in transformed))


def access_rects(width: float, height: float, platform: dict[str, Any],
                 device: dict[str, Any], x: float, y: float,
                 rotation: int) -> list[tuple[float, ...]]:
    result = []
    for access in device.get("access", []):
        side = access["side"]
        half_width, half_height = width / 2, height / 2
        half_edge = half_height if side in ("W", "E") else half_width
        low, high = access.get("span_um", (-half_edge, half_edge))
        if not -half_edge - 1e-9 <= low < high <= half_edge + 1e-9:
            raise AuditError(f"Access span exceeds source edge or has invalid length: {device['raw_source']}")
        depth = float(platform.get(access["kind"] + "_um", 0))
        local = {
            "W": (-half_width - depth, low, -half_width, high),
            "E": (half_width, low, half_width + depth, high),
            "S": (low, -half_height - depth, high, -half_height),
            "N": (low, half_height, high, half_height + depth),
        }[side]
        if depth > 0:
            result.append(transform_box(local, rotation, x, y))
    return result


def street_ring(box: tuple[float, ...], street_x: float,
                street_y: float) -> tuple[float, float, float, float]:
    return (box[0] - street_x / 2, box[1] - street_y / 2,
            box[2] + street_x / 2, box[3] + street_y / 2)


def check_platform_rules(manifest: dict[str, Any], plan: dict[str, Any],
                         dimensions: dict[tuple[str, str], tuple[float, float]],
                         tolerance: float) -> None:
    platform = plan["platform"]
    allowed = set(platform["allowed_rots"])
    radius = (float(plan["wafer"]["diameter_mm"]) / 2
              - float(plan["wafer"]["edge_exclusion_mm"])) * 1000
    xlim, ylim, bottom, _ = zone_limits(plan["wafer"], radius)

    def crosses(box):
        return (box_outside_circle(box, radius, tolerance) or box[1] < -bottom - tolerance
                or box[3] > ylim + tolerance or max(abs(box[0]), abs(box[2])) > xlim + tolerance)

    devices = {(row["raw_source"], row["source_sha256"]): row
               for row in platform.get("devices", [])}
    boxes, streets, channels = {}, {}, {}
    for row in manifest["placements"]:
        source_key = row["raw_source"], row["source_sha256"]
        device = devices.get(source_key, {})
        if row["rot"] not in allowed or row["rot"] not in set(device.get("allowed_rots", range(4))):
            raise AuditError(f"Rotation violates platform constraints: {row['id']}")
        width, height = dimensions[source_key]
        if row["rot"] % 2:
            width, height = height, width
        x, y = float(row["x"]), float(row["y"])
        body = (x - width / 2, y - height / 2, x + width / 2, y + height / 2)
        street = street_ring(body, float(platform["street_x_um"]),
                             float(platform["street_y_um"]))
        access = access_rects(*dimensions[source_key], platform, device,
                              x, y, int(row["rot"]))
        boxes[row["id"]], streets[row["id"]], channels[row["id"]] = body, street, access
        if crosses(body) or crosses(street):
            raise AuditError(f"Chip or street crosses the usable area: {row['id']}")
        if any(crosses(item) for item in access):
            raise AuditError(f"Access channel crosses the usable area: {row['id']}")
        for keepout in platform.get("keepouts", []):
            exclusion = tuple(float(value) for value in keepout["box"])
            if intersects(street, exclusion, closed=True) or any(
                    intersects(item, exclusion, closed=True) for item in access):
                raise AuditError(f"Placement enters keepout {keepout['id']}.")
    rows = manifest["placements"]
    for index, first in enumerate(rows):
        for second in rows[index + 1:]:
            a, b = boxes[first["id"]], boxes[second["id"]]
            if distance(a, b) < float(plan["wafer"]["gap_um"]) - tolerance:
                raise AuditError(f"Chip clearance is below gap for {first['id']} and {second['id']}.")
            if intersects(streets[first["id"]], streets[second["id"]]):
                raise AuditError(f"Street envelopes overlap for {first['id']} and {second['id']}.")
            if (any(intersects(item, other) for item in channels[first["id"]]
                    for other in (b, *channels[second["id"]]))
                    or any(intersects(item, a) for item in channels[second["id"]])):
                raise AuditError(f"Test access is blocked for {first['id']} and {second['id']}.")
    for column in plan["col_boxes"]:
        bounds = tuple(float(column[key]) for key in ("x0", "y0", "x1", "y1"))
        if crosses(bounds):
            raise AuditError(f"Column crosses the usable area: {column['id']}")
    for index, first in enumerate(plan["col_boxes"]):
        first_box = tuple(float(first[key]) for key in ("x0", "y0", "x1", "y1"))
        for second in plan["col_boxes"][index + 1:]:
            second_box = tuple(float(second[key]) for key in ("x0", "y0", "x1", "y1"))
            if intersects(first_box, second_box):
                raise AuditError(f"Column frames overlap: {first['id']} and {second['id']}")
    columns = {column["id"]: column for column in plan["col_boxes"]}
    for row in rows:
        col_id = row.get("col_id")
        if col_id is None:
            continue
        column = columns.get(col_id)
        if column is None:
            raise AuditError(f"Missing assigned column for {row['id']}.")
        bounds = tuple(float(column[key]) for key in ("x0", "y0", "x1", "y1"))
        body = boxes[row["id"]]
        if not (bounds[0] - tolerance <= body[0] and bounds[1] - tolerance <= body[1]
                and body[2] <= bounds[2] + tolerance and body[3] <= bounds[3] + tolerance):
            raise AuditError(f"Chip is outside assigned column: {row['id']}")


def verify_gds_sources(root: Path, inputs: Path, manifest: dict[str, Any],
                       tolerance: float) -> tuple[dict[tuple[str, str], tuple[float, float]], kdb.Layout, kdb.Cell]:
    output_layout = kdb.Layout()
    output_layout.read(str(root / "wafer.gds"))
    tops = list(output_layout.top_cells())
    if len(tops) != 1:
        raise AuditError("Wafer GDS must have exactly one top cell.")
    top = tops[0]
    context = manifest["context"]
    if top.name != context["top_cell"]:
        raise AuditError("Wafer top cell differs from the manifest.")
    dbu = float(output_layout.dbu)
    if not math.isclose(dbu, float(context["dbu_um"]), rel_tol=0, abs_tol=1e-15):
        raise AuditError("Wafer GDS DBU differs from manifest.")
    placements = manifest["placements"]
    wrappers = list(top.each_inst())
    if len(wrappers) != len(placements):
        raise AuditError("GDS wrapper count differs from placements.")
    wrappers_by_name = {instance.cell.name: instance for instance in wrappers}
    if len(wrappers_by_name) != len(wrappers):
        raise AuditError("GDS wrapper names are not unique.")
    claimed_cells = {row["cell"] for row in placements}
    if len(claimed_cells) != len(placements) or claimed_cells != wrappers_by_name.keys():
        raise AuditError("Placement cells must match GDS wrappers one-to-one.")
    input_rows = {(row["raw_source"], row["source_sha256"]): row for row in manifest["inputs"]}
    if manifest.get("readback", {}).get("instances") != len(placements):
        raise AuditError("Recorded GDS readback instance count differs.")
    if (not manifest.get("readback", {}).get("hierarchy_checked")
            or not manifest.get("readback", {}).get("poses_checked")):
        raise AuditError("Manifest does not record successful hierarchy and pose readback.")
    dimensions = {}
    for placement in placements:
        key = placement["raw_source"], placement["source_sha256"]
        source_file = source_path(inputs, key[0])
        if not source_file.is_file() or file_hash(source_file) != key[1]:
            raise AuditError(f"Source is missing or has a different SHA-256: {key[0]}")
        source_layout, source_cell = open_single_top(source_file)
        source_bbox = source_cell.bbox()
        width = source_bbox.width() * source_layout.dbu
        height = source_bbox.height() * source_layout.dbu
        dimensions[key] = width, height
        source_row = input_rows[key]
        source_layers = sorted(layer_tuple(source_layout, index)
                               for index in source_layout.layer_indexes())
        if source_layers != sorted(tuple(pair) for pair in source_row["layers"]):
            raise AuditError(f"Input layer list differs from manifest: {key[0]}")
        wrapper_instance = wrappers_by_name[placement["cell"]]
        if (wrapper_instance.trans != kdb.Trans() or wrapper_instance.is_regular_array()
                or wrapper_instance.is_complex()):
            raise AuditError(f"Placement wrapper is missing or moved: {placement['id']}")
        wrapper = wrapper_instance.cell
        children = list(wrapper.each_inst())
        if len(children) != 1 or any(not wrapper.shapes(index).is_empty()
                                     for index in output_layout.layer_indexes()):
            raise AuditError(f"Placement wrapper hierarchy is malformed: {placement['id']}")
        child = children[0]
        expected_trans = kdb.Trans(int(placement["rot"]), False,
                                   int(placement["offset_dbu"][0]), int(placement["offset_dbu"][1]))
        if child.trans != expected_trans or child.is_regular_array() or child.is_complex():
            raise AuditError(f"GDS rotation or offset differs: {placement['id']}")
        core = child.cell
        scale = source_layout.dbu / dbu
        if tree_signature(source_cell, scale, {}) != tree_signature(core, 1.0, {}):
            raise AuditError(f"Source geometry, labels or hierarchy changed: {key[0]}")
        source_layers_by_pair = {layer_tuple(source_layout, index): index
                                 for index in source_layout.layer_indexes()}
        output_layers_by_pair = {layer_tuple(output_layout, index): index
                                 for index in output_layout.layer_indexes()}
        pose = kdb.ICplxTrans(scale, int(placement["rot"]) * 90, False,
                              int(placement["offset_dbu"][0]), int(placement["offset_dbu"][1]))
        for pair, source_index in source_layers_by_pair.items():
            if pair not in output_layers_by_pair:
                raise AuditError(f"Output is missing source layer {pair}.")
            expected = source_region(source_cell, source_index).transformed(pose)
            actual = source_region(wrapper, output_layers_by_pair[pair])
            if not (expected ^ actual).is_empty():
                raise AuditError(f"Per-layer transformed XOR is nonempty: {placement['id']} {pair}")
        actual_box = tuple(value * dbu for value in (
            wrapper.bbox().left, wrapper.bbox().bottom,
            wrapper.bbox().right, wrapper.bbox().top))
        claimed_box = tuple(float(value) for value in placement["bbox_um"])
        if len(claimed_box) != 4 or any(
                not math.isclose(actual, claimed, rel_tol=0, abs_tol=tolerance)
                for actual, claimed in zip(actual_box, claimed_box)):
            raise AuditError(f"Chip bounding box differs from GDS: {placement['id']}")
        centre = ((actual_box[0] + actual_box[2]) / 2,
                  (actual_box[1] + actual_box[3]) / 2)
        if any(not math.isclose(centre[index], float(placement[axis]), rel_tol=0,
                                abs_tol=dbu / 2 + tolerance)
               for index, axis in enumerate(("x", "y"))):
            raise AuditError(f"Chip centre differs from GDS: {placement['id']}")
    originals = {tuple(pair) for row in manifest["inputs"] for pair in row["layers"]}
    auxiliary_layers = manifest["auxiliary_layers"]
    expected_kinds = {"physical", "safe"}
    if manifest.get("write_title_to_gds"):
        expected_kinds.add("title")
    elif "title" in auxiliary_layers:
        raise AuditError("Unexpected title auxiliary layer while GDS title writing is disabled.")
    if auxiliary_layers.keys() != expected_kinds:
        raise AuditError("Unexpected auxiliary layer assignments.")
    auxiliaries = {tuple(pair) for pair in auxiliary_layers.values()}
    if len(auxiliaries) != len(auxiliary_layers) or originals & auxiliaries:
        raise AuditError("Auxiliary layers conflict with source layers or each other.")
    fill_layer = manifest.get("fill_layer")
    if fill_layer is not None:
        auxiliaries.add(tuple(fill_layer))
    actual_layers = {layer_tuple(output_layout, index) for index in output_layout.layer_indexes()}
    if actual_layers != originals | auxiliaries:
        raise AuditError("Output layer set differs from sources, auxiliary and fill layers.")
    physical = float(manifest["wafer"]["diameter_mm"]) * 500
    safe = (float(manifest["wafer"]["diameter_mm"]) / 2
            - float(manifest["wafer"]["edge_exclusion_mm"])) * 1000
    if not math.isclose(float(manifest["physical_radius_um"]), physical, abs_tol=tolerance):
        raise AuditError("Physical wafer radius differs from wafer diameter.")
    if not math.isclose(float(context["safe_radius_um"]), safe, abs_tol=tolerance):
        raise AuditError("Safe radius differs from wafer and edge exclusion.")
    for kind, expected_radius in (("physical", physical), ("safe", safe)):
        pair = tuple(manifest["auxiliary_layers"][kind])
        index = output_layout.find_layer(*pair)
        if index is None or top.shapes(index).size() != 1:
            raise AuditError(f"Missing {kind} wafer boundary geometry.")
        shape = next(iter(top.shapes(index).each()))
        if not shape.is_path() or shape.path.width != 1:
            raise AuditError(f"Malformed {kind} wafer boundary geometry.")
        points = list(shape.path.each_point())
        w = manifest["wafer"]
        if len(points) < 4 or points[0] != points[-1]:
            raise AuditError(f"Open {kind} boundary path.")
        if kind == "safe" and w.get("field_width_mm"):
            x, y, _, _ = zone_limits(w, safe)
            hx, hy = math.floor(x/dbu), math.floor(y/dbu)
            corners = {(i*hx, j*hy) for i in (-1, 1) for j in (-1, 1)}
            if (len(points) != 5 or {(pt.x, pt.y) for pt in points} != corners
                    or any(a.x != b.x and a.y != b.y for a, b in zip(points, points[1:]))):
                raise AuditError("Incorrect rectangular exposure field.")
            continue
        if w.get("flat_length_mm"):
            depth = math.sqrt(physical**2 - (500*w["flat_length_mm"])**2) - (physical-expected_radius)
            half = math.sqrt(max(0, expected_radius**2-depth**2))
            edges = [(a,b) for a,b in zip(points, points[1:]) if a.y == b.y
                     and abs(a.y * dbu + depth) < dbu and abs(abs(a.x-b.x)*dbu - 2*half) < 2*dbu]
            if (len(edges) != 1 or len(points) < 4 or
                    any(p.y * dbu < -depth-dbu for p in points) or
                    any(math.hypot(a.x-b.x,a.y-b.y)*dbu > math.tau*expected_radius/2048 + 2*dbu
                        for a,b in zip(points,points[1:]) if (a,b) != edges[0])):
                raise AuditError(f"Incorrect bottom flat or arc on {kind} boundary.")
        elif len(points) != 2049:
            raise AuditError(f"Unexpected {kind} boundary polygon resolution or closure.")
        radial = [math.hypot(point.x * dbu, point.y * dbu) for point in points[:-1]]
        chord_tolerance = expected_radius * (1 - math.cos(math.pi / 2048)) + 2 * dbu
        if (abs(max(radial) - expected_radius) > chord_tolerance
                or expected_radius - min(radial) > chord_tolerance):
            raise AuditError(f"{kind} boundary radius differs from wafer parameters.")
    allowed_top_layers = auxiliaries
    if any(layer_tuple(output_layout, index) not in allowed_top_layers
           and not top.shapes(index).is_empty() for index in output_layout.layer_indexes()):
        raise AuditError("Unexpected non-auxiliary shapes appear in the wafer top cell.")
    return dimensions, output_layout, top


def verify_groups(manifest: dict[str, Any], plan: dict[str, Any], top: kdb.Cell | None = None) -> None:
    """Bind group records to chip identities, poses, column assignments and GDS."""
    groups = manifest.get("groups", [])
    if not isinstance(groups, list) or groups != plan.get("groups", []):
        raise AuditError("Manifest and plan groups differ or are malformed.")
    if not groups:
        if top is not None and top.property(127) is not None:
            raise AuditError("Unexpected GDS layout group witness.")
        return

    chips = {row["id"]: row for row in plan["chips"]}
    claimed: set[str] = set()
    group_ids: set[str] = set()
    for group in groups:
        if not isinstance(group, dict):
            raise AuditError("Malformed group record.")
        group_id = group.get("id")
        if not isinstance(group_id, str) or not group_id.strip() or group_id in group_ids:
            raise AuditError("Group ID is missing or repeated.")
        group_ids.add(group_id)
        members = group.get("members")
        if not isinstance(members, list) or len(members) < 2:
            raise AuditError("A declared group must contain at least two members.")
        rotation = group.get("rot")
        if type(rotation) is not int or rotation not in range(4):
            raise AuditError(f"Invalid group rotation: {group_id}.")
        columns = set()
        for member in members:
            if not isinstance(member, dict):
                raise AuditError("Malformed group member.")
            chip_id = member.get("chip_id")
            chip = chips.get(chip_id)
            if chip is None or chip_id in claimed:
                raise AuditError("Group member is missing, repeated, or unknown.")
            claimed.add(chip_id)
            columns.add(chip.get("col_id"))
            for key in ("raw_source", "source_sha256"):
                if member.get(key) != chip.get(key):
                    raise AuditError(f"Group member {key} differs for {chip_id}.")
            local_rotation = member.get("rot")
            if type(local_rotation) is not int or local_rotation not in range(4):
                raise AuditError(f"Invalid group member rotation: {chip_id}.")
            dx, dy = float(member["dx_um"]), float(member["dy_um"])
            for _ in range(rotation):
                dx, dy = -dy, dx
            expected = float(group["x_um"]) + dx, float(group["y_um"]) + dy
            if ((rotation + local_rotation) % 4 != chip["rot"]
                    or any(not math.isclose(value, float(chip[axis]), rel_tol=0, abs_tol=1e-8)
                           for axis, value in zip(("x", "y"), expected))):
                raise AuditError(f"Group transform differs for {chip_id}.")
        if len(columns) != 1:
            raise AuditError(f"Group members must share a column: {group_id}.")
    if top is not None and top.property(127) != canonical_digest(groups):
        raise AuditError("GDS layout group witness differs from manifest groups.")


# Coordinates are integer GDS ticks. A segment is stored left to right.
_Segment = tuple[int, int, int, int]


@dataclass(slots=True)
class _EdgeNode:
    bounds: tuple[int, int, int, int]
    size: int
    children: tuple[_EdgeNode, ...] = ()
    edges: tuple[_Segment, ...] = ()


@dataclass(frozen=True, slots=True)
class _SpacingWitness:
    x: Fraction
    lower_edge: _Segment
    upper_edge: _Segment


def _spacing_edges(region: kdb.Region) -> list[_Segment]:
    edges = []
    for polygon in region.each_merged():
        for edge in polygon.each_edge():
            a, b = edge.p1, edge.p2
            if a.x != b.x:
                if a.x > b.x:
                    a, b = b, a
                edges.append((a.x, a.y, b.x, b.y))
    return edges


def _edge_tree(edges: list[_Segment]) -> _EdgeNode:
    bounds = (min(e[0] for e in edges), min(min(e[1], e[3]) for e in edges),
              max(e[2] for e in edges), max(max(e[1], e[3]) for e in edges))
    size = len(edges)
    if size <= 8:
        return _EdgeNode(bounds, size, edges=tuple(edges))
    # Median spatial subdivision leaves no segment out of either subtree.
    axis = int(bounds[3] - bounds[1] > bounds[2] - bounds[0])
    edges.sort(key=lambda edge: edge[axis] + edge[axis + 2])
    half = size // 2
    return _EdgeNode(bounds, size, children=(_edge_tree(edges[:half]), _edge_tree(edges[half:])))


def _height_numerator(edge: _Segment, x: int) -> int:
    x0, y0, x1, y1 = edge
    return y0 * (x1 - x) + y1 * (x - x0)


def _region_same_x_measurement(
    lower: kdb.Region, upper: kdb.Region,
) -> tuple[Fraction | None, str | None, _SpacingWitness | None]:
    """Search pairs of boundary segments using spatial bounds and exact distances."""
    if lower.is_empty() or upper.is_empty():
        return None, "empty_layer_geometry", None
    a, b = lower.bbox(), upper.bbox()
    if min(a.right, b.right) <= max(a.left, b.left):
        return None, "no_common_x", None
    if not (lower & upper).is_empty():
        return Fraction(0), None, None
    lower_edges, upper_edges = _spacing_edges(lower), _spacing_edges(upper)
    if not lower_edges or not upper_edges:
        return None, "no_common_x", None

    # Node boxes provide lower bounds only. Every accepted minimum comes
    # from real overlapping-X segments, with endpoint comparisons in integers.
    pending = []
    sequence = count()
    best_num = None
    best_den = 1
    witness = None

    def enqueue(first: _EdgeNode, second: _EdgeNode) -> None:
        x0, y0, x1, y1 = first.bounds
        u0, v0, u1, v1 = second.bounds
        if min(x1, u1) <= max(x0, u0):
            return
        bound = max(0, v0 - y1, y0 - v1)
        if best_num is None or bound * best_den < best_num:
            heapq.heappush(pending, (bound, first.size + second.size, next(sequence), first, second))

    enqueue(_edge_tree(lower_edges), _edge_tree(upper_edges))
    while pending:
        bound, _, _, first, second = heapq.heappop(pending)
        if best_num is not None and bound * best_den >= best_num:
            break
        if first.children and first.size >= second.size:
            for child in first.children:
                enqueue(child, second)
            continue
        if second.children:
            for child in second.children:
                enqueue(first, child)
            continue
        for lo in first.edges:
            for hi in second.edges:
                left, right = max(lo[0], hi[0]), min(lo[2], hi[2])
                if right <= left:
                    continue
                lo_dx, hi_dx = lo[2] - lo[0], hi[2] - hi[0]
                denominator = lo_dx * hi_dx
                at_left = _height_numerator(lo, left) * hi_dx - _height_numerator(hi, left) * lo_dx
                at_right = _height_numerator(lo, right) * hi_dx - _height_numerator(hi, right) * lo_dx
                # The signed separation is affine on the shared interval.
                # A root gives contact; otherwise one endpoint minimizes it.
                if at_left * at_right <= 0:
                    x = (Fraction(left) if at_left == 0 else
                         Fraction(left * at_right - right * at_left, at_right - at_left))
                    return Fraction(0), None, _SpacingWitness(x, lo, hi)
                numerator, x = min((abs(at_left), left), (abs(at_right), right))
                if best_num is None or numerator * best_den < best_num * denominator:
                    best_num, best_den = numerator, denominator
                    witness = x, lo, hi
    if witness is None:
        return None, "no_common_x", None
    x, lo, hi = witness
    return Fraction(best_num, best_den), None, _SpacingWitness(Fraction(x), lo, hi)


def _region_same_x_gap(lower: kdb.Region, upper: kdb.Region) -> tuple[float | None, str | None]:
    gap, reason, _ = _region_same_x_measurement(lower, upper)
    return (float(gap) if gap is not None else None), reason


def verify_column_spacing(manifest: dict[str, Any], layout: kdb.Layout,
                          top: kdb.Cell, plan: dict[str, Any]) -> dict[str, Any] | None:
    """Independently reproduce the spacing report from serialized GDS wrappers."""
    readback = manifest.get("readback", {})
    if "column_spacing" not in readback:
        if manifest.get("engine_version") not in (None, PRE_EXTENSION_VERSION):
            raise AuditError("Manifest is missing readback.column_spacing.")
        return None
    recorded = readback["column_spacing"]
    columns = recorded.get("columns") if isinstance(recorded, dict) else None
    selected = plan.get("column_spacing_layers", [])
    if (not isinstance(columns, list) or type(recorded.get("schema_version")) is not int
            or recorded["schema_version"] != 1 or recorded.get("layers") != selected):
        raise AuditError("Column spacing readback schema or selected layers differ.")
    dbu = float(layout.dbu)
    recorded_dbu = recorded.get("dbu_um")
    if type(recorded_dbu) not in (int, float) or not math.isclose(recorded_dbu, dbu, rel_tol=0, abs_tol=1e-15):
        raise AuditError("Column spacing readback DBU differs from written GDS.")

    layer_indexes = [index for pair in selected if (index := layout.find_layer(*pair)) is not None]
    wrappers = {inst.cell.name: inst.cell for inst in top.each_inst()}
    members = {}
    for row in manifest["placements"]:
        if row.get("col_id") is None:
            continue
        cell = wrappers.get(row["cell"])
        if cell is None:
            raise AuditError("Column spacing wrapper is missing.")
        box = cell.bbox()
        members.setdefault(row["col_id"], []).append((row["id"], cell, box, box.bottom + box.top))

    actual = {"schema_version": 1, "dbu_um": dbu, "layers": selected, "columns": []}
    for column in plan["col_boxes"]:
        ordered = sorted(members.get(column["id"], []), key=lambda item: (item[3], item[0]))
        pairs = []
        previous = None
        for low, high in zip(ordered, ordered[1:]):
            clearance = None
            reason = "no_layers_selected"
            if selected:
                lower = previous if previous is not None else kdb.Region()
                upper = kdb.Region()
                for index in layer_indexes:
                    if previous is None:
                        lower += source_region(low[1], index)
                    upper += source_region(high[1], index)
                previous = upper
                clearance, reason = _region_same_x_gap(lower, upper)
                if clearance is not None:
                    clearance *= dbu
            pairs.append({
                "lower_chip_id": low[0], "upper_chip_id": high[0],
                "center_pitch_um": (high[3] - low[3]) * dbu / 2,
                "bbox_gap_um": (high[2].bottom - low[2].top) * dbu,
                "same_x_clearance_um": clearance, "reason": reason,
            })
        reason = "empty_column" if not ordered else "single_member" if len(ordered) == 1 else None
        actual["columns"].append({
            "col_id": column["id"], "name": column["name"], "reason": reason, "pairs": pairs,
        })

    if len(columns) != len(actual["columns"]):
        raise AuditError("Column spacing column count differs.")
    for want, got in zip(actual["columns"], columns):
        if not isinstance(got, dict) or any(
                key not in got or want[key] != got[key] for key in ("col_id", "name", "reason")):
            raise AuditError("Column spacing identity or empty reason differs.")
        if not isinstance(got.get("pairs"), list) or len(want["pairs"]) != len(got["pairs"]):
            raise AuditError("Column spacing pair count differs.")
        for expected, claim in zip(want["pairs"], got["pairs"]):
            if not isinstance(claim, dict):
                raise AuditError("Malformed column spacing pair.")
            for key, value in expected.items():
                if key not in claim:
                    raise AuditError(f"Column spacing {key} is missing.")
                stated = claim[key]
                if isinstance(value, float):
                    matches = type(stated) in (int, float) and math.isclose(
                        stated, value, rel_tol=0, abs_tol=dbu + 1e-9)
                else:
                    matches = stated == value
                if not matches:
                    raise AuditError(f"Column spacing {key} differs from written GDS.")
    return actual


def verify_optional_title(manifest: dict[str, Any], layout: kdb.Layout,
                          top: kdb.Cell, plan: dict[str, Any]) -> None:
    declared = manifest.get("readback", {}).get("title")
    pair = manifest.get("auxiliary_layers", {}).get("title")
    if not manifest.get("write_title_to_gds", False):
        if pair is not None:
            raise AuditError("Unexpected title auxiliary layer while GDS title writing is disabled.")
        if declared is not None:
            raise AuditError("Title readback exists while GDS title writing is disabled.")
        return
    if not isinstance(pair, (list, tuple)) or len(pair) != 2:
        raise AuditError("Title auxiliary layer is missing.")
    index = layout.find_layer(*pair)
    shapes = list(top.shapes(index).each()) if index is not None else []
    title = plan.get("mask_title")
    if manifest.get("mask_title") != title:
        raise AuditError("Manifest mask title differs from verified plan.")
    if (len(shapes) != 1 or not shapes[0].is_text() or shapes[0].text.string != title
            or any(not cell.shapes(index).is_empty() for cell in layout.each_cell()
                   if cell.cell_index() != top.cell_index())):
        raise AuditError("Optional GDS title text or uniqueness differs.")
    text = shapes[0].text
    anchor_y = round(float(manifest["wafer"]["diameter_mm"]) * 500 * .91 / layout.dbu)
    if text.trans.disp != kdb.Vector(0, anchor_y):
        raise AuditError("Optional GDS title world coordinate differs.")
    expected = kdb.Text(title, kdb.Trans(0, anchor_y))
    expected.halign = kdb.Text.HAlignCenter
    expected.valign = kdb.Text.VAlignCenter
    if text != expected:
        raise AuditError("Optional GDS title alignment or transform differs.")
    if (not isinstance(declared, dict) or declared.get("content") != title
            or declared.get("layer") != list(pair)):
        raise AuditError("Title readback content or layer differs.")
    for axis, position in (("x_um", 0.0), ("y_um", anchor_y * layout.dbu)):
        value = declared.get(axis)
        if type(value) not in (int, float) or not math.isclose(
                value, position, rel_tol=0, abs_tol=layout.dbu / 2 + 1e-9):
            raise AuditError("Title readback coordinate differs from written GDS.")


def safety_polygon(radius_um: float, dbu: float, vertices: int = 2048) -> kdb.Polygon:
    radius = radius_um / dbu
    points = [kdb.Point(round(radius * math.cos(2 * math.pi * index / vertices)),
                        round(radius * math.sin(2 * math.pi * index / vertices)))
              for index in range(vertices)]
    return kdb.Polygon(points)


def get_region(layout: kdb.Layout, cell: kdb.Cell, pair: tuple[int, int],
               *, recursive: bool = True) -> kdb.Region:
    index = layout.find_layer(*pair)
    if index is None:
        return kdb.Region()
    if recursive:
        return source_region(cell, index)
    return kdb.Region(cell.shapes(index))


def recorded_safe_region(layout: kdb.Layout, top: kdb.Cell,
                         manifest: dict[str, Any]) -> kdb.Region:
    """Rebuild the exported safety disk from its closed circular GDS path."""
    pair = tuple(manifest["auxiliary_layers"]["safe"])
    index = layout.find_layer(*pair)
    if index is None:
        raise AuditError("Safe circle layer is missing for coverage measurement.")
    shapes = list(top.shapes(index).each())
    if len(shapes) != 1 or not shapes[0].is_path():
        raise AuditError("Safe circle cannot be reconstructed from one GDS path.")
    points = list(shapes[0].path.each_point())
    if len(points) < 4 or points[0] != points[-1]:
        raise AuditError("Safe circle path has unexpected resolution or closure.")
    return kdb.Region(kdb.Polygon(points[:-1]))


def independently_measure_coverage(layout: kdb.Layout, top: kdb.Cell,
                                   manifest: dict[str, Any]) -> dict[str, Any]:
    fill = manifest["fill"]
    fill_pair = manifest.get("fill_layer")
    source_layers = sorted({tuple(pair) for row in manifest["inputs"] for pair in row["layers"]})
    selected = source_layers if fill["measure_layers"] is None else [tuple(row) for row in fill["measure_layers"]]
    radius = float(manifest["context"]["safe_radius_um"])
    safe_area = zone_limits(manifest.get("wafer", {}), radius)[3]
    safe_region = recorded_safe_region(layout, top, manifest)
    original = kdb.Region()
    by_layer = []
    for pair in sorted(set(selected)):
        area_region = get_region(layout, top, pair) & safe_region
        area = area_region.area() * layout.dbu**2
        by_layer.append({"layer": list(pair), "area_um2": float(area),
                         "ratio": area / safe_area if radius else None})
        original += area_region
    fill_region = (kdb.Region() if fill_pair is None
                   else get_region(layout, top, tuple(fill_pair), recursive=False))
    # verify_fill independently rejects any vertex outside the disk.
    clipped_fill = fill_region
    original_area = original.area() * layout.dbu**2
    if fill_pair is None:
        # Without fill the already measured original is the full layer union.
        # Keep this independent, whole-layout measurement even in this case.
        fill_area = overlap_area = 0.0
        union_area = original_area
    else:
        fill_area = clipped_fill.area() * layout.dbu**2
        overlap_area = (original & clipped_fill).area() * layout.dbu**2
        union_area = (original | clipped_fill).area() * layout.dbu**2
    return {
        "safe_um2": safe_area, "original_um2": float(original_area),
        "fill_um2": float(fill_area), "overlap_um2": float(overlap_area),
        "union_um2": float(union_area),
        "original_ratio": original_area / safe_area if safe_area else None,
        "fill_ratio": fill_area / safe_area if safe_area else None,
        "union_ratio": union_area / safe_area if safe_area else None,
        "fill_share": fill_area / union_area if union_area else None,
        "by_layer": by_layer,
    }


def verify_fill_pattern(layout: kdb.Layout, top: kdb.Cell,
                        layer_index: int, fill: dict[str, Any]) -> None:
    # Clipping destroys the centre and aspect ratio of a row fragment.
    # Project its vertices onto the row normal and check the full interval
    # against one origin-locked strip, including any staggered dash limits.
    pattern = fill["pattern"]
    dbu = layout.dbu
    if pattern not in {"horizontal", "vertical", "staggered", "diagonal"}:
        raise AuditError("Unknown fill pattern.")
    diagonal = pattern == "diagonal"
    factor = math.sqrt(2) if diagonal else 1.0
    pitch = float(fill["pitch_um"]) / dbu * factor
    width = round(float(fill["width_um"]) / dbu * factor)
    if width <= 0 or pitch <= width:
        raise AuditError("Invalid fill strip width or pitch.")
    seen = False
    for shape in top.shapes(layer_index).each():
        if not (shape.is_box() or shape.is_polygon() or shape.is_simple_polygon() or shape.is_path()):
            raise AuditError("Fill must contain mask geometry only.")
        bounds = shape.bbox()
        if diagonal:
            phases = [p.y - p.x for p in shape.polygon.each_point_hull()]
            low, high = min(phases), max(phases)
        elif pattern == "vertical":
            low, high = bounds.left, bounds.right
        else:
            low, high = bounds.bottom, bounds.top
        row = round((low + high) / (2 * pitch))
        start = round(row * pitch - width / 2) if diagonal else round(row * pitch) - width // 2
        # A diagonal cut can round the two vertex coordinates independently.
        tolerance = 2 if diagonal else 0
        if low < start - tolerance or high > start + width + tolerance:
            raise AuditError("Fill crosses a strip boundary or violates pitch.")
        if pattern == "staggered":
            period = float(fill["dash_um"]) / dbu
            length = round(period * float(fill["duty"]))
            if not 0 < length < round(period):
                raise AuditError("Invalid dash length.")
            shift = (row % 2) * 0.5
            column = round((bounds.left + bounds.right) / (2 * period) - shift)
            left = round((column + shift) * period) - length // 2
            if bounds.left < left or bounds.right > left + length:
                raise AuditError("Dash crosses the staggered pattern boundary.")
        seen = True
    if not seen:
        raise AuditError("Enabled fill layer is empty.")


def _verify_coverage_claim(expected: dict[str, Any], actual: dict[str, Any],
                           layout: kdb.Layout, area_tolerance: float | None) -> None:
    absolute = area_tolerance if area_tolerance is not None else max(
        layout.dbu**2 * 8, actual["safe_um2"] * 1e-10)
    for key in ("safe_um2", "original_um2", "fill_um2", "overlap_um2", "union_um2"):
        if key not in expected or not math.isclose(
                float(expected[key]), actual[key], rel_tol=1e-5, abs_tol=absolute):
            raise AuditError(f"Independent area differs for coverage.{key}.")
    for key in ("original_ratio", "fill_ratio", "union_ratio", "fill_share"):
        recorded, measured = expected.get(key), actual[key]
        if recorded is None or measured is None:
            if recorded is not measured:
                raise AuditError(f"Independent ratio differs for coverage.{key}.")
        elif not math.isclose(float(recorded), measured, rel_tol=1e-5, abs_tol=1e-9):
            raise AuditError(f"Independent ratio differs for coverage.{key}.")
    rows = expected.get("by_layer", [])
    if len(rows) != len(actual["by_layer"]):
        raise AuditError("Per-layer coverage row count differs.")
    for claimed, measured in zip(rows, actual["by_layer"]):
        if (claimed.get("layer") != measured["layer"]
                or not math.isclose(float(claimed["area_um2"]), measured["area_um2"],
                                    rel_tol=1e-5, abs_tol=absolute)
                or not math.isclose(float(claimed["ratio"]), measured["ratio"],
                                    rel_tol=1e-5, abs_tol=1e-9)):
            raise AuditError("Independent per-layer area differs.")


def verify_fill(layout: kdb.Layout, top: kdb.Cell, plan: dict[str, Any],
                manifest: dict[str, Any], area_tolerance: float | None) -> dict[str, Any]:
    fill = plan["fill"]
    pair = manifest.get("fill_layer")
    sources = {tuple(layer) for row in manifest["inputs"] for layer in row["layers"]}
    auxiliary = {tuple(layer) for layer in manifest["auxiliary_layers"].values()}
    if fill["enabled"]:
        if not isinstance(pair, list) or len(pair) != 2:
            raise AuditError("Enabled fill has no output layer.")
        fill_pair = tuple(pair)
        if fill_pair in sources or fill_pair in auxiliary:
            raise AuditError("Fill layer conflicts with source or auxiliary layer.")
        fill_index = layout.find_layer(*fill_pair)
        if fill_index is None:
            raise AuditError("Fill layer is absent from the output GDS.")
        verify_fill_pattern(layout, top, fill_index, fill)
    elif pair is not None:
        raise AuditError("Fill is disabled but an output fill layer is recorded.")

    # Recompute source coverage even when fill is off; null fill_layer only
    # means the actual fill region is empty, not that coverage is unavailable.
    actual = independently_measure_coverage(layout, top, manifest)
    expected = manifest.get("coverage")
    if fill["enabled"] and not isinstance(expected, dict):
        raise AuditError("Enabled fill has no recorded coverage.")
    if expected is not None:
        if not isinstance(expected, dict):
            raise AuditError("Coverage metadata must be an object or null.")
        _verify_coverage_claim(expected, actual, layout, area_tolerance)
    if not fill["enabled"]:
        if actual["fill_um2"] != 0 or actual["overlap_um2"] != 0:
            raise AuditError("Fill is disabled but actual fill geometry is present.")
        return {"enabled": False, "coverage": actual}

    fill_pair = tuple(pair)
    radius = float(manifest["context"]["safe_radius_um"])
    fill_region = get_region(layout, top, fill_pair, recursive=False)
    # The visible 2048-edge guide has longer chords than the mask clip.
    # The disk is convex, so checking every hull vertex also covers edges.
    radius2 = (radius / layout.dbu + 1e-6) ** 2
    xlim, ylim, bottom, _ = zone_limits(manifest.get("wafer", {}), radius)
    bounds = fill_region.bbox()
    if not bounds.empty() and (bounds.bottom*layout.dbu < -bottom - 1e-8
                               or bounds.top*layout.dbu > ylim + 1e-8
                               or max(abs(bounds.left), abs(bounds.right))*layout.dbu > xlim + 1e-8):
        raise AuditError("Fill extends outside the flat or exposure field.")
    for polygon in fill_region.each():
        if any(p.x * p.x + p.y * p.y > radius2 for p in polygon.each_point_hull()):
            raise AuditError("Fill extends outside the safety circle.")
    avoid_layers = sources if fill["avoid_layers"] is None else {
        tuple(layer) for layer in fill["avoid_layers"]
    }
    clearance = float(fill["clearance_um"])
    minimum = clearance_ticks(clearance, layout.dbu)
    for layer in sorted(avoid_layers):
        violation = first_violation(fill_region, get_region(layout, top, layer), minimum)
        if violation is not None:
            if violation["kind"] == "distance":
                numerator, denominator = violation["distance_squared_dbu2"]
                violation["distance_um"] = math.sqrt(numerator / denominator) * layout.dbu
            raise FillClearanceError({**violation, "source_layer": list(layer), "fill_layer": list(fill_pair),
                                      "requested_um": clearance, "dbu_um": layout.dbu, "minimum_dbu": minimum})
    protected_boxes = kdb.Region()
    for x0, y0, x1, y1 in manifest["context"].get("protected_boxes", []):
        protected = kdb.Box(math.floor((x0 - clearance) / layout.dbu),
                            math.floor((y0 - clearance) / layout.dbu),
                            math.ceil((x1 + clearance) / layout.dbu),
                            math.ceil((y1 + clearance) / layout.dbu))
        protected_boxes.insert(protected)
    if not (fill_region & protected_boxes).is_empty():
        raise AuditError("Fill enters an expanded protected box.")
    return {"enabled": True, "coverage": actual,
            "avoid_layers": [list(layer) for layer in sorted(avoid_layers)],
            "clearance_um": clearance, "clearance_minimum_dbu": minimum}


def check_area_stats(plan: dict[str, Any], manifest: dict[str, Any],
                     tolerance: float) -> dict[str, float]:
    radius = (float(plan["wafer"]["diameter_mm"]) / 2
              - float(plan["wafer"]["edge_exclusion_mm"])) * 1000
    safe = zone_limits(plan["wafer"], radius)[3]
    used = sum((float(row["bbox_um"][2]) - float(row["bbox_um"][0]))
               * (float(row["bbox_um"][3]) - float(row["bbox_um"][1]))
               for row in manifest["placements"])
    remaining = safe - used
    stats = manifest["stats"]
    for key, value in (("safe_area_um2", safe), ("used_area_um2", used),
                       ("remaining_area_um2", remaining)):
        recorded = stats.get(key)
        if recorded is None or not math.isclose(float(recorded), value,
                                                rel_tol=1e-12, abs_tol=max(1e-6, tolerance**2)):
            raise AuditError(f"Area statistic differs: stats.{key}")
    if remaining < -tolerance:
        raise AuditError("Remaining wafer area is negative.")
    ratio = used / safe if safe else None
    if ratio is not None and not math.isclose(float(stats["utilization"]), ratio,
                                               rel_tol=1e-12, abs_tol=1e-12):
        raise AuditError("BBox utilization differs from used/safe area.")
    return {"safe_area_um2": safe, "used_area_um2": used,
            "remaining_area_um2": remaining, "utilization": ratio}


def verify_source_coverage(plan: dict[str, Any], manifest: dict[str, Any],
                           inputs: Path) -> list[dict[str, str]]:
    placed = {(row["raw_source"], row["source_sha256"]) for row in manifest["placements"]}
    input_rows = manifest["inputs"]
    exported = {(row["raw_source"], row["source_sha256"]) for row in input_rows}
    if not exported or exported != placed or len(exported) != len(input_rows):
        raise AuditError("Manifest inputs must list each placed source exactly once.")

    catalog = catalog_sources(inputs)
    missing_placed = placed - catalog.keys()
    if missing_placed:
        raw, _ = min(missing_placed)
        raise AuditError(f"Placed source is missing, invalid or has a different SHA-256: {raw}")

    platform = plan["platform"]
    devices = platform.get("devices", [])
    if len({row["raw_source"] for row in devices}) != len(devices):
        raise AuditError("Duplicate platform device source path.")
    platform_keys = set()
    for row in devices:
        key = row["raw_source"], row["source_sha256"]
        if key not in catalog:
            raise AuditError(f"Platform device is not bound to an original GDS: {key[0]}")
        platform_keys.add(key)
        if key not in placed:
            access_rects(*catalog[key], platform, row, 0.0, 0.0, 0)
    if not placed <= platform_keys:
        raise AuditError("Platform device access/rotation bindings are missing for placed sources.")
    for row in plan.get("styles", []):
        if (row["raw_source"], row["source_sha256"]) not in catalog:
            raise AuditError(f"Source style is not bound to an original GDS: {row['raw_source']}")

    missing = sorted(catalog.keys() - placed)
    unplaced = manifest["stats"].get("unplaced")
    if type(unplaced) is not int or unplaced != len(missing):
        raise AuditError(f"stats.unplaced differs from input GDS catalog: expected {len(missing)}.")
    return [{"raw_source": raw, "source_sha256": sha} for raw, sha in missing]


def verify_plan_mirrors(plan: dict[str, Any], manifest: dict[str, Any]) -> None:
    version = manifest.get("engine_version")
    if not isinstance(version, str) or not version.strip():
        raise AuditError("Manifest engine version is missing or invalid.")

    # Only the known pre-extension format can omit its later witnesses.
    # Check the actual shape as well as its self-reported engine version.
    legacy = version == PRE_EXTENSION_VERSION
    if legacy and (
        any(field in plan or field in manifest for field in PLAN_EXTENSIONS)
        or any(field in manifest["readback"] for field in ("column_spacing", "title"))
        or "title" in manifest["auxiliary_layers"]
    ):
        raise AuditError("Legacy export contains extension fields.")
    for field in ("wafer", "platform", "fill"):
        if field not in plan or field not in manifest or plan[field] != manifest[field]:
            raise AuditError(f"Plan settings differ from manifest: {field}.")
    for field, expected_type in (("strategy", str), ("mask_title", str), ("styles", list)):
        if legacy and field not in manifest:
            continue
        if (field not in plan or field not in manifest
                or type(plan[field]) is not expected_type or plan[field] != manifest[field]):
            raise AuditError(f"Plan {field} differs from manifest or is missing or malformed.")
    for field, expected_type in PLAN_EXTENSIONS.items():
        if field not in plan and field not in manifest:
            continue
        if (field not in plan or field not in manifest
                or type(plan[field]) is not expected_type or type(manifest[field]) is not expected_type
                or plan[field] != manifest[field]):
            raise AuditError(f"Manifest {field} differs from verified plan or is missing.")


def check_export(manifest_path: Path, inputs: Path | None = None,
                 *, require_all: bool = False, tolerance_um: float = 1e-6,
                 area_tolerance_um2: float | None = None) -> dict[str, Any]:
    """Verify the export against the complete original input directory."""
    root = manifest_path.resolve().parent
    manifest = read_json(manifest_path)
    if manifest.get("format") != "wafer-studio.export/1":
        raise AuditError("Unsupported manifest format.")
    verify_artifacts(root, manifest)
    plan = read_json(root / "layout.wafer.json")
    if canonical_digest(plan) != manifest["plan_sha256"]:
        raise AuditError("Plan digest differs from manifest.")
    verify_plan_mirrors(plan, manifest)
    if canonical_digest({"engine_version": manifest["engine_version"], "plan": plan}) != manifest["preview_sha256"]:
        raise AuditError("Preview identity does not bind the delivered plan.")
    verify_plan_style(plan)
    inputs = inputs or root / "inputs"
    if not inputs.is_dir():
        raise AuditError("Input GDS folder is missing; pass --inputs.")
    if is_link(inputs):
        raise AuditError("Input GDS folder cannot be a filesystem link.")
    inputs = inputs.resolve()
    placements = manifest["placements"]
    stats = manifest["stats"]
    chips = {row["id"]: row for row in plan["chips"]}
    if not placements:
        raise AuditError("Export has no placements.")
    if (len(chips) != len(plan["chips"]) or len(placements) != len(chips)
            or {row["id"] for row in placements} != chips.keys()):
        raise AuditError("Plan and manifest chip counts or IDs differ.")
    if len({row["id"] for row in plan["col_boxes"]}) != len(plan["col_boxes"]):
        raise AuditError("Plan column IDs are not unique.")
    required_counts = {"placed": len(placements), "outside": 0, "overlaps": 0,
                       "gap_violations": 0, "platform_violations": 0}
    for name, expected in required_counts.items():
        recorded = stats.get(name)
        if type(recorded) is not int or recorded != expected:
            raise AuditError(f"Invalid export count: stats.{name}.")
    verify_csv(root / "placements.csv", placements, float(manifest["context"]["dbu_um"]))
    for row in placements:
        chip = chips[row["id"]]
        for key in ("raw_source", "source_sha256", "rot", "col_id", "color", "tags"):
            if chip.get(key) != row.get(key):
                raise AuditError(f"Plan and manifest {key} differ for {row['id']}.")
        for axis in ("x", "y"):
            if not math.isclose(float(chip[axis]), float(row[axis]), rel_tol=0,
                                abs_tol=float(manifest["context"]["dbu_um"]) / 2 + tolerance_um):
                raise AuditError(f"Plan and manifest coordinate differs for {row['id']}.")
    unplaced = verify_source_coverage(plan, manifest, inputs)
    dimensions, layout, top = verify_gds_sources(root, inputs, manifest, tolerance_um)
    verify_groups(manifest, plan, top)
    check_platform_rules(manifest, plan, dimensions, tolerance_um)
    areas = check_area_stats(plan, manifest, tolerance_um)
    fill = verify_fill(layout, top, plan, manifest, area_tolerance_um2)
    spacing = verify_column_spacing(manifest, layout, top, plan)
    verify_optional_title(manifest, layout, top, plan)
    if require_all and unplaced:
        paths = ", ".join(row["raw_source"] for row in unplaced)
        raise AuditError(f"Full coverage required. Unplaced sources ({len(unplaced)}): {paths}")
    result = {"ok": True, "manifest_sha256": manifest["manifest_sha256"],
              "placements": len(placements), "sources": len(manifest["inputs"]),
              "unplaced": len(unplaced), "unplaced_sources": unplaced,
              "geometry_xor": "empty per source instance and layer", **areas, "fill": fill}
    if spacing is not None:
        result["column_spacing"] = spacing
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description="Audit the four export files and original GDS inputs independently.")
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--inputs", type=Path,
                        help="Complete original GDS root (default: manifest directory/inputs)")
    parser.add_argument("--require-all", action="store_true",
                        help="Require at least one placement for every usable GDS in the input root")
    parser.add_argument("--tolerance-um", type=float, default=1e-6)
    parser.add_argument("--area-tolerance-um2", type=float)
    args = parser.parse_args()
    try:
        result = check_export(args.manifest, args.inputs,
                              require_all=args.require_all,
                              tolerance_um=args.tolerance_um,
                              area_tolerance_um2=args.area_tolerance_um2)
    except FillClearanceError as error:
        print(json.dumps({"ok": False, "code": "FILL_CLEARANCE", "error": str(error),
                          "clearance": error.details}, ensure_ascii=False))
        return 1
    except (AuditError, OSError, ValueError, KeyError, TypeError,
            AttributeError, RuntimeError, OverflowError) as error:
        print(json.dumps({"ok": False, "error": str(error)}, ensure_ascii=False))
        return 1
    print(json.dumps(result, ensure_ascii=False, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())


