"""Measurements on written GDS and conservative existing-frame classification."""

from collections import defaultdict
from fractions import Fraction
from itertools import pairwise

import klayout.db as db

from .spacing import separated_clearance


def area_on_layers(cell, layer_indexes):
    region = db.Region()
    for layer in layer_indexes:
        region += db.Region(cell.begin_shapes_rec(layer))
    return region


def x_edges(region):
    for polygon in region.each_merged():
        for edge in polygon.each_edge():
            a, b = edge.p1, edge.p2
            if a.x != b.x:
                yield (a, b) if a.x < b.x else (b, a)


def same_x(lower, upper):
    if lower.is_empty() or upper.is_empty():
        return None, "empty_layer_geometry"
    lo, hi = lower.bbox(), upper.bbox()
    if min(lo.right, hi.right) <= max(lo.left, hi.left):
        return None, "no_common_x"
    if lo.top < hi.bottom or hi.top < lo.bottom:
        if hi.top < lo.bottom:
            lower, upper = upper, lower
        distance = separated_clearance(x_edges(lower), x_edges(upper))
        return (None, "no_common_x") if distance is None else (distance, None)
    if not (lower & upper).is_empty():
        return 0, None

    def at(edge, x):
        a, b = edge
        return a.y + Fraction((x - a.x) * (b.y - a.y), b.x - a.x)

    # For each pair of nonvertical segments the vertical difference is affine
    # on the shared X interval. Vertical edges arise as limits at its endpoints.
    sweep = sorted((edge[0].x, side, index, edge) for side, region in enumerate((lower, upper))
                   for index, edge in enumerate(x_edges(region)))
    active = [[], []]
    best = None
    for x, side, _, edge in sweep:
        other = active[1-side]
        other[:] = [candidate for candidate in other if candidate[1].x > x]
        for candidate in other:
            end = min(edge[1].x, candidate[1].x)
            if end <= x:
                continue
            a, b = at(edge, x) - at(candidate, x), at(edge, end) - at(candidate, end)
            if a * b <= 0:
                return 0, None
            distance = min(abs(a), abs(b))
            if best is None or distance < best:
                best = distance
        active[side].append(edge)
    return (None, "no_common_x") if best is None else (float(best), None)


def column_spacing(plan, layout, wrappers, rows):
    pairs = plan.get("column_spacing_layers", [])
    selection = [index for pair in pairs if (index := layout.find_layer(*pair)) is not None]
    members = defaultdict(list)
    for row in rows:
        cell = wrappers[row["cell"]].cell
        rect = cell.bbox()
        members[row["col_id"]].append((row["id"], cell, rect, rect.bottom + rect.top))
    columns = []
    for col in plan["col_boxes"]:
        ordered = sorted(members[col["id"]], key=lambda item: (item[3], item[0]))
        report = []
        previous = None
        for lo, hi in pairwise(ordered):
            distance = None
            if not pairs:
                reason = "no_layers_selected"
            else:
                lower = previous if previous is not None else area_on_layers(lo[1], selection)
                previous = area_on_layers(hi[1], selection)
                distance, reason = same_x(lower, previous)
            report.append(dict(lower_chip_id=lo[0], upper_chip_id=hi[0],
                               center_pitch_um=(hi[3] - lo[3]) * layout.dbu / 2,
                               bbox_gap_um=(hi[2].bottom - lo[2].top) * layout.dbu,
                               same_x_clearance_um=None if distance is None else distance * layout.dbu,
                               reason=reason))
        reason = "empty_column" if not ordered else "single_member" if len(ordered) == 1 else None
        columns.append(dict(col_id=col["id"], name=col["name"], reason=reason, pairs=report))
    return dict(schema_version=1, dbu_um=layout.dbu, layers=pairs, columns=columns)


def rectangular_path(path):
    points = list(path.each_point())
    if len(points) != 5 or points[0] != points[-1] or path.width <= 0:
        return False
    xs, ys = {v.x for v in points}, {v.y for v in points}
    return (len(xs) == len(ys) == 2 and len({(v.x, v.y) for v in points}) == 4
            and all((a.x == b.x) != (a.y == b.y) for a, b in pairwise(points))
            and path.width < min(max(xs) - min(xs), max(ys) - min(ys)))


def frame_status(source, pair):
    layer = source.layout.find_layer(*pair)
    if layer is None:
        return "unknown"
    rects = []
    iterator = source.cell.begin_shapes_rec(layer)
    while not iterator.at_end():
        shape = iterator.shape()
        if shape.is_path() and rectangular_path(shape.path):
            return "closed_path"
        if shape.is_box() or shape.is_polygon() or shape.is_path():
            polygon = shape.polygon.transformed(iterator.trans())
            box = polygon.bbox()
            if polygon.area() == box.area() and box.area() > 0:
                rects.append(box)
        iterator.next()
    region = area_on_layers(source.cell, [layer])
    for polygon in region.each_merged():
        if polygon.holes() != 1:
            continue
        outer = db.Polygon(list(polygon.each_point_hull()))
        inner = db.Polygon(list(polygon.each_point_hole(0)))
        if outer.area() == outer.bbox().area() and inner.area() == inner.bbox().area():
            frame = db.Region(polygon)
            stripes = [box for box in rects if (db.Region(box) - frame).is_empty()]
            if len(stripes) >= 4 and (frame - db.Region(stripes)).is_empty():
                return "four_sides"
            return "closed_ring"
    # Report rectangular fragments only when separate thin pieces share a corner
    # and run in perpendicular directions.
    for a in rects:
        if a.width() <= a.height() * 2:
            continue
        for b in rects:
            if b.height() > b.width() * 2 and a.touches(b):
                return "incomplete"
    return "unknown"
