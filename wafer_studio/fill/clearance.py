"""Provably sound exact uncut-edge Euclidean clearance and safety verification.

Separated cleanly from tiled area accounting so distance checks NEVER use
tile-clipped edges or KLayout mode=2 sized() intersection as an admission gate.
"""

from dataclasses import dataclass
import math
import time

import klayout.db as db

from ..model import MAX_GDS_COORD
from .validate import FillContext, FillError, FillParams, conservative_box_dbu

AREA_SHAPE_FLAGS = db.Shapes.SPolygons | db.Shapes.SBoxes | db.Shapes.SPaths


@dataclass(frozen=True)
class ClearanceViolation:
    avoid_layer: tuple[int, int]
    fill_layer: tuple[int, int]
    dist_sq_num: int
    dist_sq_den: int
    fill_edge: tuple[int, int, int, int]
    avoid_edge: tuple[int, int, int, int]
    kind: str  # "overlap" | "intersect" | "distance"

    @property
    def distance_dbu(self) -> float:
        if self.dist_sq_num <= 0:
            return 0.0
        return math.sqrt(self.dist_sq_num / self.dist_sq_den)


def _orient(ax: int, ay: int, bx: int, by: int, cx: int, cy: int) -> int:
    return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)


def _on_segment(ax: int, ay: int, bx: int, by: int, cx: int, cy: int) -> bool:
    return (min(ax, bx) <= cx <= max(ax, bx)) and (min(ay, by) <= cy <= max(ay, by))


def _same_ray(ax: int, ay: int, bx: int, by: int) -> bool:
    return (ax * by - ay * bx) == 0 and (ax * bx + ay * by) > 0


def _ray_in_open_sector(rx: int, ry: int, ax: int, ay: int, bx: int, by: int) -> bool:
    """Return True iff non-zero ray r lies strictly inside the open CCW angular sector (a, b)."""
    ab = ax * by - ay * bx
    ar = ax * ry - ay * rx
    rb = rx * by - ry * bx
    if ab > 0:
        return ar > 0 and rb > 0
    if ab < 0:
        return ar > 0 or rb > 0
    if ax * bx + ay * by < 0:
        return ar > 0
    return False


def _open_sectors_overlap(a1x: int, a1y: int, b1x: int, b1y: int,
                          a2x: int, a2y: int, b2x: int, b2y: int) -> bool:
    """Return True iff two open CCW sectors (a1, b1) and (a2, b2) have non-empty intersection.

    For KLayout normalized polygons (CW outer hull, CCW holes), the solid interior lies
    strictly to the RIGHT of every directed edge p1 -> p2, so at any vertex v with
    previous vertex p0 and next vertex p2, the open interior angular sector is always
    CCW from a = (p0 - v) to b = (p2 - v). Along an open edge (p1, p2), the interior
    half-plane is the flat 180-degree CCW sector from a = (p1 - p2) to b = (p2 - p1).
    """
    if (_ray_in_open_sector(a1x, a1y, a2x, a2y, b2x, b2y)
            or _ray_in_open_sector(b1x, b1y, a2x, a2y, b2x, b2y)
            or _ray_in_open_sector(a2x, a2y, a1x, a1y, b1x, b1y)
            or _ray_in_open_sector(b2x, b2y, a1x, a1y, b1x, b1y)):
        return True
    return _same_ray(a1x, a1y, a2x, a2y) and _same_ray(b1x, b1y, b2x, b2y)


def edges_intrude_zero(fp0x: int, fp0y: int, x1: int, y1: int, x2: int, y2: int, fp3x: int, fp3y: int,
                       ap0x: int, ap0y: int, u1: int, v1: int, u2: int, v2: int, ap3x: int, ap3y: int) -> str | None:
    """Exact integer predicate for positive-area local intrusion between two directed polygon edges at d == 0.

    Both edges must belong to normalized simple rings whose solid interior lies strictly
    to the RIGHT of p1 -> p2 (KLayout's CW outer hull / CCW hole convention).
    Returns:
      - "intersect" on strict open-edge crossing,
      - "overlap" on same-direction collinear segment overlap or vertex/edge interior sector overlap,
      - None for disjoint edges, legal external point contact, or legal opposite-direction shared edges.
    """
    if (max(x1, x2) < min(u1, u2) or max(u1, u2) < min(x1, x2)
            or max(y1, y2) < min(v1, v2) or max(v1, v2) < min(y1, y2)):
        return None
    o1 = _orient(x1, y1, x2, y2, u1, v1)
    o2 = _orient(x1, y1, x2, y2, u2, v2)
    o3 = _orient(u1, v1, u2, v2, x1, y1)
    o4 = _orient(u1, v1, u2, v2, x2, y2)

    # 1. Strict interior-interior crossing
    if ((o1 > 0 and o2 < 0) or (o1 < 0 and o2 > 0)) and ((o3 > 0 and o4 < 0) or (o3 < 0 and o4 > 0)):
        return "intersect"

    # 2. Collinear edges: same-direction positive-length overlap means interiors share the same side.
    if o1 == 0 and o2 == 0:
        if x1 != x2:
            lo = max(min(x1, x2), min(u1, u2))
            hi = min(max(x1, x2), max(u1, u2))
        else:
            lo = max(min(y1, y2), min(v1, v2))
            hi = min(max(y1, y2), max(v1, v2))
        if lo > hi:
            return None
        if lo < hi and (x2 - x1) * (u2 - u1) + (y2 - y1) * (v2 - v1) > 0:
            return "overlap"

    # 3. Exact vertex-on-edge / shared-vertex interior angular sector overlap
    if o3 == 0 and _on_segment(u1, v1, u2, v2, x1, y1):
        a1x, a1y, b1x, b1y = fp0x - x1, fp0y - y1, x2 - x1, y2 - y1
        if x1 == u1 and y1 == v1:
            a2x, a2y, b2x, b2y = ap0x - u1, ap0y - v1, u2 - u1, v2 - v1
        elif x1 == u2 and y1 == v2:
            a2x, a2y, b2x, b2y = u1 - u2, v1 - v2, ap3x - u2, ap3y - v2
        else:
            a2x, a2y, b2x, b2y = u1 - u2, v1 - v2, u2 - u1, v2 - v1
        if _open_sectors_overlap(a1x, a1y, b1x, b1y, a2x, a2y, b2x, b2y):
            return "overlap"

    if o4 == 0 and _on_segment(u1, v1, u2, v2, x2, y2):
        a1x, a1y, b1x, b1y = x1 - x2, y1 - y2, fp3x - x2, fp3y - y2
        if x2 == u1 and y2 == v1:
            a2x, a2y, b2x, b2y = ap0x - u1, ap0y - v1, u2 - u1, v2 - v1
        elif x2 == u2 and y2 == v2:
            a2x, a2y, b2x, b2y = u1 - u2, v1 - v2, ap3x - u2, ap3y - v2
        else:
            a2x, a2y, b2x, b2y = u1 - u2, v1 - v2, u2 - u1, v2 - v1
        if _open_sectors_overlap(a1x, a1y, b1x, b1y, a2x, a2y, b2x, b2y):
            return "overlap"

    if o1 == 0 and _on_segment(x1, y1, x2, y2, u1, v1) and (u1 != x1 or v1 != y1) and (u1 != x2 or v1 != y2):
        a1x, a1y, b1x, b1y = x1 - x2, y1 - y2, x2 - x1, y2 - y1
        a2x, a2y, b2x, b2y = ap0x - u1, ap0y - v1, u2 - u1, v2 - v1
        if _open_sectors_overlap(a1x, a1y, b1x, b1y, a2x, a2y, b2x, b2y):
            return "overlap"

    if o2 == 0 and _on_segment(x1, y1, x2, y2, u2, v2) and (u2 != x1 or v2 != y1) and (u2 != x2 or v2 != y2):
        a1x, a1y, b1x, b1y = x1 - x2, y1 - y2, x2 - x1, y2 - y1
        a2x, a2y, b2x, b2y = u1 - u2, v1 - v2, ap3x - u2, ap3y - v2
        if _open_sectors_overlap(a1x, a1y, b1x, b1y, a2x, a2y, b2x, b2y):
            return "overlap"

    return None


def _iter_simple_polygons(shape: db.Shape, trans: db.ICplxTrans):
    """Yield clean, uncut, normalized polygons (CW outer hull, CCW holes) for a single primitive.

    Resolves GDSII keyhole slits, collinear vertices, and self-intersections per individual
    primitive without merging distinct primitives or clipping to tile boundaries.
    """
    if shape.is_path() and shape.path.width == 0:
        return
    if shape.is_box() and not trans.is_complex():
        box = shape.box.transformed(trans.s_trans())
        if box.width() > 0 and box.height() > 0:
            yield db.Polygon(box)
        return
    poly = shape.polygon.transformed(trans)
    pb = poly.bbox()
    if pb.width() <= 0 or pb.height() <= 0:
        return
    if poly.is_box():
        yield poly
        return
    yield from db.Region(poly).each_merged()


def _iter_ring_edges_with_neighbors(pts: list[tuple[int, int]]):
    n = len(pts)
    if n < 3:
        return
    for i in range(n):
        p0 = pts[i - 1]
        p1 = pts[i]
        p2 = pts[(i + 1) % n]
        p3 = pts[(i + 2) % n]
        if p1 != p2:
            yield p0[0], p0[1], p1[0], p1[1], p2[0], p2[1], p3[0], p3[1]


def _iter_polygon_edges_with_neighbors(poly: db.Polygon):
    """Yield (p0x, p0y, p1x, p1y, p2x, p2y, p3x, p3y) for every hull and hole edge."""
    if poly.is_box():
        b = poly.bbox()
        # KLayout CW outer hull order: interior strictly on the RIGHT of each edge.
        hull = [(b.left, b.bottom), (b.left, b.top), (b.right, b.top), (b.right, b.bottom)]
        yield from _iter_ring_edges_with_neighbors(hull)
        return
    hull = [(pt.x, pt.y) for pt in poly.each_point_hull()]
    yield from _iter_ring_edges_with_neighbors(hull)
    for h_idx in range(poly.holes()):
        hole = [(pt.x, pt.y) for pt in poly.each_point_hole(h_idx)]
        yield from _iter_ring_edges_with_neighbors(hole)


def segments_intersect(x1: int, y1: int, x2: int, y2: int,
                       u1: int, v1: int, u2: int, v2: int) -> bool:
    """Exact integer closed-segment intersection test (handles collinear & degenerate edges)."""
    if (max(x1, x2) < min(u1, u2) or max(u1, u2) < min(x1, x2)
            or max(y1, y2) < min(v1, v2) or max(v1, v2) < min(y1, y2)):
        return False
    o1 = _orient(x1, y1, x2, y2, u1, v1)
    o2 = _orient(x1, y1, x2, y2, u2, v2)
    o3 = _orient(u1, v1, u2, v2, x1, y1)
    o4 = _orient(u1, v1, u2, v2, x2, y2)
    if ((o1 > 0 and o2 < 0) or (o1 < 0 and o2 > 0)) and ((o3 > 0 and o4 < 0) or (o3 < 0 and o4 > 0)):
        return True
    if o1 == 0 and _on_segment(x1, y1, x2, y2, u1, v1):
        return True
    if o2 == 0 and _on_segment(x1, y1, x2, y2, u2, v2):
        return True
    if o3 == 0 and _on_segment(u1, v1, u2, v2, x1, y1):
        return True
    if o4 == 0 and _on_segment(u1, v1, u2, v2, x2, y2):
        return True
    return False


def point_to_segment_sq(px: int, py: int, ax: int, ay: int, bx: int, by: int) -> tuple[int, int]:
    """Return exact rational (numerator, denominator) squared Euclidean distance in DBU^2.

    Uses Python arbitrary-precision integers (zero fixed-width overflow). Handles
    degenerate zero-length segments (A == B) cleanly.
    """
    dx = bx - ax
    dy = by - ay
    len2 = dx * dx + dy * dy
    apx = px - ax
    apy = py - ay
    if len2 == 0:
        return apx * apx + apy * apy, 1
    dot = apx * dx + apy * dy
    if dot <= 0:
        return apx * apx + apy * apy, 1
    if dot >= len2:
        bpx = px - bx
        bpy = py - by
        return bpx * bpx + bpy * bpy, 1
    cross = apx * dy - apy * dx
    return cross * cross, len2


def segment_distance_below(x1: int, y1: int, x2: int, y2: int,
                           u1: int, v1: int, u2: int, v2: int,
                           d: int, d2: int) -> tuple[bool, int, int]:
    """Exact integer predicate: is Euclidean distance between two closed segments strictly < d?

    Returns (is_below, dist_sq_num, dist_sq_den). Distance == d is allowed (returns False).
    """
    if segments_intersect(x1, y1, x2, y2, u1, v1, u2, v2):
        return True, 0, 1
    best_num = None
    best_den = 1
    for (px, py, ax, ay, bx, by) in (
        (x1, y1, u1, v1, u2, v2),
        (x2, y2, u1, v1, u2, v2),
        (u1, v1, x1, y1, x2, y2),
        (u2, v2, x1, y1, x2, y2),
    ):
        num, den = point_to_segment_sq(px, py, ax, ay, bx, by)
        if num < d2 * den:
            if best_num is None or num * best_den < best_num * den:
                best_num = num
                best_den = den
    if best_num is not None:
        return True, best_num, best_den
    return False, 0, 1


def _grid_ticks(lo: int, hi: int, step: int) -> list[int]:
    step = max(1, step)
    ticks = list(range(lo, hi, step))
    if not ticks or ticks[-1] < hi:
        ticks.append(hi)
    return ticks


def _check_safe_circle_and_protected(top: db.Cell, fill_layer_idx: int,
                                     safe_region: db.Region, ctx: FillContext,
                                     params: FillParams, start_t: float,
                                     time_budget_s: float) -> None:
    """Verify every fill shape lies strictly within safe_region and clears all protected_boxes."""
    bounds = safe_region.bbox()
    fill_bbox = top.bbox_per_layer(fill_layer_idx)
    if fill_bbox.empty():
        return
    if (fill_bbox.left < bounds.left or fill_bbox.bottom < bounds.bottom
            or fill_bbox.right > bounds.right or fill_bbox.top > bounds.top):
        raise FillError(
            "FILL_CLEARANCE",
            "Readback fill geometry extends outside the usable wafer or exposure field.",
            "fill",
            details={"reason": "safe_circle"},
        )

    tile_step = max(1, round(10_000.0 / ctx.dbu_um))
    xs = _grid_ticks(bounds.left, bounds.right, tile_step)
    ys = _grid_ticks(bounds.bottom, bounds.top, tile_step)
    nx, ny = len(xs) - 1, len(ys) - 1

    # Bucket conservatively expanded protected boxes per tile
    prot_buckets: dict[tuple[int, int], list[db.Box]] = {}
    for box_um in ctx.protected_boxes:
        expanded = conservative_box_dbu(box_um, ctx.dbu_um, pad_dbu=params.clearance_dbu)
        if not expanded.overlaps(bounds):
            continue
        ix0 = max(0, (expanded.left - bounds.left) // tile_step)
        ix1 = min(nx - 1, (expanded.right - 1 - bounds.left) // tile_step)
        iy0 = max(0, (expanded.bottom - bounds.bottom) // tile_step)
        iy1 = min(ny - 1, (expanded.top - 1 - bounds.bottom) // tile_step)
        for ix in range(ix0, ix1 + 1):
            for iy in range(iy0, iy1 + 1):
                prot_buckets.setdefault((ix, iy), []).append(expanded)

    for ix in range(nx):
        tx0, tx1 = xs[ix], xs[ix + 1]
        for iy in range(ny):
            if time.perf_counter() - start_t > time_budget_s:
                raise FillError("FILL_INVALID",
                                f"Clearance verification exceeded time budget ({time_budget_s:.0f}s).",
                                "fill")
            ty0, ty1 = ys[iy], ys[iy + 1]
            tb = db.Box(tx0, ty0, tx1, ty1)
            tb_reg = db.Region(tb)
            itf = top.begin_shapes_rec_touching(fill_layer_idx, tb)
            itf.shape_flags = AREA_SHAPE_FLAGS
            raw_fill = db.Region(itf)
            if raw_fill.is_empty():
                continue
            tile_fill = raw_fill & tb_reg
            if tile_fill.is_empty():
                continue
            tile_safe = safe_region & tb_reg
            if tile_safe.is_empty() or not (tile_fill - tile_safe).is_empty():
                raise FillError(
                    "FILL_CLEARANCE",
                    "Readback fill geometry extends outside the usable wafer or exposure field.",
                    "fill",
                    details={"reason": "safe_circle"},
                )
            pboxes = prot_buckets.get((ix, iy))
            if pboxes:
                prot_reg = db.Region(pboxes) & tb_reg
                if not (tile_fill & prot_reg).is_empty():
                    raise FillError(
                        "FILL_CLEARANCE",
                        f"Readback fill intrudes into a protected zone or its {params.clearance_um} µm clearance margin.",
                        "fill.clearance_um",
                        details={"reason": "protected_box"},
                    )


def find_source_clearance_violation(layout: db.Layout, top: db.Cell,
                                    fill_layer: tuple[int, int],
                                    avoid_layers: list[tuple[int, int]],
                                    clearance_dbu: int,
                                    *, start_t: float,
                                    time_budget_s: float) -> ClearanceViolation | None:
    """Provably complete check for interior overlap and exact uncut-edge Euclidean distance < clearance_dbu.

    Guarantees:
      1. Zero reliance on KLayout sized() intersection or unproved separation_check empty results.
      2. Unconditional unclipped polygon area overlap check across all tiles (catches containment,
         identical polygons, and grid-visible overlap for both d == 0 and d > 0 without losing
         tile-boundary slivers).
      3. Spatial partitioning over tiles T with avoid query T.enlarged(d, d), positive-area
         candidate edge-bbox prefiltering (padding by max(d, 1) so horizontal/vertical edges at
         d == 0 never degenerate to zero-area boxes), active-set X-interval sweep over UNCUT
         normalized hull+hole edges:
           - For d == 0: exact arbitrary-precision integer strict-crossing, same-direction
             collinear overlap, and open interior angular-sector overlap tests (allowing legal
             external point contact and opposite-direction external shared edges, while catching
             sub-DBU slivers, vertex-through-edge/reflex intrusions, and hole crossings).
           - For d > 0: exact arbitrary-precision integer segment intersection + bidirectional
             point-to-segment comparison (`cross^2 < d^2 * len^2`).
    """
    fill_idx = layout.find_layer(*fill_layer)
    if fill_idx is None:
        return None
    fill_bbox = top.bbox_per_layer(fill_idx)
    if fill_bbox.empty():
        return None

    avoid_pairs = [(pair, layout.find_layer(*pair)) for pair in avoid_layers]
    avoid_pairs = [(pair, idx) for pair, idx in avoid_pairs if idx is not None]
    if not avoid_pairs:
        return None

    d = clearance_dbu
    d2 = d * d
    box_pad = d if d > 0 else 1
    # Choose tile step so spatial queries stay compact while limiting tile count.
    tile_step = max(d * 10, 2_000_000)
    xs = _grid_ticks(fill_bbox.left, fill_bbox.right, tile_step)
    ys = _grid_ticks(fill_bbox.bottom, fill_bbox.top, tile_step)
    nx, ny = len(xs) - 1, len(ys) - 1

    for ix in range(nx):
        tx0, tx1 = xs[ix], xs[ix + 1]
        for iy in range(ny):
            if time.perf_counter() - start_t > time_budget_s:
                raise FillError("FILL_INVALID",
                                f"Clearance verification exceeded time budget ({time_budget_s:.0f}s).",
                                "fill")
            ty0, ty1 = ys[iy], ys[iy + 1]
            tb = db.Box(tx0, ty0, tx1, ty1)

            # Query UNCUT fill polygons touching tile T. Never skip a tile based on
            # tile-clipped emptiness, because a sub-DBU crossing or boundary-touching
            # polygon can clip to empty while its uncut edges still intrude inside T.
            itf = top.begin_shapes_rec_touching(fill_idx, tb)
            itf.shape_flags = AREA_SHAPE_FLAGS
            f_raw = db.Region(itf)
            if f_raw.is_empty():
                continue

            q_avoid = tb.enlarged(d, d) if d > 0 else tb

            # 1. Unconditional unclipped exact area overlap check (catches containment,
            #    coincident polygons, and grid-visible overlap for both d == 0 and d > 0).
            #    Also collect UNCUT normalized avoid edges with layer provenance for BOTH d == 0 and d > 0.
            avoid_edges_d0: list[tuple[int, int, int, int, int, int, int, int, int, int, int, int, tuple[int, int]]] = []
            avoid_edges_pos: list[tuple[int, int, int, int, int, int, int, int, tuple[int, int]]] = []
            avoid_edge_boxes: list[db.Box] = []

            for pair, aidx in avoid_pairs:
                ita = top.begin_shapes_rec_touching(aidx, q_avoid)
                ita.shape_flags = AREA_SHAPE_FLAGS
                if ita.at_end():
                    continue
                layer_avoid_raw = db.Region(ita)
                if not layer_avoid_raw.is_empty():
                    overlap = f_raw & layer_avoid_raw
                    if not overlap.is_empty():
                        ob = overlap.bbox()
                        return ClearanceViolation(
                            avoid_layer=pair,
                            fill_layer=fill_layer,
                            dist_sq_num=0,
                            dist_sq_den=1,
                            fill_edge=(ob.left, ob.bottom, ob.right, ob.top),
                            avoid_edge=(ob.left, ob.bottom, ob.right, ob.top),
                            kind="overlap",
                        )

                # Collect UNCUT normalized avoid polygons (resolving keyhole slits, paths, holes, complex transforms)
                ita2 = top.begin_shapes_rec_touching(aidx, q_avoid)
                ita2.shape_flags = AREA_SHAPE_FLAGS
                while not ita2.at_end():
                    sh = ita2.shape()
                    tr = ita2.itrans()
                    for poly in _iter_simple_polygons(sh, tr):
                        if d == 0:
                            for ap0x, ap0y, u1, v1, u2, v2, ap3x, ap3y in _iter_polygon_edges_with_neighbors(poly):
                                ex0 = u1 if u1 <= u2 else u2
                                ex1 = u2 if u1 <= u2 else u1
                                if ex1 < tx0 or ex0 > tx1:
                                    continue
                                ey0 = v1 if v1 <= v2 else v2
                                ey1 = v2 if v1 <= v2 else v1
                                if ey1 < ty0 or ey0 > ty1:
                                    continue
                                avoid_edges_d0.append((ex0, ey0, ex1, ey1, ap0x, ap0y, u1, v1, u2, v2, ap3x, ap3y, pair))
                                avoid_edge_boxes.append(db.Box(
                                    max(-MAX_GDS_COORD, ex0 - box_pad),
                                    max(-MAX_GDS_COORD, ey0 - box_pad),
                                    min(MAX_GDS_COORD, ex1 + box_pad),
                                    min(MAX_GDS_COORD, ey1 + box_pad),
                                ))
                        else:
                            for e in poly.each_edge():
                                u1, v1, u2, v2 = e.p1.x, e.p1.y, e.p2.x, e.p2.y
                                ex0 = (u1 if u1 <= u2 else u2) - d
                                ex1 = (u2 if u1 <= u2 else u1) + d
                                if ex1 < tx0 or ex0 > tx1:
                                    continue
                                ey0 = (v1 if v1 <= v2 else v2) - d
                                ey1 = (v2 if v1 <= v2 else v1) + d
                                if ey1 < ty0 or ey0 > ty1:
                                    continue
                                avoid_edges_pos.append((ex0, ey0, ex1, ey1, u1, v1, u2, v2, pair))
                                avoid_edge_boxes.append(db.Box(
                                    max(-MAX_GDS_COORD, ex0),
                                    max(-MAX_GDS_COORD, ey0),
                                    min(MAX_GDS_COORD, ex1),
                                    min(MAX_GDS_COORD, ey1),
                                ))
                    ita2.next()

            if not avoid_edge_boxes:
                continue

            # 2. Provably complete C++ positive-area edge-bbox candidate filter:
            #    Because box_pad = max(d, 1) >= 1, even horizontal/vertical edges at d == 0
            #    produce positive-area (>= 2x2 DBU) boxes strictly enclosing every edge point.
            a_edge_boxes_reg = db.Region(avoid_edge_boxes)
            f_uncut = db.Region()
            f_uncut.merged_semantics = False
            itf2 = top.begin_shapes_rec_touching(fill_idx, tb)
            itf2.shape_flags = AREA_SHAPE_FLAGS
            while not itf2.at_end():
                sh = itf2.shape()
                if not (sh.is_path() and sh.path.width == 0):
                    tr = itf2.itrans()
                    if sh.is_box() and not tr.is_complex():
                        f_uncut.insert(sh.box.transformed(tr.s_trans()))
                    else:
                        f_uncut.insert(sh.polygon.transformed(tr))
                itf2.next()
            if f_uncut.is_empty():
                continue
            f_near = f_uncut.interacting(a_edge_boxes_reg)
            if f_near.is_empty():
                continue

            if d == 0:
                fill_edges_d0: list[tuple[int, int, int, int, int, int, int, int, int, int, int, int]] = []
                for fp in f_near.each():
                    norm_polys = [fp] if fp.is_box() else list(db.Region(fp).each_merged())
                    for npoly in norm_polys:
                        for fp0x, fp0y, x1, y1, x2, y2, fp3x, fp3y in _iter_polygon_edges_with_neighbors(npoly):
                            fx0 = x1 if x1 <= x2 else x2
                            fx1 = x2 if x1 <= x2 else x1
                            if fx1 < tx0 or fx0 > tx1:
                                continue
                            fy0 = y1 if y1 <= y2 else y2
                            fy1 = y2 if y1 <= y2 else y1
                            if fy1 < ty0 or fy0 > ty1:
                                continue
                            fill_edges_d0.append((fx0, fy0, fx1, fy1, fp0x, fp0y, x1, y1, x2, y2, fp3x, fp3y))

                if not fill_edges_d0:
                    continue

                avoid_edges_d0.sort(key=lambda item: item[0])
                fill_edges_d0.sort(key=lambda item: item[0])
                na = len(avoid_edges_d0)
                idx_a = 0
                active_d0: list[tuple[int, int, int, int, int, int, int, int, int, int, int, int, tuple[int, int]]] = []

                for fx0, fy0, fx1, fy1, fp0x, fp0y, x1, y1, x2, y2, fp3x, fp3y in fill_edges_d0:
                    while idx_a < na and avoid_edges_d0[idx_a][0] <= fx1:
                        ae = avoid_edges_d0[idx_a]
                        if ae[2] >= fx0:
                            active_d0.append(ae)
                        idx_a += 1
                    if not active_d0:
                        continue
                    next_active_d0 = []
                    for ae in active_d0:
                        if ae[2] >= fx0:
                            next_active_d0.append(ae)
                            if ae[0] <= fx1 and ae[1] <= fy1 and ae[3] >= fy0:
                                kind = edges_intrude_zero(
                                    fp0x, fp0y, x1, y1, x2, y2, fp3x, fp3y,
                                    ae[4], ae[5], ae[6], ae[7], ae[8], ae[9], ae[10], ae[11],
                                )
                                if kind is not None:
                                    return ClearanceViolation(
                                        avoid_layer=ae[12],
                                        fill_layer=fill_layer,
                                        dist_sq_num=0,
                                        dist_sq_den=1,
                                        fill_edge=(x1, y1, x2, y2),
                                        avoid_edge=(ae[6], ae[7], ae[8], ae[9]),
                                        kind=kind,
                                    )
                    active_d0 = next_active_d0
                continue

            # Extract UNCUT fill edges whose bbox overlaps tile T (d > 0)
            fill_edges: list[tuple[int, int, int, int, int, int, int, int]] = []
            for fp in f_near.each():
                norm_polys = [fp] if fp.is_box() else list(db.Region(fp).each_merged())
                for npoly in norm_polys:
                    for e in npoly.each_edge():
                        x1, y1, x2, y2 = e.p1.x, e.p1.y, e.p2.x, e.p2.y
                        fx0 = x1 if x1 <= x2 else x2
                        fx1 = x2 if x1 <= x2 else x1
                        if fx1 < tx0 or fx0 > tx1:
                            continue
                        fy0 = y1 if y1 <= y2 else y2
                        fy1 = y2 if y1 <= y2 else y1
                        if fy1 < ty0 or fy0 > ty1:
                            continue
                        fill_edges.append((fx0, fy0, fx1, fy1, x1, y1, x2, y2))

            if not fill_edges:
                continue

            # 3. Provably complete active-set X-interval sweep over UNCUT edges (d > 0)
            avoid_edges_pos.sort(key=lambda item: item[0])
            fill_edges.sort(key=lambda item: item[0])
            na = len(avoid_edges_pos)
            idx_a = 0
            active: list[tuple[int, int, int, int, int, int, int, int, tuple[int, int]]] = []

            for fx0, fy0, fx1, fy1, x1, y1, x2, y2 in fill_edges:
                while idx_a < na and avoid_edges_pos[idx_a][0] <= fx1:
                    ae = avoid_edges_pos[idx_a]
                    if ae[2] >= fx0:
                        active.append(ae)
                    idx_a += 1
                if not active:
                    continue
                next_active = []
                for ae in active:
                    if ae[2] >= fx0:
                        next_active.append(ae)
                        if ae[0] <= fx1 and ae[1] <= fy1 and ae[3] >= fy0:
                            is_bad, num, den = segment_distance_below(
                                x1, y1, x2, y2, ae[4], ae[5], ae[6], ae[7], d, d2
                            )
                            if is_bad:
                                return ClearanceViolation(
                                    avoid_layer=ae[8],
                                    fill_layer=fill_layer,
                                    dist_sq_num=num,
                                    dist_sq_den=den,
                                    fill_edge=(x1, y1, x2, y2),
                                    avoid_edge=(ae[4], ae[5], ae[6], ae[7]),
                                    kind="intersect" if num == 0 else "distance",
                                )
                active = next_active

    return None


def verify_fill_geometry(layout: db.Layout, top: db.Cell, ctx: FillContext,
                         params: FillParams, safe_region: db.Region,
                         fill_layer: tuple[int, int],
                         avoid_layers: list[tuple[int, int]],
                         *, start_t: float, time_budget_s: float) -> None:
    """Run complete safe-circle, protected-box, overlap, and exact uncut-edge clearance checks."""
    fill_idx = layout.find_layer(*fill_layer)
    if fill_idx is None:
        return
    _check_safe_circle_and_protected(top, fill_idx, safe_region, ctx, params, start_t, time_budget_s)
    violation = find_source_clearance_violation(
        layout, top, fill_layer, avoid_layers, params.clearance_dbu,
        start_t=start_t, time_budget_s=time_budget_s,
    )
    if violation is not None:
        actual_um = violation.distance_dbu * ctx.dbu_um
        fe = violation.fill_edge
        ae = violation.avoid_edge
        f_pt = (round(fe[0] * ctx.dbu_um, 6), round(fe[1] * ctx.dbu_um, 6))
        a_pt = (round(ae[0] * ctx.dbu_um, 6), round(ae[1] * ctx.dbu_um, 6))
        if params.clearance_dbu == 0:
            msg = (
                f"Fill overlap/intrusion violation ({violation.kind}): fill layer "
                f"{fill_layer[0]}/{fill_layer[1]} near {f_pt} µm intrudes into avoid layer "
                f"{violation.avoid_layer[0]}/{violation.avoid_layer[1]} near {a_pt} µm "
                f"at requested clearance {params.clearance_um} µm (0 DBU at {ctx.dbu_um} µm/DBU)."
            )
        else:
            msg = (
                f"Fill clearance violation ({violation.kind}): measured {actual_um:.6f} µm < required "
                f"{params.clearance_um} µm ({params.clearance_dbu} DBU at {ctx.dbu_um} µm/DBU) between "
                f"fill layer {fill_layer[0]}/{fill_layer[1]} near {f_pt} µm and "
                f"avoid layer {violation.avoid_layer[0]}/{violation.avoid_layer[1]} near {a_pt} µm."
            )
        raise FillError(
            "FILL_CLEARANCE",
            msg,
            "fill.clearance_um",
            details={
                "reason": "source_clearance",
                "kind": violation.kind,
                "target_clearance_um": params.clearance_um,
                "target_clearance_dbu": params.clearance_dbu,
                "dbu_um": ctx.dbu_um,
                "measured_um": actual_um,
                "dist_sq_num": violation.dist_sq_num,
                "dist_sq_den": violation.dist_sq_den,
                "fill_layer": list(fill_layer),
                "avoid_layer": list(violation.avoid_layer),
                "fill_edge_dbu": list(fe),
                "avoid_edge_dbu": list(ae),
            },
        )
