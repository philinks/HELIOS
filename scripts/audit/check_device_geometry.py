"""Read-only, independent GDS geometry checks for the public examples.

All calculations start with disk geometry in integer DBU. The AWG contract
supplies design intent only. See --help for the contract format.
"""
from __future__ import annotations

import argparse
from collections import Counter
from dataclasses import asdict, dataclass, field
import hashlib
from itertools import combinations, pairwise
import json
import math
from pathlib import Path
from typing import Any

import klayout.db as db


ARRAYS = {
    "gds/SOI/awg-schematic.gds": (9, 1, 3),
    "showcase/AWG.gds": (15, 1, 4),
    "showcase/AWGR.gds": (15, 4, 4),
}
# Units are µm. Values come from the public placement specifications.
SIPH = {
    "dual-ring": ((400, 150), (2500, 2500), 6, (2, 2), (4, 2)),
    "mzi": ((600, 180), (5150, 2500), 6, (1, 1), (1, 1)),
    "mmi-tree": ((800, 240), (10450, 5150), 10, (1, 4), (1, 0)),
    "coupler-bank": ((900, 420), (2500, 5150), 8, (8, 8), (8, 0)),
    "folded-delay": ((1200, 540), (5150, 5150), 7, (1, 1), (1, 0)),
    "ring-bank": ((1500, 640), (10450, 10450), 12, (4, 4), (36, 32)),
}
# External edge locations independently read from the frozen SiPh interface.
# Changes to interior butt joints and loop seams must keep these openings.
SIPH_TERMINALS_UM = {
    "dual-ring": ((-29.75, 29.75), (-29.75, 29.75)),
    "mzi": ((0,), (0,)),
    "mmi-tree": ((0,), (-91, -29, 29, 91)),
    "coupler-bank": ((-176, -118, -78, -20, 20, 78, 118, 176),
                     (-176, -118, -78, -20, 20, 78, 118, 176)),
    "folded-delay": ((-256,), (256,)),
    "ring-bank": ((-261, -113, 35, 183), (-261, -113, 35, 183)),
}
CROSSINGS = {"gds/SOI/waveguide-crossings.gds", "gds/SOI/test-die.gds"}
DEFAULT_TOPOLOGY = {
    "gds/SiN/ring-bank.gds": (4, 2),
    "gds/SiN/test-die.gds": (4, 2),
    "gds/SiN/spiral-delay-line.gds": (1, 0),
    "gds/SiO2/grating-test-array.gds": (1, 0),
    "gds/SiO2/mach-zehnder.gds": (1, 1),
    "gds/SOI/waveguide-crossings.gds": (1, 0),
    "gds/SOI/test-die.gds": (1, 0),
    "gds/InP/directional-coupler.gds": (2, 0),
    "gds/InP/disk-resonator.gds": (2, 0),
    "gds/Lithium-Niobate/racetrack-filter.gds": (3, 1),
    "gds/Lithium-Niobate/facet-test-coupon.gds": (5, 0),
    "showcase/DC.gds": (2, 0),
    "showcase/Delay.gds": (1, 0),
    "showcase/Ring.gds": (3, 1),
    "showcase/Y-branch.gds": (1, 0),
}
DEFAULT_AUX = {"gds/Hybrid/photonic-electrical-test.gds", "gds/Hybrid/reused-test-sites.gds"}
RING_PORTS = {
    "gds/SiN/ring-bank.gds": 2,
    "gds/SiN/test-die.gds": 2,
    "gds/InP/disk-resonator.gds": 1,
    "gds/Lithium-Niobate/racetrack-filter.gds": 2,
    "showcase/Ring.gds": 2,
}
GRID = 0.001
EPS = 1e-8  # DBU, used only to deduplicate floating-point intersections

Point = tuple[float, float]
Segment = tuple[Point, Point]


@dataclass
class Finding:
    code: str
    detail: str


@dataclass
class Result:
    source: str
    metrics: dict[str, Any] = field(default_factory=dict)
    findings: list[Finding] = field(default_factory=list)

    def fail(self, code: str, detail: str) -> None:
        self.findings.append(Finding(code, detail))


def xy(p) -> Point:
    return (p.x, p.y)


def add(a: Point, b: Point) -> Point:
    return (a[0] + b[0], a[1] + b[1])


def sub(a: Point, b: Point) -> Point:
    return (a[0] - b[0], a[1] - b[1])


def scale(a: Point, factor: float) -> Point:
    return (a[0] * factor, a[1] * factor)


def cross(a: Point, b: Point) -> float:
    return a[0] * b[1] - a[1] * b[0]


def unit(a: Point) -> Point:
    return scale(a, 1 / math.hypot(*a))


def axis_angle(a: Point, b: Point) -> float:
    return math.degrees(math.atan2(abs(cross(a, b)), abs(a[0] * b[0] + a[1] * b[1])))


def length(points: list[Point]) -> float:
    return math.fsum(math.dist(a, b) for a, b in pairwise(points))


def intersection(first: Segment, second: Segment) -> tuple[float, Point] | None:
    a, b = first
    c, d = second
    ab, cd = sub(b, a), sub(d, c)
    determinant = cross(ab, cd)
    if not determinant:
        return None  # callers check contact/overlap separately using polygon Boolean or integer bounds
    t = cross(sub(c, a), cd) / determinant
    u = cross(sub(c, a), ab) / determinant
    if -EPS <= t <= 1 + EPS and -EPS <= u <= 1 + EPS:
        return t, add(a, scale(ab, t))
    return None


def edges(polygon: db.Polygon) -> list[Segment]:
    return [(xy(e.p1), xy(e.p2)) for e in polygon.each_edge()]


def section(boundary: list[Segment], center: Point, direction: Point, reach: float):
    """Intervals along a transverse line, fully outside the region at both ends."""
    segment = (add(center, scale(direction, -reach)), add(center, scale(direction, reach)))
    hits = sorted(hit[0] for edge in boundary if (hit := intersection(segment, edge)))
    unique = []
    for t in hits:
        if not unique or abs(t - unique[-1]) * 2 * reach > EPS:
            unique.append(t)
    if len(unique) % 2:
        return []
    offsets = [(2 * t - 1) * reach for t in unique]
    return list(zip(offsets[::2], offsets[1::2]))


def centered_section(polygon: db.Polygon, point: Point, normal: Point):
    bounds = polygon.bbox()
    reach = bounds.width() + bounds.height() + math.dist(point, xy(bounds.center())) + 1
    for lo, hi in section(edges(polygon), point, normal, reach):
        if lo <= EPS and hi >= -EPS:
            return lo, hi
    return None


def point_segment(point: Point, segment: Segment) -> tuple[float, float]:
    a, b = segment
    v = sub(b, a)
    vv = v[0] ** 2 + v[1] ** 2
    if not vv:
        return math.dist(a, point), 0
    w = sub(point, a)
    t = min(1, max(0, (w[0] * v[0] + w[1] * v[1]) / vv))
    return math.dist(add(a, scale(v, t)), point), t


def on_face(point: Point, face: list[Point]) -> tuple[float, float, float]:
    """Distance to the declared face, position along it, and overall arclength."""
    positions, offset = [], 0.0
    for edge in pairwise(face):
        distance, t = point_segment(point, edge)
        span = math.dist(*edge)
        positions.append((distance, offset + t * span))
        offset += span
    distance, order = min(positions)
    return distance, order, offset


def has_self_crossing(points: list[Point]) -> bool:
    """Sweep centreline segments; non-adjacent collinear contacts count too."""
    spans = sorted((min(a[0], b[0]), max(a[0], b[0]), i, a, b)
                   for i, (a, b) in enumerate(pairwise(points)))
    active = []
    for left, right, i, a, b in spans:
        active = [item for item in active if item[0] >= left]
        for _, j, c, d in active:
            if abs(i - j) == 1 or (points[0] == points[-1]
                                   and {i, j} == {0, len(points) - 2}):
                continue
            if max(a[1], b[1]) < min(c[1], d[1]) or max(c[1], d[1]) < min(a[1], b[1]):
                continue
            if intersection((a, b), (c, d)) or any(point_segment(p, edge)[0] <= EPS
                    for p, edge in ((a, (c, d)), (b, (c, d)), (c, (a, b)), (d, (a, b)))):
                return True
        active.append((right, i, a, b))
    return False


def turn_angle(a: Point, b: Point, c: Point) -> float:
    v, w = sub(b, a), sub(c, b)
    return math.degrees(math.atan2(abs(cross(v, w)), v[0] * w[0] + v[1] * w[1]))


def region(cell: db.Cell, layer: tuple[int, int], recursive: bool = True) -> db.Region:
    index = cell.layout().find_layer(*layer)
    if index is None:
        return db.Region()
    if recursive:
        return db.Region(cell.begin_shapes_rec(index))
    return db.Region(cell.shapes(index))


def polygons(cell: db.Cell, layer=(1, 0)) -> list[db.Polygon]:
    return list(region(cell, layer).each())


def paths(cell: db.Cell) -> list[db.Path]:
    index = cell.layout().find_layer(1, 0)
    return [] if index is None else [shape.path for shape in cell.shapes(index).each()
                                     if shape.is_path()]


def vertices(path: db.Path) -> list[Point]:
    # Do not introduce zero-length segments from repeated GDS quantization points.
    points = []
    for point in path.each_point():
        p = xy(point)
        if not points or p != points[-1]:
            points.append(p)
    return points


def topology(core: db.Region) -> tuple[int, int]:
    parts = list(core.merged().each())
    return len(parts), sum(p.holes() for p in parts)


def separated(first: db.Region, second: db.Region, ticks: int) -> bool:
    if not first.interacting(second).is_empty():
        return False
    return first.separation_check(second, ticks, False, db.Metrics.Euclidian, 180,
                                  None, None, False).is_empty()


def bbox_gap(first: db.Box, second: db.Box) -> float:
    dx = max(0, first.left - second.right, second.left - first.right)
    dy = max(0, first.bottom - second.top, second.bottom - first.top)
    return math.hypot(dx, dy)


def min_mask_gap(parts: list[db.Region]) -> tuple[float, float]:
    boxes = [p.bbox() for p in parts]
    ordered_pairs = sorted((bbox_gap(boxes[i], boxes[j]), i, j)
                           for i, j in combinations(range(len(parts)), 2))
    best = (math.inf, math.inf)
    for bound, i, j in ordered_pairs:
        if bound * GRID >= best[1]:
            break
        best = min(best, distance_interval(parts[i], parts[j]))
    return best


def distance_interval(first: db.Region, second: db.Region) -> tuple[float, float]:
    """Bracket the minimum mask edge gap on the GDS grid using pairwise DRC."""
    if not first.interacting(second).is_empty():
        return 0.0, 0.0
    a = next(first.each()).point_hull(0)
    b = next(second.each()).point_hull(0)
    lo, hi = 0, math.ceil(math.dist(xy(a), xy(b))) + 1
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if separated(first, second, mid):
            lo = mid
        else:
            hi = mid
    return lo * GRID, hi * GRID


def boundary_hit(points: list[Point], polygon: db.Polygon):
    """Locate the unique centreline/boundary intersection and the actual GDS edge."""
    bounds = polygon.bbox().enlarged(1)
    hits = []
    boundary = edges(polygon)
    for i, (a, b) in enumerate(pairwise(points)):
        if (max(a[0], b[0]) < bounds.left or min(a[0], b[0]) > bounds.right
                or max(a[1], b[1]) < bounds.bottom or min(a[1], b[1]) > bounds.top):
            continue
        for edge in boundary:
            hit = intersection((a, b), edge)
            if hit and not any(math.dist(hit[1], other[1]) <= EPS for other in hits):
                hits.append((i, hit[1], edge))
    return hits


def um(p: Point) -> list[float]:
    return [v * GRID for v in p]


def xy_dbu(p: Point) -> Point:
    return scale(p, 1 / GRID)


def measure_joint(points: list[Point], path: db.Path, star: db.Polygon,
                  face: dict | None, joint: str, result: Result) -> dict | None:
    hits = boundary_hit(points, star)
    mask = path.polygon()
    overlap = (db.Region(mask) & db.Region(star)).area()
    if len(hits) != 1:
        result.fail("FPR_CROSSING", f"{joint}: {len(hits)} boundary intersections, overlap {overlap * GRID**2:.6g} µm²")
        return None
    i, point, edge = hits[0]
    into = unit(sub(points[i], points[i + 1]))
    normal = (-into[1], into[0])
    edge_delta = sub(*edge)
    expected_axis = (-edge_delta[1], edge_delta[0])
    order, margin = point[1], None
    if face is not None:
        distance, order, total = on_face(point, [xy_dbu(tuple(p)) for p in face["polyline_um"]])
        margin = min(order, total - order)
        real_margin = min(math.dist(point, corner) for corner in edge)
        edge_margin = margin if "radius_um" in face else min(margin, real_margin)
        if distance > 2 or edge_margin < path.width / 2 + 2:
            result.fail("FPR_WRONG_FACE", f"{joint}: declared face distance {distance * GRID:.6g} µm,"
                        f" declared/actual margins {margin * GRID:.6g}/{real_margin * GRID:.6g} µm")
        if "focus_um" in face:
            expected_axis = sub(point, xy_dbu(tuple(face["focus_um"])))
        elif "axis" in face:
            expected_axis = tuple(face["axis"])
    declared_angle = axis_angle(into, expected_axis)
    actual_angle = axis_angle(into, (-edge_delta[1], edge_delta[0]))
    angle = max(actual_angle, declared_angle)
    if angle > (face or {}).get("angle_deg", 5):
        result.fail("FPR_ANGLE", f"{joint}: {angle:.4f}°")
    embedded = length([*points[:i + 1], point])
    endcap_center = add(points[0], scale(unit(sub(points[0], points[1])), path.bgn_ext))
    end_tangent = unit(sub(points[1], points[0]))
    end_normal = (-end_tangent[1], end_tangent[0])
    cap_section = centered_section(star, endcap_center, end_normal)
    if (cap_section is None or cap_section[0] > -path.width / 2 + 2
            or cap_section[1] < path.width / 2 - 2 or overlap <= 0):
        result.fail("FPR_ENDCAP", f"{joint}: no positive buried contact or endpoint is outside")
    if face is not None:
        low, high = face["embed_um"]
        actual_embed = (embedded + path.bgn_ext) * GRID
        if not low <= actual_embed <= high:
            result.fail("FPR_EMBED", f"{joint}: {actual_embed:.6g} µm outside [{low}, {high}]")
        if ("width_um" in face
                and abs(path.width * GRID - face["width_um"]) > face.get("width_tol_um", 2 * GRID)):
            result.fail("FPR_WIDTH", f"{joint}: PATH width {path.width * GRID:.6g} µm")
    # Probe past the boundary using the *real* FPR and the *real* PATH polygons.
    # With near-normal entry, these offsets clear the projected face width.
    radial_offset = 0.0
    focal = {}
    if face and "radius_um" in face:
        focus = xy_dbu(tuple(face["focus_um"]))
        miss = abs(cross(sub(focus, point), into)) * GRID
        focal = {"focus_miss_um": miss,
                 "radius_residual_um": math.dist(point, focus)*GRID-face["radius_um"]}
        if miss > face["ray_limit_um"]:
            result.fail("FPR_RAY_MISS", f"{joint}: {miss:.6f} µm")
        radial_offset = path.width**2/(8*face["radius_um"]/GRID)
    probe_in = max(4.0, path.width * math.sin(math.radians(angle)) / 2 + radial_offset + 2)
    probe_out = max(probe_in, min(path.width * 0.25, 100.0))
    inner = add(point, scale(into, probe_in))
    outer = add(point, scale(into, -probe_out))
    full = centered_section(mask, outer, normal)
    inside = centered_section(star, inner, normal)
    buried = centered_section(mask, inner, normal)
    tol = (face or {}).get("width_tol_um", max(4.0, path.width * 0.02) * GRID) / GRID
    if (full is None or abs(full[1] - full[0] - path.width) > tol
            or inside is None or buried is None
            or min(inside[1], buried[1]) - max(inside[0], buried[0]) < path.width - tol):
        result.fail("FPR_SECTION", f"{joint}: adjacent full-width FPR/PATH section failed")
    return {"point_um": um(point), "order": order, "angle_deg": angle,
            "actual_normal_angle_deg": actual_angle, "declared_axis_angle_deg": declared_angle,
            "width_um": path.width * GRID,
            "external_section_um": None if full is None else (full[1] - full[0]) * GRID,
            "buried_section_um": None if buried is None else (buried[1] - buried[0]) * GRID,
            "overlap_um2": overlap * GRID**2, "embed_um": (embedded + path.bgn_ext) * GRID,
            "face_margin_um": None if margin is None else margin * GRID,
            "actual_face_edge_margin_um": min(math.dist(point, corner) for corner in edge) * GRID,
            "segment": i, **focal}


# Public teaching interface values, independent of the generator.
# Origin x, left focus x/y, axis angle, radius, angular pitches, widths,
# end x/pitch, crown half-span/samples and optical length budgets (µm).
CONFOCAL_SOI = (0, (-112, -54), 44, 76, 3.3, 5.2, 2.4, 2.8, 150, 12, 38, 120, 0.45, 14, 4, 0.006, 0.004, 0.20)
CONFOCAL_SHOW = (3000, (-2250, -825), 37, 1405, 2, 4.3, 24, 32, 3000, 135, 820, 192, 3, 126, 6, 0.030, 0.008, 0.50)


def radial(degrees: float) -> Point:
    angle = math.radians(degrees)
    return math.cos(angle), math.sin(angle)


def fit_circle(points: list[Point]) -> tuple[Point, float, float]:
    """Algebraic least squares in µm after centering at the arc centroid."""
    mean = tuple(math.fsum(p[i] for p in points) / len(points) for i in (0, 1))
    centered = [sub(p, mean) for p in points]
    xx = math.fsum(x*x for x, y in centered)
    yy = math.fsum(y*y for x, y in centered)
    xy_sum = math.fsum(x*y for x, y in centered)
    u = math.fsum(x*(x*x+y*y) for x, y in centered) / 2
    v = math.fsum(y*(x*x+y*y) for x, y in centered) / 2
    d = xx*yy - xy_sum*xy_sum
    if d <= 0:
        raise ValueError("collinear FPR arc")
    center = add(mean, ((yy*u-xy_sum*v)/d, (xx*v-xy_sum*u)/d))
    radii = [math.dist(center, p) for p in points]
    radius = math.fsum(radii)/len(radii)
    return center, radius, max(abs(r-radius) for r in radii)


def identify_faces(polygon: db.Polygon, centers, radius: float):
    """Separate the actual polygon at four shoulder turns and identify the faces."""
    hull = [tuple(um(xy(p))) for p in polygon.each_point_hull()]
    count = len(hull)
    cuts = [i for i in range(count)
            if turn_angle(hull[i-1], hull[i], hull[(i+1) % count]) > 45]
    if len(cuts) != 4:
        raise ValueError(f"expected four shoulder turns, got {len(cuts)}")
    runs = [[hull[i % count] for i in range(a, b+1)] for a, b in pairwise([*cuts, cuts[0]+count])]
    assigned = []
    for center in centers:
        arc = min(runs, key=lambda run: max(abs(math.dist(p, center)-radius) for p in run))
        if max(abs(math.dist(p, center)-radius) for p in arc) > 0.06:
            raise ValueError("a shoulder or noncircular run was selected as an aperture")
        assigned.append(list(reversed(arc)) if arc[0][1] > arc[-1][1] else arc)
    if assigned[0] == assigned[1]:
        raise ValueError("the two apertures classify as one face")
    return assigned


def confocal_contract(stars, device, result: Result):
    (origin, p0, axis, radius, beta, gamma, aw, pw, xend, pitch, span, samples, embed,
     delta, chords, loss, quant, ray_limit) = CONFOCAL_SHOW if device.startswith("showcase/") else CONFOCAL_SOI
    c0 = add(p0, scale(radial(axis), radius))
    contract = {"delta_um": delta, "gap_um": GRID, "min_segments": 2*samples,
                "confocal": True, "turn_limit": 20}
    apertures = {}
    for (label, sign), star in zip((("left", 1), ("right", -1)), stars):
        centers = [(origin+sign*x,y) for x,y in (p0,c0)]
        lines = identify_faces(star, centers, radius)
        side = {}
        fit = {}
        for role, design, line, width, spacing in zip(("array","port"), centers, lines, (aw,pw), (beta,gamma)):
            center, fitted_r, error = fit_circle(line)
            if math.dist(center,design)>0.06 or abs(fitted_r-radius)>0.06 or error>0.002:
                result.fail("FPR_CIRCLE", f"{label}/{role}: center {center}, radius {fitted_r:.6f}, vertex residual {error:.6f} µm")
            mid = (line[len(line)//2] if len(line)%2 else scale(add(line[len(line)//2-1], line[len(line)//2]),.5))
            sag = max(fitted_r - math.dist(center, scale(add(a,b),.5)) for a,b in pairwise(line))
            fit[role] = {"center_um": center, "design_center_um": design, "radius_um": fitted_r,
                         "vertex_residual_um": error, "max_sagitta_um": sag, "arc_um": line,
                         "midpoint_um": mid}
            side[role] = {"polyline_um": line, "focus_um": center, "radius_um": fitted_r,
                          "angle_deg": .15, "width_um": width, "width_tol_um": .005,
                          "embed_um": [embed-.005,embed+.005], "angular_pitch_deg":spacing,
                          "ray_limit_um": ray_limit}
        side["port"].update(terminal_x_um=origin-sign*xend,terminal_pitch_um=pitch,terminal_angle_deg=.15)
        cfit, pfit = fit["port"]["center_um"], fit["array"]["center_um"]
        axis_angle_deg = math.degrees(math.atan2(cfit[1]-pfit[1],sign*(cfit[0]-pfit[0])))
        fit["axis_deg"] = axis_angle_deg
        if abs(axis_angle_deg-axis)>.15:
            result.fail("FPR_AXIS", f"{label}: {axis_angle_deg:.6f}°")
        for role, point in (("array",cfit),("port",pfit)):
            aperture = fit[role]
            distance, _, _ = on_face(point, aperture["arc_um"])
            radius_offset = math.dist(cfit,pfit)-aperture["radius_um"]
            aperture["opposite_focus_chord_offset_um"] = distance
            aperture["opposite_focus_circle_residual_um"] = radius_offset
            # The vertex fit limit applies to each fitted circle. A distinct
            # inter-focus comparison uses the declared radius/centre budget.
            if abs(radius_offset) > .06:
                result.fail("FPR_CONFOCAL", f"{label}/{role}: opposite focus radius residual {radius_offset:.6f} µm")
        apertures[label] = fit
        contract[label] = side
    result.metrics["apertures"] = apertures
    return contract


def verify_aperture_joints(side, role, joints, face, result):
    """Check polar pitch and side clearance using the physical order."""
    if not joints:
        return
    origin = face["focus_um"]
    angles = [math.degrees(math.atan2(j["point_um"][1]-origin[1],
                        (1 if side=="left" else -1)*(j["point_um"][0]-origin[0]))) for j in joints]
    intervals = [abs(b-a) for a,b in pairwise(angles)]
    pitch = face["angular_pitch_deg"]
    if any(abs(s-pitch) > .005 for s in intervals):
        result.fail("FPR_ANGULAR_PITCH", f"{side}/{role}: measured steps {intervals}")
    margin = min(j["face_margin_um"] for j in joints)
    min_arc = face["radius_um"]*math.radians(pitch)
    # The true circular margin is approximated by chord sums here, at the DBU precision.
    if margin + .002 < min_arc*math.cos(math.radians(pitch/2)):
        result.fail("FPR_SIDE_MARGIN", f"{side}/{role}: margin {margin:.6f} µm vs pitch {min_arc:.6f} µm")
    for joint, angle in zip(joints,angles):
        joint["polar_angle_deg"] = angle


def reconstruct_crown(points, rank, count, device, measured, result):
    """Fit a single height to the quantized crown, then integrate the declared law.

    The fit uses independent least squares and a grid envelope. It does not
    claim to recover the exact unrounded generator vertices.
    """
    (origin, p, degrees, radius, beta, _, _, _, _, _, d, n, _, _, chords,
     loss_limit, quant_limit, _) = CONFOCAL_SHOW if device.startswith("showcase/") else CONFOCAL_SOI
    theta = degrees + (rank-(count-1)/2)*beta
    direction = radial(theta)
    slope, central = math.tan(math.radians(theta)), math.tan(math.radians(degrees))
    cx, cy = add(p, scale(direction, radius*math.cos(math.radians(beta/chords/2))))
    y0 = cy + (-d-cx)*slope

    def basis(u):
        v = 1-u
        y = y0 + d*(central*(2/math.pi)*math.sin(math.pi*u/2) +
                     (slope-central)*(1/3-v**5+2*v**6/3))
        return y, u**3*(10+u*(-15+6*u))

    samples = {}
    for x,y in points:
        dx = abs(x*GRID-origin)
        if dx > d+.000501:
            continue
        index = round((1-dx/d)*n)
        samples.setdefault(index, []).append(y*GRID)
    if len(samples)!=n+1 or any(len(vals)!=(1 if i==n else 2) for i,vals in samples.items()):
        result.fail("ARM_SAMPLE_GRID", f"arm {rank+1}: {len(samples)} mirrored sample stations")
        return {}
    entries = [(y-ybase,factor) for i,ys in samples.items()
               for y in ys for ybase,factor in [basis(i/n)]]
    height = math.fsum(y*f for y,f in entries)/math.fsum(f*f for _,f in entries)
    fit_error = max(abs(y-height*f) for y,f in entries)
    if fit_error > .000501:
        # Locate the feasible interval in case least squares sits beyond the rounding envelope.
        constrained = [(y,f) for y,f in entries if f > 1e-12]
        low = max((y-.000501)/f for y,f in constrained)
        high = min((y+.000501)/f for y,f in constrained)
        if low<=high:
            height = (low+high)*.5
        fit_error = max(abs(y-height*f) for y,f in entries)
    grid_error = max(abs(abs(x*GRID-origin)-d*(1-round((1-abs(x*GRID-origin)/d)*n)/n))
                     for x,y in points if abs(x*GRID-origin) <= d+.000501)
    if max(grid_error,fit_error) > .000501 or height<0:
        result.fail("ARM_PREGRID_FIT", f"arm {rank+1}: fit x/y residual {grid_error:.6g}/{fit_error:.6g} µm")
    straight = math.hypot(-d-cx,y0-cy)
    def length_at(resolution):
        curve = [(-d+d*i/resolution, y+height*f) for i in range(resolution+1)
                 for y,f in [basis(i/resolution)]]
        return 2*(straight+length(curve))
    l1,l4,l8 = [length_at(n*factor) for factor in (1,4,8)]
    if l8-l1>loss_limit or abs(measured-l1)>quant_limit or abs(l8-l4)>.001:
        result.fail("ARM_LENGTH_BUDGET", f"arm {rank+1}: chord loss {l8-l1:.6f}, DBU shift {measured-l1:.6f}, 4×/8× {l8-l4:.6f} µm")
    return dict(pregrid_reconstructed_um=l1, fine_4x_um=l4, fine_8x_um=l8, fitted_rise_um=height,
                grid_fit_x_um=grid_error, grid_fit_y_um=fit_error, chord_loss_um=l8-l1,
                quantization_shift_um=measured-l1, refinement_delta_um=l8-l4)


def audit_array(cell: db.Cell, expected: tuple[int, int, int],
                contract: dict | None, result: Result) -> None:
    index = cell.layout().find_layer(1, 0)
    if index is None:
        result.fail("FPR_COUNT", "no 1/0 layer")
        return
    primitives = list(cell.shapes(index).each())
    stars = sorted((shape.polygon for shape in primitives if shape.is_polygon() or shape.is_box()),
                   key=lambda polygon: polygon.bbox().center().x)
    if len(stars) != 2:
        result.fail("FPR_COUNT", f"expected 2 independent FPR polygons, found {len(stars)}")
        # A missing FPR must not suppress a centreline-crossing diagnosis on the old AWG.
        guides = [db.Region(path.polygon()) for path in paths(cell)]
        overlaps = sum(not (a & b).is_empty() for a, b in combinations(guides, 2))
        if overlaps:
            result.fail("FPR_UNASSIGNED_OVERLAP", f"{overlaps} overlapping PATH pairs without two assignable FPRs")
        return
    left, right = stars
    if any(star.holes() for star in stars):
        result.fail("FPR_HOLE", "the two aperture polygons must both be solid")
    star_regions = [db.Region(left), db.Region(right)]
    if not separated(*star_regions, 1):
        result.fail("FPR_SHORT", "the two FPRs themselves touch")
    if contract is None and result.source in ARRAYS:
        try:
            contract = confocal_contract(stars, result.source, result)
        except ValueError as exc:
            # Keep old-file physical diagnostics available alongside the contract error.
            result.fail("FPR_APERTURE_RUNS", str(exc))
    if contract is None:
        result.fail("AWG_CONTRACT", "no locked face / target contract supplied; diagnostic data only")
    elif not valid_contract(contract):
        result.fail("AWG_CONTRACT", "invalid, coincident or incomplete face / target contract")
        return

    arms, port_counts, masks = [], [0, 0], []
    whole_masks = {}
    port_regions = []
    for number, original in enumerate(paths(cell), 1):
        points = vertices(original)
        if len(points) < 2:
            result.fail("PATH_DEGENERATE", f"PATH {number}")
            continue
        if points[0][0] > points[-1][0]:
            original = db.Path(list(reversed(list(original.each_point()))),
                               original.width, original.end_ext, original.bgn_ext)
            points.reverse()
        if has_self_crossing(points) or max((turn_angle(*points[i:i+3])
                for i in range(len(points) - 2)), default=0) > 20:
            result.fail("PATH_SELF_OR_CORNER", f"PATH {number}")
        # Left/right halves identify ports. Central spans identify even disconnected
        # old arms. A remote end anywhere in the die is never accepted via this heuristic.
        left_center, right_center = [p.bbox().center().x for p in stars]
        middle = (left_center + right_center) / 2
        is_arm = points[0][0] < middle < points[-1][0]
        raw = db.Region(original.polygon())
        outside = raw - star_regions[0] - star_regions[1]
        masks.append((number, outside))
        whole_masks[number] = raw
        if topology(outside) != (1, 0):
            result.fail("PATH_OUTSIDE_TOPOLOGY", f"PATH {number}: the mask outside both FPRs is not one open route")
        reversed_path = db.Path(list(reversed(list(original.each_point()))),
                                original.width, original.end_ext, original.bgn_ext)
        if is_arm:
            lf = None if contract is None else contract["left"]["array"]
            rf = None if contract is None else contract["right"]["array"]
            a = measure_joint(points, original, left, lf, f"arm PATH {number} left", result)
            b = measure_joint(points[::-1], reversed_path, right, rf, f"arm PATH {number} right", result)
            arms.append((number, a, b, points, original.width))
            if max(p[1] for p in points) <= max(points[0][1], points[-1][1]):
                result.fail("ARRAY_NOT_UP", f"PATH {number} fails upward orientation")
        else:
            side = 0 if points[-1][0] <= middle else 1
            port_counts[side] += 1
            if not raw.interacting(star_regions[1-side]).is_empty():
                result.fail("PORT_OTHER_FPR", f"PATH {number}: contact to the unassigned FPR")
            ext = points[0] if side == 0 else points[-1]
            if (side == 0 and ext[0] >= left.bbox().left
                    or side == 1 and ext[0] <= right.bbox().right):
                result.fail("PORT_DIRECTION", f"PATH {number}: free end {um(ext)} is not on the outer side")
            face = None if contract is None else contract[("left", "right")[side]]["port"]
            joint = measure_joint(points[::-1] if side == 0 else points,
                                  reversed_path if side == 0 else original, stars[side], face,
                                  f"port PATH {number} {('left', 'right')[side]}", result)
            if face is not None:
                # Match actual external terminal to a declared terminal transverse
                # coordinate, not just to the correct half of the die.
                if "terminals_um" in face and sum(
                        math.dist(ext, xy_dbu(tuple(p))) <= 2 for p in face["terminals_um"]) != 1:
                    result.fail("PORT_MOVED", f"PATH {number}: free end {um(ext)}")
                if "terminal_x_um" in face and abs(ext[0] * GRID - face["terminal_x_um"]) > 2 * GRID:
                    result.fail("PORT_MOVED", f"PATH {number}: free end x={ext[0] * GRID:g} µm")
                external_tangent = sub(*points[:2]) if side == 0 else sub(*points[-2:])
                if axis_angle(external_tangent, (1, 0)) > face.get("terminal_angle_deg", 5):
                    result.fail("PORT_TERMINAL_ANGLE", f"PATH {number}: external terminal is not horizontal")
            port_regions.append({"path": number, "side": side, "terminal_um": um(ext), "joint": joint})
    if len(arms) != expected[0]:
        result.fail("ARM_COUNT", f"expected {expected[0]}, measured {len(arms)}")
    if tuple(port_counts) != expected[1:]:
        result.fail("PORT_COUNT", f"expected {expected[1:]}, measured {port_counts}")
    for side in (0, 1):
        terminals = {tuple(p["terminal_um"]) for p in port_regions if p["side"] == side}
        if len(terminals) != port_counts[side]:
            result.fail("PORT_DUPLICATE", f"duplicate terminal at side {side}")
        if contract:
            face = contract[("left", "right")[side]]["port"]
            if "terminal_pitch_um" in face:
                ys = sorted(y for _, y in terminals)
                if any(abs(b - a - face["terminal_pitch_um"]) > 2 * GRID for a, b in pairwise(ys)):
                    result.fail("PORT_PITCH", f"side {side} y positions in µm: {ys}")

    by_id = dict(masks)
    ticks = 1 if contract is None else max(1, math.ceil(contract["gap_um"] / GRID - EPS))
    for (i, first), (j, second) in combinations(masks, 2):
        if first.is_empty() or second.is_empty() or not separated(first, second, ticks):
            result.fail("PATH_SHORT_OR_GAP", f"PATHs {i} and {j} outside the FPRs fail {ticks * GRID:g} µm")
    # A separate region-coverage comparison rejects unexpected optical primitives.
    if len(primitives) != len(masks) + len(stars):
        result.fail("AWG_PRIMITIVE", "unclassified 1/0 primitive")
    result.metrics["ports"] = port_regions
    result.metrics["arm_overlap_um2"] = [{
        "path": number, "left": (db.Region(guide.polygon()) & star_regions[0]).area() * GRID**2,
        "right": (db.Region(guide.polygon()) & star_regions[1]).area() * GRID**2,
    } for number, guide in enumerate(paths(cell), 1) if number in {arm[0] for arm in arms}]
    result.metrics["raw_lengths_um"] = [length(pts) * GRID for _, _, _, pts, _ in arms]
    good = [item for item in arms if item[1] and item[2]]
    good.sort(key=lambda item: item[1]["order"])
    orders = [item[2]["order"] for item in good]
    if len(orders) > 1 and any(a >= b for a, b in pairwise(orders)):
        result.fail("ARM_ORDER", f"right face coordinates in left physical order: {orders}")
    if contract:
        for side, joint_index in (("left", 1), ("right", 2)):
            face = contract[side]["array"]
            positions = [row[joint_index]["order"] * GRID for row in good]
            pitch = face.get("pitch_um")
            if pitch and any(abs(b - a - pitch) > 2 * GRID for a, b in pairwise(positions)):
                result.fail("ARRAY_INTERFACE_PITCH", f"{side} positions along face in µm: {positions}")
        for side, side_index in (("left", 0), ("right", 1)):
            assigned = [p for p in port_regions if p["side"] == side_index and p["joint"]]
            assigned.sort(key=lambda p: p["terminal_um"][1])
            positions = [p["joint"]["order"] * GRID for p in assigned]
            pitch = contract[side]["port"].get("pitch_um")
            if any(a >= b for a, b in pairwise(positions)):
                result.fail("PORT_ORDER", f"{side} focus order does not match the physical terminals")
            if pitch and any(abs(b - a - pitch) > 2 * GRID for a, b in pairwise(positions)):
                result.fail("PORT_INTERFACE_PITCH", f"{side} positions along face in µm: {positions}")
    if contract and contract.get("confocal"):
        for side, joint_index, side_index in (("left",1,0),("right",2,1)):
            verify_aperture_joints(side,"array",[row[joint_index] for row in good],
                                   contract[side]["array"],result)
            assigned = sorted((p for p in port_regions if p["side"]==side_index and p["joint"]),
                              key=lambda p:p["terminal_um"][1])
            verify_aperture_joints(side,"port",[p["joint"] for p in assigned],
                                   contract[side]["port"],result)
    rows = []
    for rank, (identifier, a, b, pts, _) in enumerate(good):
        start, end = a["segment"], len(pts) - 2 - b["segment"]
        if start > end:
            result.fail("ARM_REENTRY", f"PATH {identifier}: overlapping FPR stretches")
            continue
        clipped = [xy_dbu(tuple(a["point_um"])), *pts[start + 1:end + 1],
                   xy_dbu(tuple(b["point_um"]))]
        measured = length(clipped) * GRID
        row = {"path": identifier, "left": a, "right": b, "length_um": measured,
               "chord_step_max_um": max(math.dist(p, q) for p, q in pairwise(clipped)) * GRID,
               "length_minus_stride2_um": measured - length(
                   [*clipped[:-1:2], clipped[-1]]) * GRID}
        if contract and (len(clipped) - 1 < contract.get("min_segments", 1)
                         or row["chord_step_max_um"] > contract.get("max_chord_um", math.inf)):
            result.fail("ARM_SAMPLING", f"PATH {identifier}: {len(clipped) - 1} segments,"
                        f" max chord {row['chord_step_max_um']:.6g} µm")
        row["segments"] = len(clipped) - 1
        if contract and contract.get("confocal") and len(good)==expected[0]:
            row.update(reconstruct_crown(pts, rank, expected[0], result.source, measured, result))
        if rows:
            prior = rows[-1]
            increment = measured - prior["length_um"]
            row["delta_um"] = increment
            row["gap_interval_um"] = distance_interval(by_id[prior["path"]], by_id[identifier])
            row["whole_path_gap_interval_um"] = distance_interval(whole_masks[prior["path"]], whole_masks[identifier])
            if contract:
                target = contract["delta_um"]
                row["delta_error_um"] = increment - target
                if increment <= 0 or abs(increment - target) > max(0.010, 0.001 * target):
                    result.fail("ARM_DELTA", f"PATHs {prior['path']} → {identifier}: {increment:.6f} µm vs {target:g} µm")
        rows.append(row)
    result.metrics["arms_in_face_order"] = rows
    residuals = [abs(row["delta_error_um"]) for row in rows if "delta_error_um" in row]
    if residuals:
        result.metrics["max_delta_error_um"] = max(residuals)
    if contract is None:
        # Diagnose old devices even if their unburied ends do not support clipping.
        ordered = sorted(arms, key=lambda item: item[3][0][1])
        steps = [length(next_arm[3]) * GRID - length(arm[3]) * GRID
                 for arm, next_arm in pairwise(ordered)]
        result.metrics["a0_uncut_deltas_um"] = steps
        if steps and max(steps) - min(steps) > 0.020:
            result.fail("ARM_NONUNIFORM_UNCLIPPED", f"raw steps {min(steps):.6f}–{max(steps):.6f} µm in left entrance y order")


def valid_contract(contract: dict) -> bool:
    try:
        positive = all(math.isfinite(contract[key]) and contract[key] > 0
                       for key in ("delta_um", "gap_um"))
        if "max_chord_um" not in contract and "min_segments" not in contract:
            return False
        for side_name in ("left", "right"):
            side = contract[side_name]
            face_lines = []
            for role in ("array", "port"):
                face = side[role]
                line = [tuple(point) for point in face["polyline_um"]]
                low, high = face["embed_um"]
                if (len(line) < 2 or not all(len(p) == 2 and all(map(math.isfinite, p)) for p in line)
                        or any(a == b for a, b in pairwise(line)) or not 0 < low <= high < math.inf):
                    return False
                if "axis" in face and (len(face["axis"]) != 2 or not
                                       0 < math.hypot(*face["axis"]) < math.inf):
                    return False
                if role == "port" and not (face.get("terminals_um") or
                        {"terminal_x_um", "terminal_pitch_um"} <= face.keys()):
                    return False
                face_lines.append(line)
            # Adjacent faces may share an extreme vertex, but cannot be the same face.
            if set(face_lines[0]) == set(face_lines[1]):
                return False
        return positive
    except (KeyError, ValueError, TypeError):
        return False


def audit_path_seam(path: db.Path, result: Result, index: int) -> None:
    pts = vertices(path)
    if len(pts) < 4 or pts[0] != pts[-1]:
        return
    incoming, outgoing = unit(sub(pts[0], pts[-2])), unit(sub(pts[1], pts[0]))
    tangent = unit(add(incoming, outgoing))
    normal = (-tangent[1], tangent[0])
    mask = path.polygon()
    widths = []
    for shift in (-2, -1, 0, 1, 2):
        hit = centered_section(mask, add(pts[0], scale(tangent, shift)), normal)
        widths.append(0 if hit is None else hit[1] - hit[0])
    result.metrics.setdefault("closed_path_seams", []).append(
        {"path": index, "at_um": um(pts[0]), "target_width_um": path.width * GRID,
         "seam_width_um": min(widths) * GRID})
    if min(widths) < path.width - max(4, path.width * 0.02):
        result.fail("RING_SEAM", f"PATH {index}: {min(widths) * GRID:.6g} µm at seam, width {path.width * GRID:g} µm")


def path_endpoints(cell: db.Cell, include_closed=False):
    for index, path in enumerate(paths(cell), 1):
        pts = vertices(path)
        if len(pts) > 1 and (include_closed or pts[0] != pts[-1]):
            yield index, path, pts


def audit_mmi_joints(cell: db.Cell, result: Result, expected: int) -> None:
    layer = cell.layout().find_layer(1, 0)
    if layer is None:
        result.fail("MMI_JOINT_COUNT", "no 1/0 layer")
        return
    # The declared junction topology requires rectangular splitters. GDS may
    # serialize the rectangles as BOUNDARY rather than BOX.
    boxes = [shape.polygon.bbox() for shape in cell.shapes(layer).each()
             if (shape.is_box() or shape.is_polygon()) and shape.polygon.is_box()
             and shape.polygon.bbox().height() > 500]
    endpoints = []
    for index, path, pts in path_endpoints(cell):
        for p, q in ((pts[0], pts[1]), (pts[-1], pts[-2])):
            for box in boxes:
                if not box.bottom + path.width / 2 <= p[1] <= box.top - path.width / 2:
                    continue
                side = box.left if q[0] < p[0] else box.right
                if abs(p[0] - side) > 1005:
                    continue
                if (q[0]-side)*(p[0]-side)>0 and abs(p[0]-side)>4:
                    result.fail("MMI_CAP", f"PATH {index}: stops outside its junction at {um(p)}")
                endpoints.append((index, p))
                sign = -1 if side == box.left else 1
                # At one DBU outside a butt joint, the complete 500 nm
                # cross-section should already exist. This catches a wedge
                # while the global components and holes still pass.
                probe = (side + sign, p[1])
                hit = centered_section(path.polygon(), probe, (0, 1))
                actual = 0 if hit is None else hit[1] - hit[0]
                if abs(actual - path.width) > 4:
                    result.fail("MMI_CAP", f"PATH {index} at {um(p)}: {actual * GRID:.6g} µm vs {path.width * GRID:g} µm")
    result.metrics["junction_count"] = len(endpoints)
    if len(endpoints) != expected:
        result.fail("MMI_JOINT_COUNT", f"expected {expected} assigned butt joints, found {len(endpoints)}")


def vertical_sections(core: db.Region, x: float) -> list[tuple[float, float]]:
    """Physical y intervals of the merged mask at x; never inferred from endpoints."""
    bounds = core.bbox()
    if bounds.empty() or not bounds.left < x < bounds.right:
        return []
    center_y = (bounds.top + bounds.bottom) / 2
    reach = bounds.height() + 1
    result = []
    for poly in core.merged().each():
        bbox = poly.bbox()
        if bbox.left < x < bbox.right:
            result.extend((lo + center_y, hi + center_y)
                          for lo, hi in section(edges(poly), (x, center_y), (0, 1), reach))
    return sorted(result)


def edge_ports(core: db.Region, half: int, expected: tuple[int, int],
               result: Result) -> list[tuple[int, int]]:
    terminals = []
    for sign, count in zip((-1, 1), expected):
        # Use two inner sections to expose displaced, tapered or severed ends.
        edge = sign * half
        near = vertical_sections(core, edge - sign * 1.5)
        inner = vertical_sections(core, edge - sign * 5.5)
        if len(near) != count or inner != near:
            result.fail("PORT_SECTION", f"x={edge * GRID:g} µm: expected {count} stable port sections, got {near} / {inner} DBU")
        for lo, hi in near:
            if abs(hi - lo - 500) > 4:
                result.fail("PORT_WIDTH", f"x={edge * GRID:g} µm: width {(hi - lo) * GRID:.6g} µm")
            terminals.append((sign, round((hi + lo) / 2)))
    result.metrics["external_ports_um"] = [(sign, y * GRID) for sign, y in terminals]
    return terminals


def primitive_under_coverage(cell: db.Cell, result: Result) -> None:
    # Same-layer containment leaves an invisible drawing even if its PATH is
    # present in the stream. For the two test-site styles, this is intentional
    # only if the boxes and the detail are separated by layer or geometry.
    primitives = polygons(cell)
    for i, j in combinations(range(len(primitives)), 2):
        a, b = (db.Region(primitives[k]) for k in (i, j))
        aa, bb = a.area(), b.area()
        if aa and bb and (a & b).area() >= min(aa, bb) and aa != bb:
            result.fail("AUX_OCCLUDED", f"1/0 primitive pair {i + 1}, {j + 1} has no visible interior feature")
    if result.source.endswith("reused-test-sites.gds"):
        children = list(cell.each_inst())
        if len(children) != 2 or len({inst.cell_index for inst in children}) != 1:
            result.fail("REUSE_HIERARCHY", "expected two references to one shared test-site cell")


def audit_crossing(cell: db.Cell, result: Result) -> None:
    guides = list(path_endpoints(cell))
    if len(guides) != 2:
        result.fail("CROSSING_PATHS", f"expected two independently readable crossing guides, got {len(guides)}")
        return
    a, b = [item[2] for item in guides]
    hit_points = {tuple(round(p, 6) for p in hit[1])
                  for s in pairwise(a) for t in pairwise(b) if (hit := intersection(s, t))}
    overlap = db.Region(guides[0][1].polygon()) & db.Region(guides[1][1].polygon())
    result.metrics["crossings_um"] = [um(p) for p in sorted(hit_points)]
    if len(hit_points) != 1 or topology(overlap) != (1, 0) or overlap.area() <= 0:
        result.fail("CROSSING_COUNT", f"expected one isolated crossing, got {len(hit_points)}")


def audit_device(cell: db.Cell, result: Result, expected: tuple[int, int] | None,
                 min_gap: float = GRID, path_width: int | None = None) -> None:
    core = region(cell, (1, 0))
    actual = topology(core)
    result.metrics["components_holes"] = actual
    if expected and actual != expected:
        result.fail("CORE_TOPOLOGY", f"expected {expected}, measured {actual}")
    if expected and (result.source in RING_PORTS or result.source.endswith(("dual-ring.gds", "ring-bank.gds"))):
        if actual[1] < expected[1]:
            result.fail("RING_OPEN", f"expected {expected[1]} closed loops, found {actual[1]} enclosed holes")
        if path_width:
            for poly in core.merged().each():
                if poly.holes() and not db.Region(poly).width_check(path_width - 4).is_empty():
                    result.fail("RING_NECK", f"closed loop width below {(path_width - 4) * GRID:g} µm at {poly.bbox()}")
    guides = paths(cell)
    result.metrics["path_widths_um"] = sorted({g.width * GRID for g in guides})
    for index, guide in enumerate(guides, 1):
        points = vertices(guide)
        if has_self_crossing(points):
            result.fail("PATH_SELF_CROSS", f"PATH {index} self-intersects")
        if path_width is not None and abs(guide.width - path_width) > 4:
            result.fail("GUIDE_WIDTH", f"PATH {index}: {guide.width * GRID:g} µm")
        if result.source in RING_PORTS or result.source.startswith("silicon/"):
            audit_path_seam(guide, result, index)
        if ("delay" in result.source.lower() or "coupler" in result.source.lower()
                or result.source in {"showcase/DC.gds", "gds/Lithium-Niobate/racetrack-filter.gds"}):
            maximum = max((turn_angle(*points[i:i + 3]) for i in range(len(points) - 2)), default=0)
            result.metrics.setdefault("max_path_turn_deg", []).append(maximum)
            if maximum > 20:
                result.fail("GUIDE_CORNER", f"PATH {index}: {maximum:.4g}°")
    if result.source in RING_PORTS:
        open_paths = [(i, db.Region(p.polygon())) for i, p, _ in path_endpoints(cell)]
        for i, a in open_paths:
            # A nominal bus may be represented as a polygon; global components,
            # section counts, and the absence of shared area also constrain that case.
            ring_mask = db.Region()
            for poly in polygons(cell):
                candidate = db.Region(poly)
                if (candidate ^ a).is_empty():
                    continue
                for other_i, bus in open_paths:
                    if other_i != i and (candidate ^ bus).is_empty():
                        break
                else:
                    ring_mask += candidate
            if not ring_mask.is_empty() and not (a & ring_mask).is_empty():
                result.fail("RING_BUS_CONTACT", f"PATH {i} shares area with non-bus core")
        bounds = core.bbox()
        if not bounds.empty():
            n = RING_PORTS[result.source]
            # The resonator can protrude farther than an outer port. Read
            # bus end rows from geometry whenever PATHs expose them.
            if len(open_paths) == n:
                result.metrics["bus_path_count"] = n
            elif not all(len(vertical_sections(core, x)) == n for x in
                         (bounds.left + 1.5, bounds.right - 1.5)):
                result.fail("RING_PORTS", f"could not establish {n} distinct edge-to-edge buses")
    if expected and expected[0] > 1 and actual[0] > 1:
        parts = [db.Region(p) for p in core.merged().each()]
        # Sort by lower bbox edge and skip pairs that cannot violate the rule.
        threshold = math.ceil(min_gap / GRID - EPS)
        for a, b in combinations(parts, 2):
            x, y = a.bbox(), b.bbox()
            if (max(y.bottom - x.top, x.bottom - y.top) > threshold
                    or max(y.left - x.right, x.left - y.right) > threshold):
                continue
            if not separated(a, b, threshold):
                result.fail("CORE_GAP", f"parts near {a.bbox()} / {b.bbox()} fail {min_gap:g} µm")
        result.metrics["min_component_gap_interval_um"] = min_mask_gap(parts)
    if result.source in CROSSINGS:
        audit_crossing(cell, result)
    if result.source in DEFAULT_AUX or result.source.endswith("facet-test-coupon.gds"):
        primitive_under_coverage(cell, result)
    endpoints = [(index, um(p[0]), um(p[-1])) for index, _, p in path_endpoints(cell)]
    result.metrics["open_path_endpoints_um"] = endpoints
    if result.source in {"gds/InP/directional-coupler.gds", "showcase/DC.gds",
                         "gds/Lithium-Niobate/facet-test-coupon.gds"}:
        count = 5 if result.source.endswith("facet-test-coupon.gds") else 2
        bounds = core.bbox()
        a = vertical_sections(core, bounds.left + 1.5)
        b = vertical_sections(core, bounds.right - 1.5)
        result.metrics["end_sections_um"] = [[um(interval) for interval in side] for side in (a, b)]
        if len(a) != count or len(b) != count:
            result.fail("END_SECTIONS", f"expected {count} sections at each end, measured {len(a)} / {len(b)}")
    if "delay" in result.source.lower() and endpoints and len(endpoints) != 1:
        result.fail("DELAY_PATH_COUNT", f"expected one open delay PATH, found {len(endpoints)}")
    if result.source.endswith(("mach-zehnder.gds", "Y-branch.gds")):
        masks = [db.Region(path.polygon()) for path in guides]
        for a, b in combinations(masks, 2):
            joint = a & b
            if not joint.is_empty() and joint.bbox().width() > 2 * max(
                    a.bbox().height(), b.bbox().height()):
                result.fail("BRANCH_SHARED_SEGMENT", f"long coincident section {joint.bbox()}")
        # A pair of identical centreline segments is still wrong when overall
        # splitter bbox is too tall for a longitudinal-overlap heuristic.
        if result.source.endswith("mach-zehnder.gds"):
            seen = set()
            for _, _, pts in path_endpoints(cell):
                segs = {tuple(sorted(segment)) for segment in pairwise(pts)}
                if seen & segs:
                    result.fail("BRANCH_SHARED_SEGMENT", "branches reuse a full centreline segment")
                seen.update(segs)
    if result.source == "showcase/Y-branch.gds" and actual == (1, 0):
        bounds = core.bbox()
        x0, x1 = bounds.left, bounds.right
        # A nearly horizontal GDS PATH has an oblique end cap, so sampling
        # immediately inside its overall x-bbox can slice its cap corner.
        # Sample the internal branch over its entire extent, excluding a
        # terminal cap zone derived from the actual guide widths.
        cap_zone = max((g.width for g in guides), default=4) / 2 + 2
        left = vertical_sections(core, x0 + cap_zone)
        right = vertical_sections(core, x1 - cap_zone)
        if len(left) != 1 or len(right) != 2:
            result.fail("BRANCH_PORTS", f"expected 1 west and 2 east terminal sections: {left}, {right}")
        else:
            min_width = min(hi - lo for lo, hi in left + right)
            profile = []
            last_count = 1
            left_limit, right_limit = x0 + cap_zone, x1 - cap_zone
            events = sorted({left_limit, right_limit} |
                            {p.x for polygon in core.merged().each() for p in polygon.each_point_hull()
                             if left_limit < p.x < right_limit})
            for a, b in pairwise(events):
                # A longitudinal feature cannot hide between pose samples:
                # visit both ends and the centre of every vertex interval.
                for x in (a + 0.25, (a + b) / 2, b - 0.25):
                    spans = vertical_sections(core, x)
                    widths = [(hi - lo) * GRID for lo, hi in spans]
                    profile.append((x * GRID, widths))
                    if not last_count <= len(spans) <= 2 or any(hi - lo < min_width - 4 for lo, hi in spans):
                        result.fail("BRANCH_NECK", f"x={x * GRID:.6g} µm has widths {widths}")
                        break
                    last_count = len(spans)
                else:
                    continue
                break
            result.metrics["branch_sections_um"] = profile
    if result.source.endswith("disk-resonator.gds"):
        if not any(p.holes() == 0 and 0.72 < p.area() / max(1, p.bbox().area()) < 0.84
                   and abs(p.bbox().width() - p.bbox().height()) <= 2
                   for p in core.merged().each()):
            result.fail("DISK_SOLID", "no isolated solid disk was read")
    if result.source.endswith("grating-test-array.gds"):
        vertical_teeth = sum(p.bbox().height() > 5 * p.bbox().width() for p in polygons(cell))
        result.metrics["vertical_teeth"] = vertical_teeth
        if vertical_teeth != 17:
            result.fail("GRATING_TEST_TEETH", f"expected 17 deliberate test teeth, got {vertical_teeth}")


def layer_set(cell: db.Cell) -> set[tuple[int, int]]:
    layout = cell.layout()
    return {(layout.get_info(i).layer, layout.get_info(i).datatype)
            for i in layout.layer_indexes()
            if not db.Region(cell.begin_shapes_rec(i)).is_empty()}


def audit_markers(cell: db.Cell, dims: tuple[int, int], result: Result) -> None:
    half_x, half_y = (d * 500 for d in dims)
    marks = list(region(cell, (10, 0), recursive=False).merged().each())
    corners = set()
    for mark in marks:
        box = mark.bbox()
        center = box.center()
        sx, sy = (1 if p > 0 else -1 for p in (center.x, center.y))
        if ((box.right if sx > 0 else -box.left) != half_x
                or (box.top if sy > 0 else -box.bottom) != half_y
                or not 0 < mark.area() < box.area()):
            result.fail("CORNER_MARK", f"mispositioned or non-L marker {box}")
        corners.add((sx, sy))
    if cell.bbox() != db.Box(-half_x, -half_y, half_x, half_y) or len(marks) != 4 or len(corners) != 4:
        result.fail("CORNER_MARK", "four distinct L corners and fixed die dimensions required")


def audit_silicon(cell: db.Cell, name: str, result: Result) -> None:
    dims, _, _, ends, expected = SIPH[name]
    if layer_set(cell) != {(1, 0), (10, 0)}:
        result.fail("SIPH_LAYERS", "expected 1/0 core and 10/0 registration only")
    audit_markers(cell, dims, result)
    audit_device(cell, result, expected, min_gap=0.20, path_width=500)
    measured = edge_ports(region(cell, (1, 0)), dims[0] * 500, ends, result)
    for sign, wanted in zip((-1, 1), SIPH_TERMINALS_UM[name]):
        positions = [y for side, y in measured if side == sign]
        if len(positions) != len(wanted) or any(abs(actual - expect / GRID) > 1
                                              for actual, expect in zip(positions, wanted)):
            result.fail("SIPH_PORT_MOVED", f"x={sign * dims[0] / 2:g} µm:"
                        f" y={[y * GRID for y in positions]} µm, expected {wanted}")
    if name in {"mzi", "mmi-tree"}:
        audit_mmi_joints(cell, result, 6 if name == "mzi" else 9)


def audit_mpw(cell: db.Cell, silicon: db.Cell, name: str, result: Result) -> None:
    dims, block, rows, end_counts, expected = SIPH[name]
    width, height = (value * 1000 for value in block)
    half_x, half_y = width // 2, height // 2
    sx, sy = (value * 500 for value in dims)
    if layer_set(cell) != {(1, 0), (2, 0), (10, 0)}:
        result.fail("MPW_LAYERS", "expected 1/0, 2/0, 10/0 only")
    audit_markers(cell, block, result)
    instances = list(cell.each_inst())
    expected_ys = [round((i + 0.5) * height / rows) - half_y for i in range(rows)]
    actual_ys = []
    for inst in instances:
        if (inst.na * inst.nb > 1 or inst.is_complex() or inst.trans.angle
                or inst.trans.is_mirror() or inst.trans.disp.x):
            result.fail("MPW_ROW_TRANSFORM", f"unexpected non-translation instance {inst}")
        actual_ys.append(inst.trans.disp.y)
    result.metrics["row_y_um"] = [y * GRID for y in sorted(actual_ys)]
    if len({inst.cell_index for inst in instances}) != 1 or sorted(actual_ys) != expected_ys:
        result.fail("MPW_ROWS", f"bad row replication or y rows: {actual_ys}")
    if (not region(cell, (1, 0), False).is_empty()
            or not region(cell, (2, 0), False).is_empty()):
        result.fail("MPW_TOP_OPTICS", "unexpected optical shapes at top level")
    source = region(silicon, (1, 0)).merged()
    native_layer = silicon.layout().find_layer(1, 0)
    original_shapes = Counter(shape.to_s() for shape in silicon.shapes(native_layer).each())
    ports = edge_ports(source, sx, end_counts, result)
    quarter = db.Region(db.Box(-sx, -sy, sx, sy))
    observed = []
    for child_index in sorted({inst.cell_index for inst in instances}):
        child = cell.layout().cell(child_index)
        if not region(child, (10, 0)).is_empty() or list(child.each_inst()):
            result.fail("MPW_CHILD_HIERARCHY", "row must have no nested marks or unexpected child")
        core = region(child, (1, 0)).merged()
        # Check primitive identity before Booleans. Clipping a combined Region
        # whose old annular PATH crosses its own GDS end caps can re-round the
        # seam vertices differently from merging the original annulus. Split
        # native and supplemental shapes so both XOR operands use the same
        # Boolean order, then test whether supplemental routes change the mask
        # anywhere inside the native footprint.
        remaining = original_shapes.copy()
        matched, supplemental = db.Region(), db.Region()
        child_layer = child.layout().find_layer(1, 0)
        if child_layer is not None:
            for shape in child.shapes(child_layer).each():
                identity = shape.to_s()
                if remaining[identity]:
                    matched.insert(shape.polygon)
                    remaining[identity] -= 1
                else:
                    supplemental.insert(shape.polygon)
        difference = (matched.merged() ^ source) | ((supplemental & quarter) - source)
        result.metrics["native_mask_xor_area_dbu2"] = difference.area()
        if any(remaining.values()) or not difference.is_empty():
            result.fail("MPW_SOURCE_XOR", f"{sum(remaining.values())} native primitives missing or modified;"
                        f" {difference.area()} DBU² native mask XOR in {child.name}: {difference.bbox()}")
        if name in {"dual-ring", "ring-bank"}:
            for index, path in enumerate(paths(child), 1):
                audit_path_seam(path, result, index)
        elif name in {"mzi", "mmi-tree"}:
            audit_mmi_joints(child, result, 6 if name == "mzi" else 9)
        if topology(core) != expected:
            result.fail("MPW_CORE_TOPOLOGY", f"expected {expected}, measured {topology(core)}")
        tooth_polygons = polygons(child, (2, 0))
        remainder = db.Region()
        tooth_positions = set()
        for tooth in tooth_polygons:
            box = tooth.bbox()
            if not tooth.is_box():
                result.fail("MPW_TOOTH_SHAPE", f"non-rectangular tooth {box}")
            tooth_positions.add((box.left, box.bottom, box.right, box.top))
            remainder.insert(tooth)
        if len(tooth_polygons) != len(tooth_positions):
            result.fail("MPW_TOOTH_DUPLICATE", "2/0 has duplicate teeth")
        for sign, y in ports:
            tip = sign * (half_x - 250000)
            coordinates = []
            for n in range(20):
                a = tip + sign * (130000 + n * 630)
                b = a + sign * 320
                coordinates.append((min(a, b), y - 6000, max(a, b), y + 6000))
            for coord in coordinates:
                if coord in tooth_positions:
                    tooth_positions.remove(coord)
                else:
                    result.fail("MPW_TOOTH", f"missing or offset tooth on {'WE'[sign > 0]} at {um((coord[0], y))}")
            contact = vertical_sections(core, tip + sign * 129997.5)
            before = vertical_sections(core, sign * (sx + 1.5))
            after = vertical_sections(core, tip - sign * 1.5)
            # Compare taper and lead against physical transverse sections, also
            # checking that the port and the first grating tooth share the intended face.
            if not any(abs(lo - (y - 6000)) <= 2 and abs(hi - (y + 6000)) <= 2
                       for lo, hi in contact):
                result.fail("MPW_TAPER_END", f"terminal at {um((tip, y))}")
            if not all(any(abs(lo - (y - 250)) <= 2 and abs(hi - (y + 250)) <= 2
                           for lo, hi in section_at) for section_at in (before, after)):
                result.fail("MPW_PORT_MOVED", f"lead does not align at {um((sign * sx, y))}")
            first = db.Region(db.Box(*coordinates[0]))
            if not (first & core).is_empty() or first.interacting(core).is_empty():
                result.fail("MPW_FIRST_TOOTH_FACE", f"first tooth does not share only its seam at {um((tip, y))}")
            observed.append((sign, y * GRID, 20))
        if tooth_positions:
            result.fail("MPW_TOOTH_EXTRA", f"{len(tooth_positions)} extra or shifted 2/0 teeth")
        if core.bbox().top >= height / (2 * rows) or core.bbox().bottom <= -height / (2 * rows):
            result.fail("MPW_ROW_CLEARANCE", f"row core reaches its neighbour allocation: {core.bbox()}")
        if not remainder.is_empty() and (remainder.bbox().top >= height / (2 * rows)
                                        or remainder.bbox().bottom <= -height / (2 * rows)):
            result.fail("MPW_ROW_CLEARANCE", "grating exceeds row allocation")
    result.metrics["row_ports"] = observed
    result.metrics["components_holes"] = topology(region(cell, (1, 0)))


def expected_flat_preview(top: db.Cell) -> list[tuple[tuple[int, int], tuple]]:
    """Lossless A0 contour contract, from recursive GDS transforms and all holes."""
    bounds, layout = top.bbox(), top.layout()
    cx, cy = (bounds.left + bounds.right) / 2, (bounds.bottom + bounds.top) / 2
    expected = []
    for layer in layout.layer_indexes():
        info = layout.get_info(layer)
        iterator = top.begin_shapes_rec(layer)
        while not iterator.at_end():
            shape = iterator.shape()
            if shape.is_box() or shape.is_polygon() or shape.is_path():
                polygon = shape.polygon.transformed(iterator.trans())
                rings = [polygon.each_point_hull(),
                         *(polygon.each_point_hole(n) for n in range(polygon.holes()))]
                for ring in rings:
                    pts = tuple((p.x - cx, p.y - cy) for p in ring)
                    if pts:
                        expected.append(((info.layer, info.datatype), (*pts, pts[0])))
            iterator.next()
    return expected


def audit_flat_preview(top: db.Cell, contours: list, result: Result) -> None:
    expected = expected_flat_preview(top)
    # Preserve half-grid centres rather than silently rounding odd bboxes.
    observed = Counter(tuple((round(x / GRID * 2) / 2, round(y / GRID * 2) / 2)
                       for x, y in line) for line in contours)
    missing_by_layer = Counter()
    for layer, line in expected:
        if observed[line]:
            observed[line] -= 1
        else:
            missing_by_layer[layer] += 1
    if missing_by_layer or any(observed.values()):
        absent = ", ".join(f"{a}/{b}: {count}" for (a, b), count in sorted(missing_by_layer.items()))
        extra = sum(observed.values())
        result.fail("PREVIEW_COVERAGE", f"missing rings by layer [{absent}], extra/shifted {extra}")
    result.metrics["flat_preview"] = {
        "expected_rings": len(expected), "actual_rings": len(contours),
        "expected_points": sum(len(points) for _, points in expected),
        "actual_points": sum(map(len, contours)),
    }


def audit_hierarchy_preview(top: db.Cell, preview: dict, result: Result) -> None:
    """Decode the public U payload and compare expanded polygons, including hole assignment."""
    def canonical(points):
        ring = tuple(points)
        at = min(range(len(ring)), key=ring.__getitem__)
        a = ring[at:]+ring[:at]
        return min(a, (a[0], *reversed(a[1:])))

    def grid_point(p):
        return tuple(round(value*2000) for value in p)

    expected = Counter()
    expected_points = 0
    bounds = top.bbox()
    cx,cy = (bounds.left+bounds.right)/2, (bounds.bottom+bounds.top)/2
    layout = top.layout()
    layers = {}
    for i in layout.layer_indexes():
        info = layout.get_info(i)
        key = (info.layer,info.datatype)
        iterator = top.begin_shapes_rec(i)
        while not iterator.at_end():
            shape = iterator.shape()
            if shape.is_box() or shape.is_polygon() or shape.is_path():
                poly = shape.polygon.transformed(iterator.trans())
                rings = [poly.each_point_hull(),*(poly.each_point_hole(j) for j in range(poly.holes()))]
                rings = [canonical(tuple((round(2*(p.x-cx)),round(2*(p.y-cy))) for p in r)) for r in rings]
                expected[key,rings[0],tuple(sorted(rings[1:]))] += 1
                expected_points += sum(len(r)+1 for r in rings)
            iterator.next()
        b = top.bbox_per_layer(i)
        if not b.empty():
            layers[key] = tuple(round(2*v) for v in (b.left-cx,b.bottom-cy,b.right-cx,b.top-cy))

    actual = Counter()
    actual_points = 0
    count = 0
    try:
        detail = preview["detail"]
        if preview["version"]!=1 or preview["detail_status"]!="exact":
            raise ValueError("expected exact hierarchy for these bounded examples")
        overview = preview["overview"]
        if {tuple(row[:2]):grid_point(row[2]) for row in overview["layers"]} != layers:
            raise ValueError("overview layer extents differ")
        if grid_point(overview["bbox"]) != tuple(round(2*v) for v in
                (bounds.left-cx,bounds.bottom-cy,bounds.right-cx,bounds.top-cy)):
            raise ValueError("overview full extent differs")

        cells = detail["cells"]
        if len(cells)>4096:
            raise ValueError("too many cells in preview")

        def expand(index, apply, stack):
            nonlocal actual_points,count
            if index in stack or len(stack)>32 or count>100000 or actual_points>1000000:
                raise ValueError("unexpected cyclic or oversized hierarchy")
            count += 1
            cell = cells[index]
            for layer,datatype,polygons in cell["layers"]:
                for polygon in polygons:
                    if any(len(line)<4 or line[0]!=line[-1] for line in polygon):
                        raise ValueError("open or degenerate polygon")
                    rings = [canonical([grid_point(apply(x,y)) for x,y in line[:-1]]) for line in polygon]
                    actual[layer,datatype,rings[0],tuple(sorted(rings[1:]))] += 1
                    actual_points += sum(len(r)+1 for r in rings)
            for child,(a,b,c,d,tx,ty),(na,nb,ax,ay,bx,by) in cell["instances"]:
                if min(na,nb)<1 or na*nb>100000:
                    raise ValueError("invalid repetition")
                for i in range(na):
                    for j in range(nb):
                        ox,oy = tx+i*ax+j*bx,ty+i*ay+j*by
                        expand(child,lambda x,y:apply(a*x+c*y+ox,b*x+d*y+oy),(*stack,index))

        ox,oy=detail["origin"]
        expand(detail["root"],lambda x,y:(x+ox,y+oy),())
        if actual_points!=detail["expanded_points"] or count!=detail["expanded_cells"]:
            raise ValueError("declared expanded counts differ from decoded counts")
        expected = Counter({(layer[0],layer[1],hull,holes):n for (layer,hull,holes),n in expected.items()})
        if actual!=expected:
            absent = Counter()
            for (layer,datatype,_,_),n in (expected-actual).items():
                absent[f"{layer}/{datatype}"] += n
            raise ValueError(f"missing/shifted polygons by layer {dict(absent)}; extras {sum((actual-expected).values())}")
    except (KeyError,TypeError,IndexError,ValueError) as exc:
        result.fail("PREVIEW_HIERARCHY",str(exc))
    result.metrics["hierarchy_preview"] = {
        "legacy": preview.get("legacy"),"expanded_cells":count,"source_points":expected_points,
        "decoded_points":actual_points,"source_polygons":sum(expected.values()),
        "decoded_polygons":sum(actual.values()),"layers":sorted(layers),
    }


def read_gds(path: Path) -> tuple[db.Layout, db.Cell]:
    layout = db.Layout()
    layout.read(str(path))
    tops = list(layout.top_cells())
    if len(tops) != 1 or tops[0].bbox().empty():
        raise ValueError(f"expected exactly one nonempty GDS top in {path.name}")
    if not math.isclose(layout.dbu, GRID, abs_tol=1e-12, rel_tol=0):
        raise ValueError(f"expected {GRID} µm DBU; got {layout.dbu:g}")
    return layout, tops[0]


def audit_file(examples: Path, key: str, contracts: dict | None = None) -> Result:
    result = Result(key)
    path = examples / key
    try:
        layout, top = read_gds(path)
        result.metrics.update({"sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                               "top": top.name, "dbu_um": layout.dbu,
                               "bbox_um": [um(xy(p)) for p in (top.bbox().p1, top.bbox().p2)],
                               "layers": sorted(layer_set(top))})
        if key.startswith("gds/"):
            inst = list(top.each_inst())
            unit = inst[0].cell if len(inst) == 1 else None
            if unit is None:
                result.fail("UNIT_HIERARCHY", "no unique repeated unit")
                return result
        else:
            unit = top
        if key in ARRAYS:
            result.metrics["components_holes"] = topology(region(unit, (1, 0)))
            audit_array(unit, ARRAYS[key], (contracts or {}).get(key), result)
        elif key.startswith("silicon/"):
            audit_silicon(unit, path.stem, result)
        elif key.startswith("mpw/"):
            source_path = examples / "silicon/gds/SiPh" / path.name
            source_layout, source = read_gds(source_path)
            audit_mpw(unit, source, path.stem, result)
        else:
            audit_device(unit, result, DEFAULT_TOPOLOGY.get(key))
    except (KeyError, OSError, RuntimeError, ValueError) as exc:
        result.fail("READBACK", str(exc))
    return result


def inventory() -> set[str]:
    return (set(ARRAYS) | set(DEFAULT_TOPOLOGY) | DEFAULT_AUX
            | {f"{family}/gds/{layer}/{name}.gds" for name in SIPH
               for family, layer in (("silicon", "SiPh"), ("mpw", "MPW"))})


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, epilog=(
        "Contract JSON is keyed by examples-relative AWG path. Each value has "
        "delta_um, gap_um, min_segments and/or max_chord_um, left and right. Each side has array and port "
        "with polyline_um (in physical order shared by both sides), embed_um=[min,max], "
        "optional focus_um or axis, optional width_um/width_tol_um and angle_deg; port also requires "
        "terminals_um or terminal_x_um and terminal_pitch_um. "
        "Bundled examples use the in-tree confocal contract unless overridden. "
        "Geometry which cannot establish that contract emits diagnostics and fails."))
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[2])
    parser.add_argument("--contracts", type=Path)
    parser.add_argument("--preview", action="store_true",
                        help="also audit the public hierarchical preview API")
    parser.add_argument("--json", type=Path, help="full measured evidence destination")
    args = parser.parse_args()
    contracts = json.loads(args.contracts.read_text(encoding="utf-8-sig")) if args.contracts else None
    results = [audit_file(args.root / "examples", key, contracts) for key in sorted(inventory())]
    if args.preview:
        import sys
        sys.path.insert(0, str(args.root.resolve()))
        from wafer_studio.sources import contour_preview, read_path

        for result in results:
            file = args.root / "examples" / result.source
            if not file.is_file():
                continue
            layout, top = read_gds(file)
            _, preview = contour_preview(read_path(file))
            audit_hierarchy_preview(top, preview, result)
    actual = {path.relative_to(args.root / "examples").as_posix()
              for path in (args.root / "examples").rglob("*.gds")}
    if actual != inventory():
        result = Result("examples")
        result.fail("DEVICE_FILESET", f"missing {sorted(inventory() - actual)}, extra {sorted(actual - inventory())}")
        results.append(result)
    if args.json:
        args.json.write_text(json.dumps([asdict(r) for r in results], indent=2, ensure_ascii=False),
                             encoding="utf-8")
    for result in results:
        print(f"{'FAIL' if result.findings else 'PASS'} {result.source}")
        for finding in result.findings:
            print(f"  {finding.code}: {finding.detail}")
    return int(any(result.findings for result in results))


if __name__ == "__main__":
    raise SystemExit(main())
