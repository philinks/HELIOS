"""Read GDS inputs and derive a content-bound catalog for display."""

from dataclasses import dataclass
from fractions import Fraction
from hashlib import sha256
from os import fstat
from pathlib import Path
import stat

import klayout.db as db

from .model import ValidationError, source_key

MAX_GDS_BYTES = 128 * 1024 * 1024
MAX_CONTOUR_POINTS = 40_000
MAX_CONTOUR_CELLS = 1024
MAX_CONTOUR_REFERENCES = 4096
MAX_CONTOUR_DEPTH = 64
MAX_LAYER_BOXES = 1024
MAX_LAYER_VISITS = 40_000
MAX_FLAT_CELL_VISITS = 4096
EXPANDED_COUNT_LIMIT = 1_000_001
CONTOUR_SHAPES = db.Shapes.SBoxes | db.Shapes.SPaths | db.Shapes.SPolygons


def is_link(path):
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_file_attributes", 0) & 0x400)


def safe_child(root, relative):
    path = root
    for part in relative.split("/"):
        path = path / part
        if is_link(path):
            raise ValidationError(f"Links are not allowed for {relative}.")
    if not path.resolve().is_relative_to(root):
        raise ValidationError("Path escapes the workspace directory.")
    return path


def input_path(root, raw):
    return safe_child(root, source_key(raw))


def gds_files(root):
    for directory, children, names in root.walk(follow_symlinks=False):
        children[:] = sorted(name for name in children if not is_link(directory / name))
        for name in sorted(names):
            path = directory / name
            if path.suffix.lower() == ".gds":
                yield path.relative_to(root).as_posix()


@dataclass
class Source:
    layout: db.Layout
    cell: db.Cell
    sha256: str

    @property
    def grid(self):
        return Fraction(str(self.layout.dbu)).limit_denominator(10**12)


def source_bytes(path):
    if not path.is_file():
        raise ValidationError("GDS file is missing.")
    with path.open("rb") as stream:
        info = fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise ValidationError("GDS file is missing.")
        size = info.st_size
        if size > MAX_GDS_BYTES:
            raise ValidationError("GDS exceeds the 128 MiB input limit.")
        data = stream.read(size)
        if len(data) != size or stream.read(1):
            if len(data) == MAX_GDS_BYTES:
                raise ValidationError("GDS exceeds the 128 MiB input limit.")
            raise ValidationError("GDS file size changed since it was opened.")
    # GDSII begins with a six-byte HEADER record followed by its version.
    if not data.startswith(b"\x00\x06\x00\x02"):
        raise ValidationError("File does not have a GDSII header.")
    return data


def read_source(data):
    if len(data) > MAX_GDS_BYTES:
        raise ValidationError("GDS exceeds the 128 MiB input limit.")
    if not data.startswith(b"\x00\x06\x00\x02"):
        raise ValidationError("File does not have a GDSII header.")
    layout = db.Layout()
    try:
        layout.read_bytes(data)
        roots = list(layout.top_cells())
        if len(roots) != 1:
            raise ValidationError("GDS must have exactly one top cell.")
        cell = roots[0]
        bounds = cell.bbox()
        if bounds.empty() or bounds.left == bounds.right or bounds.bottom == bounds.top:
            raise ValidationError("GDS top cell must have a positive-area bounding box.")
        source = Source(layout, cell, sha256(data).hexdigest())
        if source.grid <= 0:
            raise ValidationError("GDS DBU is too small or invalid.")
        return source
    except RuntimeError as error:
        raise ValidationError("GDS could not be parsed.") from error


def read_path(path):
    return read_source(source_bytes(path))


def bound_source(root, raw, expected):
    data = source_bytes(input_path(root, raw))
    if sha256(data).hexdigest() != expected:
        raise ValidationError("GDS content changed since the plan was bound.")
    return read_source(data)


def box_coordinates(box, dbu, center=(0, 0)):
    cx, cy = center
    return [(box.left - cx) * dbu, (box.bottom - cy) * dbu,
            (box.right - cx) * dbu, (box.top - cy) * dbu]


def box_contour(coords):
    x0, y0, x1, y1 = coords
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]]


def closed_ring(points, dbu, center=(0, 0)):
    cx, cy = center
    line = [[(point.x - cx) * dbu, (point.y - cy) * dbu] for point in points]
    if line:
        line.append(line[0])
    return line


def instance_placement(instance, dbu):
    trans = instance.dcplx_trans
    u, v = trans * db.DVector(1, 0), trans * db.DVector(0, 1)
    matrix = [u.x, u.y, v.x, v.y, trans.disp.x, trans.disp.y]
    if not instance.is_regular_array():
        return matrix, [1, 1, 0, 0, 0, 0]
    a, b = instance.a, instance.b
    return matrix, [instance.na, instance.nb, a.x * dbu, a.y * dbu, b.x * dbu, b.y * dbu]


class ContourLimit(Exception):
    pass


def contour_hierarchy(source, layers, center):
    """Serialize each reachable cell once, with bounds on geometry and traversal."""
    dbu = source.layout.dbu
    cells, by_index, metrics = [], {}, {}
    points = references = 0

    def visit(cell, level):
        nonlocal points, references
        if level > MAX_CONTOUR_DEPTH:
            raise ContourLimit()
        key = cell.cell_index()
        if key in by_index:
            if key not in metrics or level + metrics[key][2] - 1 > MAX_CONTOUR_DEPTH:
                raise ContourLimit()
            return by_index[key]
        if len(cells) >= MAX_CONTOUR_CELLS or (len(cells) + 1) * len(layers) > MAX_LAYER_VISITS:
            raise ContourLimit()
        index = by_index[key] = len(cells)
        bounds = cell.bbox()
        entry = dict(bbox=None if bounds.empty() else box_coordinates(bounds, dbu), layers=[], instances=[])
        cells.append(entry)
        expanded_points, expanded_cells, depth = 0, 1, 1
        for layer, number, datatype in layers:
            polygons = []
            for shape in cell.shapes(layer).each(CONTOUR_SHAPES):
                polygon = shape.polygon
                if polygon is None or polygon.num_points_hull() == 0:
                    continue
                count = polygon.num_points() + polygon.holes() + 1
                points += count
                if points > MAX_CONTOUR_POINTS - 5:
                    raise ContourLimit()
                rings = [closed_ring(polygon.each_point_hull(), dbu)]
                rings.extend(closed_ring(polygon.each_point_hole(hole), dbu)
                             for hole in range(polygon.holes()))
                polygons.append(rings)
                expanded_points += count
            if polygons:
                entry["layers"].append([number, datatype, polygons])
        for instance in cell.each_inst():
            references += 1
            if references > MAX_CONTOUR_REFERENCES:
                raise ContourLimit()
            child = instance.cell
            child_index = visit(child, level + 1)
            matrix, repeat = instance_placement(instance, dbu)
            entry["instances"].append([child_index, matrix, repeat])
            count = repeat[0] * repeat[1]
            child_points, child_cells, child_depth = metrics[child.cell_index()]
            expanded_points = min(EXPANDED_COUNT_LIMIT, expanded_points + count * child_points)
            expanded_cells = min(EXPANDED_COUNT_LIMIT, expanded_cells + count * child_cells)
            depth = max(depth, 1 + child_depth)
        metrics[key] = expanded_points, expanded_cells, depth
        return index

    root = visit(source.cell, 1)
    expanded_points, expanded_cells, _ = metrics[source.cell.cell_index()]
    return dict(root=root, origin=[-coordinate * dbu for coordinate in center], cells=cells,
                expanded_points=expanded_points, expanded_cells=expanded_cells), points


def recursive_polygons(cell, layer):
    iterator = cell.begin_shapes_rec(layer)
    iterator.shape_flags = CONTOUR_SHAPES
    while not iterator.at_end():
        polygon = iterator.shape().polygon
        if polygon is not None:
            yield polygon.transformed(iterator.trans())
        iterator.next()


def legacy_lines(source, layers, center, budget, *, recursive):
    result = []
    for layer, _, _ in layers:
        if recursive:
            polygons = recursive_polygons(source.cell, layer)
        else:
            polygons = (shape.polygon for shape in source.cell.shapes(layer).each(CONTOUR_SHAPES))
        for polygon in polygons:
            if polygon is None or polygon.num_points_hull() == 0:
                continue
            if polygon.holes():
                polygon = polygon.resolved_holes()
            budget -= polygon.num_points_hull() + 1
            if budget < 0:
                return None
            result.append(closed_ring(polygon.each_point_hull(), source.layout.dbu, center))
    return result


def legacy_overview(source, layers, center, bounds, detail, budget):
    """Use every immediate instance or the whole die when even that is too large."""
    if detail is not None:
        root = detail["cells"][detail["root"]]
        count = sum(repeat[0] * repeat[1] for _, _, repeat in root["instances"])
        if not 0 < count * 5 <= budget:
            return [box_contour(bounds)]
        lines = legacy_lines(source, layers, center, budget - 5 * count, recursive=False)
        if lines is not None:
            dbu = source.layout.dbu
            for instance in source.cell.each_inst():
                child_bounds = instance.cell.bbox()
                if not child_bounds.empty():
                    lines.extend(box_contour(box_coordinates(child_bounds.transformed(trans), dbu, center))
                                 for trans in instance.cell_inst.each_cplx_trans())
            if lines:
                return lines
    return [box_contour(bounds)]


def contour_preview(source):
    bounds = source.cell.bbox()
    center = ((bounds.left + bounds.right) / 2, (bounds.bottom + bounds.top) / 2)
    dbu = source.layout.dbu
    extent = box_coordinates(bounds, dbu, center)
    layers = []
    for layer in source.layout.layer_indexes():
        info = source.layout.get_info(layer)
        layers.append((layer, info.layer, info.datatype))
    ordered_layers = sorted(layers, key=lambda entry: entry[1:])
    layer_boxes = None
    if len(layers) <= MAX_LAYER_BOXES:
        layer_boxes = []
        for layer, number, datatype in ordered_layers:
            layer_bounds = source.cell.bbox_per_layer(layer)
            if not layer_bounds.empty():
                layer_boxes.append([number, datatype, box_coordinates(layer_bounds, dbu, center)])
    try:
        detail, points = contour_hierarchy(source, ordered_layers, center)
    except ContourLimit:
        detail, points = None, 0

    budget = MAX_CONTOUR_POINTS - points
    legacy = None
    if (detail is not None and detail["expanded_points"] <= budget
            and detail["expanded_cells"] <= MAX_FLAT_CELL_VISITS
            and detail["expanded_cells"] * len(layers) <= MAX_LAYER_VISITS):
        legacy = legacy_lines(source, layers, center, budget, recursive=True)
    mode = "exact" if legacy is not None else "overview"
    if legacy is None:
        legacy = legacy_overview(source, layers, center, extent, detail, budget)
    return legacy, dict(version=1, legacy=mode, overview=dict(bbox=extent, layers=layer_boxes),
                        detail_status="exact" if detail is not None else "limit", detail=detail)


def contours(source):
    return contour_preview(source)[0]


def scan(root, cache, names=None):
    rows, issues = [], []
    names = names or {}
    for raw in gds_files(root):
        try:
            data = source_bytes(input_path(root, raw))
            key = sha256(data).hexdigest()
            if key not in cache:
                source = read_source(data)
                bounds = source.cell.bbox()
                if len(cache) >= 100:
                    cache.pop(next(iter(cache)))
                layers = sorted([[layer.layer, layer.datatype] for layer in source.layout.layer_infos()])
                legacy, preview = contour_preview(source)
                cache[key] = (float((bounds.right - bounds.left) * source.grid), float((bounds.top - bounds.bottom) * source.grid),
                              legacy, layers, preview)
            width, height, legacy, used_layers, preview = cache[key]
            rows.append(dict(raw_source=raw, source_sha256=key, name=names.get((raw, key), Path(raw).stem),
                             w=width, h=height, contours=legacy, layers=used_layers, preview=preview))
        except (OSError, ValidationError) as error:
            message = str(error) if isinstance(error, ValidationError) else "GDS could not be read."
            issues.append(dict(code="invalid_gds", ids=[raw], message=message))
    return rows, issues
