"""Original schematic AWG geometry on the public 1 nm GDS grid."""

from dataclasses import dataclass
import math

import klayout.db as kdb


DBU = 0.001
Point = tuple[float, float]


@dataclass(frozen=True)
class Array:
    focus: Point
    radius: float
    angle: float
    arms: int
    arm_step: float
    arm_width: float
    arm_face_samples: int
    port_step: float
    port_width: float
    facet_x: float
    facet_pitch: float
    burial: float
    crown_span: float
    inner_rise: float
    delta: float
    samples: int


SOI = Array((-112, -54), 76, 44, 9, 3.3, 2.4, 4, 5.2, 2.8,
            150, 12, 0.45, 38, 11, 14, 120)
SHOWCASE = Array((-2250, -825), 1405, 37, 15, 2, 24, 6, 4.3, 32,
                 3000, 135, 3, 820, 155, 126, 192)
PORT_FACE_SAMPLES = 6


def axis(degrees: float) -> Point:
    angle = math.radians(degrees)
    return math.cos(angle), math.sin(angle)


def advance(point: Point, direction: Point, distance: float) -> Point:
    return point[0] + direction[0] * distance, point[1] + direction[1] * distance


def offsets(count: int, pitch: float) -> list[float]:
    return [(index - (count - 1) / 2) * pitch for index in range(count)]


def bezier(a: Point, b: Point, c: Point, d: Point, samples: int) -> list[Point]:
    result = []
    for index in range(samples + 1):
        t = index / samples
        u = 1 - t
        result.append(tuple(u**3 * v0 + 3 * u*u*t * v1 + 3 * u*t*t * v2 + t**3 * v3
                            for v0, v1, v2, v3 in zip(a, b, c, d)))
    return result


def easing(t: float) -> float:
    return t**3 * (10 + t * (-15 + 6 * t))


def face_offsets(count: int, pitch: float, samples: int) -> list[float]:
    # One pitch beyond each outer aperture, plus half a chord to center
    # every ray on a chord. Even samples also center the single input.
    spacing = pitch / samples
    chords = (count + 1) * samples + 1
    return offsets(chords + 1, spacing)


def aperture_radius(radius: float, pitch: float, samples: int) -> float:
    return radius * math.cos(math.radians(pitch / samples / 2))


def free_propagation_region(spec: Array, port_span_count: int) -> list[Point]:
    """Two circular faces centered on the opposing central apertures."""
    opposite = advance(spec.focus, axis(spec.angle), spec.radius)
    port_angles = [spec.angle - offset for offset in
                   face_offsets(port_span_count, spec.port_step, PORT_FACE_SAMPLES)]
    array_angles = [spec.angle + offset for offset in
                    face_offsets(spec.arms, spec.arm_step, spec.arm_face_samples)]
    port_face = [advance(opposite, axis(angle), -spec.radius) for angle in port_angles]
    array_face = [advance(spec.focus, axis(angle), spec.radius) for angle in array_angles]
    sides = []
    for index in (0, -1):
        a, d = port_face[index], array_face[index]
        b = advance(a, axis(port_angles[index]), 0.32 * spec.radius)
        c = advance(d, axis(array_angles[index]), -0.26 * spec.radius)
        sides.append(bezier(a, b, c, d, 48))
    return sides[0][:-1] + array_face + sides[1][-2:0:-1] + port_face[::-1]


def external_ports(spec: Array, count: int) -> list[list[Point]]:
    opposite = advance(spec.focus, axis(spec.angle), spec.radius)
    radius = aperture_radius(spec.radius, spec.port_step, PORT_FACE_SAMPLES)
    routes = []
    for angle_offset, facet_offset in zip(offsets(count, spec.port_step),
                                         offsets(count, spec.facet_pitch)):
        entering = axis(spec.angle - angle_offset)
        face = advance(opposite, entering, -radius)
        a = (-spec.facet_x, spec.focus[1] + facet_offset)
        b = advance(a, (1, 0), 2 * spec.port_width)
        e = advance(face, entering, -spec.port_width)
        reach = e[0] - b[0]
        c = advance(b, (1, 0), 0.32 * reach)
        d = advance(e, entering, -0.26 * reach)
        cap = advance(face, entering, spec.burial)
        routes.append([a, *bezier(b, c, d, e, 64), cap])
    return routes


def half_arm(spec: Array, offset: float, rise: float, samples: int) -> list[Point]:
    normal = axis(spec.angle + offset)
    radius = aperture_radius(spec.radius, spec.arm_step, spec.arm_face_samples)
    face = advance(spec.focus, normal, radius)
    slope = normal[1] / normal[0]
    base_slope = math.tan(math.radians(spec.angle))
    start_x = -spec.crown_span
    if face[0] >= start_x:
        raise ValueError("Array requires a straight segment before the crown")
    start_y = face[1] + (start_x - face[0]) * slope
    curve = [face]
    for step in range(samples + 1):
        u = step / samples
        v = 1 - u
        radial_transition = (1 - v**5) - (2 / 3) * (1 - v**6)
        base = base_slope * (2 / math.pi) * math.sin(math.pi * u / 2)
        curve.append((start_x * (1 - u), start_y + spec.crown_span *
                      (base + (slope - base_slope) * radial_transition) + rise * easing(u)))
    return curve


def lengths(points: list[Point]) -> float:
    return math.fsum(math.dist(a, b) for a, b in zip(points, points[1:]))


def arm_rises(spec: Array, samples: int) -> list[float]:
    sections = offsets(spec.arms, spec.arm_step)
    inner_length = 2 * lengths(half_arm(spec, sections[0], spec.inner_rise, samples))
    rises = [spec.inner_rise]
    for index, offset in enumerate(sections[1:], start=1):
        target = inner_length + index * spec.delta
        low, high = 0, spec.crown_span
        if (2 * lengths(half_arm(spec, offset, low, samples)) >= target
                or 2 * lengths(half_arm(spec, offset, high, samples)) <= target):
            raise ValueError("Cannot bracket the next length with a smooth upward crown")
        for _ in range(42):
            middle = (low + high) / 2
            if 2 * lengths(half_arm(spec, offset, middle, samples)) < target:
                low = middle
            else:
                high = middle
        rises.append((low + high) / 2)
    return rises


def insert_array(cell: kdb.Cell, layer: int, spec: Array, left_ports: int,
                 right_ports: int, x_shift: float = 0) -> None:
    if cell.layout().dbu != DBU:
        raise ValueError("Array builder expects a 0.001 um layout grid")

    def point(xy: Point, sign: int = 1) -> kdb.Point:
        return kdb.Point(round((sign * xy[0] + x_shift) / DBU), round(xy[1] / DBU))

    shapes = cell.shapes(layer)
    slab = free_propagation_region(spec, max(left_ports, right_ports))
    for sign, count in ((1, left_ports), (-1, right_ports)):
        shapes.insert(kdb.Polygon([point(xy, sign) for xy in slab]))
        for route in external_ports(spec, count):
            shapes.insert(kdb.Path([point(xy, sign) for xy in route], round(spec.port_width / DBU)))

    rises = arm_rises(spec, spec.samples * 4)
    for offset, rise in zip(offsets(spec.arms, spec.arm_step), rises):
        half = half_arm(spec, offset, rise, spec.samples)
        half[0] = advance(half[0], axis(spec.angle + offset), -spec.burial)
        points = [point(xy) for xy in half] + [point(xy, -1) for xy in reversed(half[:-1])]
        shapes.insert(kdb.Path(points, round(spec.arm_width / DBU)))




def capsule_contour(cx: float, cy: float, half_run: float,
                    radius: float, segments: int) -> list[kdb.Point]:
    """Return a single closed hull for a circle or a racetrack."""
    points = []
    count = segments if half_run == 0 else segments + 1
    for side, start in ((1, -math.pi / 2), (-1, math.pi / 2)):
        for index in range(count):
            angle = start + math.pi * index / segments
            x = cx + side * half_run + radius * math.cos(angle)
            y = cy + radius * math.sin(angle)
            points.append(kdb.Point(round(x / DBU), round(y / DBU)))
    return points


def closed_ring(cell: kdb.Cell, layer: int, cx: float, cy: float, radius: float,
                width: float, half_run: float = 0, segments: int = 96) -> None:
    hull = capsule_contour(cx, cy, half_run, radius + width / 2, segments)
    hole = capsule_contour(cx, cy, half_run, radius - width / 2, segments)
    polygon = kdb.Polygon(hull)
    polygon.insert_hole(hole)
    cell.shapes(layer).insert(polygon)
