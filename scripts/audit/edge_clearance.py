"""Independent clearance checks on the integer grid of a GDS readback."""

from __future__ import annotations

import math
from fractions import Fraction
from typing import Any

import klayout.db as kdb


Point = tuple[int, int]
Segment = tuple[Point, Point]
Box = tuple[int, int, int, int]
MIN_COORD, MAX_COORD = -(2**31), 2**31 - 1


def clearance_ticks(clearance_um: float, dbu_um: float) -> int:
    """Round the decimal request up to a whole GDS grid unit."""
    if not math.isfinite(clearance_um) or clearance_um < 0 or not math.isfinite(dbu_um) or dbu_um <= 0:
        raise ValueError("Clearance must be finite and nonnegative, with a positive finite GDS DBU.")
    return math.ceil(Fraction(str(clearance_um)) / Fraction(str(dbu_um)))


def segment(edge: kdb.Edge) -> Segment:
    start, end = edge.p1, edge.p2
    return (start.x, start.y), (end.x, end.y)


def bounds(edge: Segment) -> Box:
    (ax, ay), (bx, by) = edge
    return min(ax, bx), min(ay, by), max(ax, bx), max(ay, by)


def box_distance_squared(a: Box, b: Box) -> int:
    dx = max(0, a[0] - b[2], b[0] - a[2])
    dy = max(0, a[1] - b[3], b[1] - a[3])
    return dx * dx + dy * dy


def cross(edge: Segment, point: Point) -> int:
    (ax, ay), (bx, by) = edge
    px, py = point
    return (bx - ax) * (py - ay) - (by - ay) * (px - ax)


def proper_crossing(first: Segment, second: Segment) -> bool:
    return (cross(first, second[0]) * cross(first, second[1]) < 0
            and cross(second, first[0]) * cross(second, first[1]) < 0)


def point_distance_squared(point: Point, edge: Segment) -> tuple[int, int]:
    (ax, ay), (bx, by) = edge
    px, py = point
    dx, dy = bx - ax, by - ay
    x, y = px - ax, py - ay
    projection = x * dx + y * dy
    if projection <= 0:  # Also covers a zero-length segment.
        return x * x + y * y, 1
    length_squared = dx * dx + dy * dy
    if projection >= length_squared:
        return (px - bx) ** 2 + (py - by) ** 2, 1
    return (dx * y - dy * x) ** 2, length_squared


def endpoint_distance_squared(first: Segment, second: Segment) -> tuple[int, int]:
    # With no proper crossing, the minimum is attained at an endpoint of at
    # least one segment. This includes parallel, touching, and collinear edges.
    closest = point_distance_squared(first[0], second)
    for point, edge in ((first[1], second), (second[0], first), (second[1], first)):
        candidate = point_distance_squared(point, edge)
        if candidate[0] * closest[1] < closest[0] * candidate[1]:
            closest = candidate
    return closest


def first_violation(fill: kdb.Region, avoid: kdb.Region, minimum: int) -> dict[str, Any] | None:
    if fill.is_empty() or avoid.is_empty():
        return None

    # The Boolean detects containment and coincident polygons, even at zero
    # requested clearance. Exact crossings below cover intersections that can
    # disappear when their Boolean intersection is rounded onto the grid.
    overlap = fill & avoid
    if not overlap.is_empty():
        box = next(overlap.each()).bbox()
        return {"kind": "overlap", "overlap_bbox_dbu": [box.left, box.bottom, box.right, box.top]}

    # Index actual polygon edges, including hole boundaries, without clipping
    # or expanding any polygon. An edge closer than the threshold must meet the
    # query box of its opposing edge. Keep the complete edge for the exact test.
    index = kdb.Shapes()
    for polygon in avoid.each():
        for edge in polygon.each_edge():
            index.insert(edge)

    threshold_squared = minimum * minimum
    for polygon in fill.each():
        for edge in polygon.each_edge():
            fill_edge = segment(edge)
            fill_box = bounds(fill_edge)
            x0, y0, x1, y1 = fill_box
            query = kdb.Box(max(MIN_COORD, x0 - minimum), max(MIN_COORD, y0 - minimum),
                            min(MAX_COORD, x1 + minimum), min(MAX_COORD, y1 + minimum))
            for shape in index.each_touching(query):
                source_edge = segment(shape.edge)
                lower_bound = box_distance_squared(fill_box, bounds(source_edge))
                if lower_bound > 0 and lower_bound >= threshold_squared:
                    continue
                if proper_crossing(fill_edge, source_edge):
                    return {"kind": "overlap", "fill_edge_dbu": fill_edge, "source_edge_dbu": source_edge}
                if not minimum:
                    continue
                numerator, denominator = endpoint_distance_squared(fill_edge, source_edge)
                if numerator < threshold_squared * denominator:
                    exact = Fraction(numerator, denominator)
                    return {"kind": "distance", "fill_edge_dbu": fill_edge, "source_edge_dbu": source_edge,
                            "distance_squared_dbu2": [exact.numerator, exact.denominator]}
    return None
