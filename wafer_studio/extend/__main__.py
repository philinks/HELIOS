"""Prepare a new GDS with straight extensions at explicitly declared ports."""

import argparse
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from fractions import Fraction
import json
import os
from pathlib import Path
import sys
from tempfile import TemporaryDirectory

import klayout.db as db

from ..gds import fingerprints, layers, save_layout
from ..model import MAX_GDS_COORD, ValidationError, file_hash
from ..sources import is_link, read_path

MAX_PORTS = 256
SIDES = ("left", "right")
FIELDS = {"side", "layer", "datatype", "y_um", "width_um"}


class ExtensionError(ValidationError):
    pass


def fail(code, message):
    raise ExtensionError(message, code=code)


def decimal(value):
    try:
        if type(value) not in (Decimal, int, str):
            raise InvalidOperation
        value = Decimal(value)
        if not value.is_finite() or abs(value) > 10**9 or (value and abs(value) < Decimal("1e-15")):
            raise InvalidOperation
        if len(value.as_tuple().digits) > 32:
            raise InvalidOperation
        return Fraction(value) if value else Fraction(0)
    except (InvalidOperation, ValueError) as error:
        raise ExtensionError("Expected a finite micrometre value in the supported range.",
                             code="INVALID_NUMBER") from error


def exact_grid(value, grid, message):
    steps = value / grid
    if steps.denominator != 1:
        fail("OFF_GRID", message)
    if abs(steps.numerator) > MAX_GDS_COORD:
        fail("GRID_OVERFLOW", "A coordinate exceeds the GDSII signed grid range.")
    return steps.numerator


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            fail("INVALID_PORTS", "Duplicate key in the ports JSON.")
        result[key] = value
    return result


def read_ports(path):
    try:
        with path.open("rb") as stream:
            data = stream.read(65537)
        if len(data) > 65536:
            fail("INVALID_PORTS", "The ports JSON exceeds 64 KiB.")
        settings = json.loads(data.decode("utf-8-sig"), parse_float=Decimal, object_pairs_hook=unique_object)
    except (UnicodeError, ValueError, RecursionError) as error:
        if isinstance(error, ExtensionError):
            raise
        raise ExtensionError("The ports file must contain valid UTF-8 JSON.", code="INVALID_PORTS") from error
    if (not isinstance(settings, dict) or set(settings) != {"ports"}
            or not isinstance(settings["ports"], list) or not 1 <= len(settings["ports"]) <= MAX_PORTS):
        fail("INVALID_PORTS", "Provide a ports array with one to 256 explicit port records.")
    return settings["ports"]


@dataclass(frozen=True)
class Port:
    side: str
    layer: tuple
    low: int
    high: int


def parse_ports(rows, source):
    bounds = source.cell.bbox()
    centre_y = Fraction(bounds.bottom + bounds.top, 2)
    ports = []
    for row in rows:
        if not isinstance(row, dict) or set(row) != FIELDS or row["side"] not in SIDES:
            fail("INVALID_PORTS", "Every port needs side, layer, datatype, y_um and width_um.")
        layer = row["layer"], row["datatype"]
        if any(type(number) is not int or not 0 <= number <= 65535 for number in layer):
            fail("INVALID_PORTS", "Layer and datatype must be integers from 0 to 65535.")
        y = decimal(row["y_um"])
        width = decimal(row["width_um"])
        if width <= 0:
            fail("INVALID_PORTS", "Port width must be positive.")
        middle = y + centre_y * source.grid
        message = "Both port edges must land on the source DBU grid."
        low = exact_grid(middle - width / 2, source.grid, message)
        high = exact_grid(middle + width / 2, source.grid, message)
        if low < bounds.bottom or high > bounds.top:
            fail("PORT_OUTSIDE", "A port interval leaves the original top-cell bounds.")
        ports.append(Port(row["side"], layer, low, high))
    if {port.side for port in ports} != set(SIDES):
        fail("MISSING_SIDE", "Symmetric extension requires at least one explicit port on each side.")
    intervals = {}
    for port in sorted(ports, key=lambda p: (p.side, p.layer, p.low, p.high)):
        key = port.side, port.layer
        if key in intervals and port.low <= intervals[key]:
            fail("PORT_OVERLAP", "Port intervals on one side and layer must be distinct and separated.")
        intervals[key] = port.high
    return ports


def check_contacts(source, ports):
    bounds = source.cell.bbox()
    by_side_layer = {}
    for port in ports:
        index = source.layout.find_layer(*port.layer)
        if index is None:
            fail("WRONG_LAYER", "The requested port layer/datatype is absent from the source.")
        left = port.side == "left"
        x = bounds.left if left else bounds.right
        x0, x1 = (x, x + 1) if left else (x - 1, x)
        key = port.side, port.layer
        if key not in by_side_layer:
            strip = db.Box(x0, bounds.bottom, x1, bounds.top)
            geometry = db.Region(source.cell.begin_shapes_rec_touching(index, strip)).merged()
            edges = list(geometry.edges().each())
            segments = sorted((min(edge.p1.y, edge.p2.y), max(edge.p1.y, edge.p2.y))
                              for edge in edges if edge.p1.x == edge.p2.x == x)
            merged = []
            for a, b in segments:
                if merged and a <= merged[-1][1]:
                    merged[-1][1] = max(merged[-1][1], b)
                else:
                    merged.append([a, b])
            walls = {edge.p1.y for edge in edges if edge.p1.y == edge.p2.y
                     and min(edge.p1.x, edge.p2.x) <= x0 and max(edge.p1.x, edge.p2.x) >= x1}
            by_side_layer[key] = geometry, merged, walls
        geometry, segments, walls = by_side_layer[key]
        contact = db.Region(db.Box(x0, port.low, x1, port.high))
        if ([port.low, port.high] not in segments or not {port.low, port.high} <= walls
                or not (contact - geometry).is_empty()):
            fail("PORT_NOT_CONNECTED",
                 "A port must exactly match one exposed vertical face with horizontal walls over at least one inward DBU.")


def cell_signatures(layout):
    memo = {}
    return {cell.name: fingerprints(cell, 1, memo) for cell in layout.each_cell()}


def normalized_source_signatures(source, scale):
    memo = {}
    return {cell.name: fingerprints(cell, scale, memo) for cell in source.layout.each_cell()}


def direct_boxes(top):
    result = []
    layout = top.layout()
    for index in layout.layer_indexes():
        info = layout.get_info(index)
        for shape in top.shapes(index).each():
            if not shape.is_box() or shape.properties():
                fail("READBACK_MISMATCH", "Readback contains unexpected direct top-cell geometry.")
            box = shape.box
            result.append((info.layer, info.datatype, box.left, box.bottom, box.right, box.top))
    return sorted(result)


def assemble(source, ports, target_steps, staged):
    bounds = source.cell.bbox()
    centre_ticks = (bounds.left + bounds.right, bounds.bottom + bounds.top)
    scale = 2 if any(value % 2 for value in (*centre_ticks, target_steps)) else 1
    grid = source.grid / scale
    target_edge = target_steps * scale // 2
    offset = tuple(-value * scale // 2 for value in centre_ticks)
    if max(target_edge, *map(abs, offset), bounds.height() * scale // 2) > MAX_GDS_COORD:
        fail("GRID_OVERFLOW", "Centring or extending the GDS would overflow its signed grid.")
    original = normalized_source_signatures(source, scale)
    layout = db.Layout()
    layout.dbu = float(grid)
    core = layout.create_cell(source.cell.name)
    core.copy_tree(source.cell)
    for original_cell in source.layout.each_cell():
        copied_cell = layout.cell(original_cell.name)
        if copied_cell is not None:
            copied_cell.set_properties(original_cell.properties())
    top = layout.create_cell(layout.unique_cell_name("PORT_EXTENDED"))
    top.insert(db.CellInstArray(core.cell_index(), db.Trans(*offset)))
    shapes = []
    for port in ports:
        left = port.side == "left"
        source_edge = (bounds.left if left else bounds.right) * scale + offset[0]
        x0, x1 = (-target_edge, source_edge) if left else (source_edge, target_edge)
        y0, y1 = (k * scale + offset[1] for k in (port.low, port.high))
        layer = layout.layer(*port.layer)
        top.shapes(layer).insert(db.Box(x0, y0, x1, y1))
        shapes.append((*port.layer, x0, y0, x1, y1))
    save_layout(layout, staged)
    result = read_path(staged)
    roots = list(result.cell.each_inst())
    signatures = cell_signatures(result.layout)
    signatures.pop(result.cell.name)
    y_edge = bounds.height() * scale // 2
    final_bounds = (result.cell.bbox().left, result.cell.bbox().bottom,
                    result.cell.bbox().right, result.cell.bbox().top)
    if (result.grid != grid or result.cell.name != top.name or len(roots) != 1
            or roots[0].cell.name != source.cell.name or roots[0].is_complex()
            or roots[0].is_regular_array() or roots[0].trans != db.Trans(*offset)
            or signatures != original or layers(result.layout) != layers(source.layout)
            or direct_boxes(result.cell) != sorted(shapes)
            or final_bounds != (-target_edge, -y_edge, target_edge, y_edge)):
        fail("READBACK_MISMATCH", "Readback failed the hierarchy, layer, transform, or extension check.")

    return dict(output_dbu_um=float(grid), added_boxes=len(shapes), output_center_um=[0, 0],
                output_sha256=result.sha256)


def extend(source_path, target_path, ports_path, target):
    if source_path.suffix.lower() != ".gds" or target_path.suffix.lower() != ".gds":
        fail("INVALID_PATH", "Input and output must both end in .gds.")
    if target_path.exists() or is_link(target_path):
        fail("OUTPUT_EXISTS", "The output already exists. Choose a new GDS filename.")
    if not target_path.parent.is_dir():
        fail("INVALID_PATH", "The output directory must already exist.")
    source = read_path(source_path)
    width = source.cell.bbox().width()
    target_steps = exact_grid(decimal(target), source.grid, "Target width must land on the source DBU grid.")
    if target_steps <= width:
        fail("TARGET_TOO_SMALL", "Target width must be strictly greater than the source bbox width.")
    ports = parse_ports(read_ports(ports_path), source)
    check_contacts(source, ports)
    with TemporaryDirectory(prefix=".port-extend-", dir=target_path.parent) as directory:
        stage = Path(directory) / "derived.gds"
        result = assemble(source, ports, target_steps, stage)
        if file_hash(source_path) != source.sha256:
            fail("SOURCE_CHANGED", "The input GDS changed during verification. Retry with a stable input.")
        try:
            # Publish a completely verified file without any overwrite window.
            os.link(stage, target_path)
        except FileExistsError as error:
            raise ExtensionError("The output appeared during processing. Choose a new GDS filename.",
                                 code="OUTPUT_EXISTS") from error
        except OSError as error:
            raise ExtensionError("Could not publish the verified GDS. Use a writable volume that supports hard links.",
                                 code="PUBLISH_FAILED") from error
    return dict(ok=True, source_sha256=source.sha256, input_dbu_um=float(source.grid),
                input_width_um=float(width * source.grid), target_width_um=float(target_steps * source.grid),
                per_side_extension_um=float((target_steps - width) * source.grid / 2),
                readback_verified=True, **result)


class LocalArgumentParser(argparse.ArgumentParser):
    def error(self, message):
        print(json.dumps(dict(ok=False, code="INVALID_ARGUMENTS",
                              error="Supply --input, --output, --ports and --target-width-um. See --help.")))
        self.exit(2)


def main():
    parser = LocalArgumentParser(description="Extend explicitly declared horizontal GDS ports with straight boxes.")
    for name in ("input", "output", "ports"):
        parser.add_argument(f"--{name}", type=Path, required=True)
    parser.add_argument("--target-width-um", required=True)
    args = parser.parse_args()
    try:
        result = extend(args.input, args.output, args.ports, args.target_width_um)
    except ValidationError as error:
        result = dict(ok=False, code=getattr(error, "code", "INVALID_GDS"), error=str(error))
    except (OSError, RuntimeError, RecursionError):
        result = dict(ok=False, code="PROCESS_FAILED", error="Could not access or process the local GDS or ports file.")
    print(json.dumps(result, ensure_ascii=True, allow_nan=False, sort_keys=True))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
