"""Phase-locked tile pattern generation and preview segment extraction."""

import math
from typing import Iterable

import klayout.db as db

from .validate import FillParams

MAX_PREVIEW_SEGMENTS = 6000


def _clip_box_diagonal_strip(tx0: int, ty0: int, tx1: int, ty1: int,
                             c_lo: int, c_hi: int) -> db.Polygon | None:
    """Exact integer intersection of [tx0, tx1] x [ty0, ty1] with c_lo <= y - x <= c_hi.

    Because c_lo and c_hi are integers and the box edges are axis-aligned, every
    intersection point of y - x = c with x = X or y = Y is an exact integer.
    """
    poly: list[tuple[int, int]] = [(tx0, ty0), (tx1, ty0), (tx1, ty1), (tx0, ty1)]

    def clip_halfplane(points: list[tuple[int, int]], keep_ge: bool, c: int) -> list[tuple[int, int]]:
        if not points:
            return []
        out: list[tuple[int, int]] = []
        n = len(points)
        for i in range(n):
            ax, ay = points[i]
            bx, by = points[(i + 1) % n]
            da = (ay - ax) - c
            db_val = (by - bx) - c
            in_a = da >= 0 if keep_ge else da <= 0
            in_b = db_val >= 0 if keep_ge else db_val <= 0
            if in_a:
                out.append((ax, ay))
            if in_a != in_b:
                # Edge is either vertical (ax == bx) or horizontal (ay == by).
                if ax == bx:
                    ix, iy = ax, ax + c
                elif ay == by:
                    ix, iy = ay - c, ay
                else:
                    # Should never happen because parallel 45-deg edges never intersect.
                    t = -da / (db_val - da)
                    ix = round(ax + t * (bx - ax))
                    iy = round(ay + t * (by - ay))
                if not out or out[-1] != (ix, iy):
                    out.append((ix, iy))
        if len(out) > 1 and out[0] == out[-1]:
            out.pop()
        return out

    poly = clip_halfplane(poly, True, c_lo)
    poly = clip_halfplane(poly, False, c_hi)
    if len(poly) < 3:
        return None
    return db.Polygon([db.Point(x, y) for x, y in poly])


class PatternGenerator:
    """Generates candidate fill regions per tile, phase-locked to wafer origin (0, 0)."""

    def __init__(self, params: FillParams, bounds: db.Box):
        self.params = params
        self.bounds = bounds
        self._staggered_fast_layout: db.Layout | None = None
        self._staggered_fast_top: db.Cell | None = None
        self._staggered_fast_layer: int | None = None
        if params.pattern == "staggered":
            self._init_staggered_fast_array()

    def _init_staggered_fast_array(self) -> None:
        """Use KLayout C++ CellInstArray when pitch and dash half-period are exact integers."""
        p = self.params
        pitch_int = round(p.pitch_f)
        dash_int = round(p.dash_f)
        if not (math.isclose(p.pitch_f, pitch_int, rel_tol=0.0, abs_tol=1e-9)
                and math.isclose(p.dash_f, dash_int, rel_tol=0.0, abs_tol=1e-9)
                and dash_int % 2 == 0):
            return
        half_dash = dash_int // 2
        half_w_lo = p.width_dbu // 2
        half_w_hi = p.width_dbu - half_w_lo
        dash_lo = -(p.dash_len_dbu // 2)
        dash_hi = dash_lo + p.dash_len_dbu

        # Determine global even/odd row & column index ranges covering bounds.
        b = self.bounds
        k_min = math.floor((b.bottom - half_w_hi) / pitch_int) - 1
        k_max = math.ceil((b.top + half_w_lo) / pitch_int) + 1
        m_min = math.floor((b.left - dash_hi) / dash_int) - 1
        m_max = math.ceil((b.right - dash_lo) / dash_int) + 1

        even_k0 = k_min if (k_min % 2 == 0) else k_min - 1
        odd_k0 = k_min if (k_min % 2 != 0) else k_min - 1
        n_even_rows = max(1, (k_max - even_k0) // 2 + 2)
        n_odd_rows = max(1, (k_max - odd_k0) // 2 + 2)
        n_cols = max(1, (m_max - m_min) + 2)

        # Guard signed 32-bit coordinate bounds for the array origin and far corner.
        max_coord = 2_000_000_000
        if (abs(m_min * dash_int) > max_coord or abs(even_k0 * pitch_int) > max_coord
                or abs((m_min + n_cols) * dash_int) > max_coord
                or abs((even_k0 + 2 * n_even_rows) * pitch_int) > max_coord):
            return

        layout = db.Layout()
        layout.dbu = p.dbu_um
        ly = layout.layer(1, 0)
        unit = layout.create_cell("DASH")
        unit.shapes(ly).insert(db.Box(dash_lo, -half_w_lo, dash_hi, half_w_hi))
        top = layout.create_cell("ARRAY")
        a_vec = db.Vector(dash_int, 0)
        b_vec = db.Vector(0, 2 * pitch_int)
        top.insert(db.CellInstArray(
            unit.cell_index(),
            db.Trans(m_min * dash_int, even_k0 * pitch_int),
            a_vec, b_vec, n_cols, n_even_rows,
        ))
        top.insert(db.CellInstArray(
            unit.cell_index(),
            db.Trans(m_min * dash_int + half_dash, odd_k0 * pitch_int),
            a_vec, b_vec, n_cols, n_odd_rows,
        ))
        self._staggered_fast_layout = layout
        self._staggered_fast_top = top
        self._staggered_fast_layer = ly

    def generate_tile(self, tile_box: db.Box) -> db.Region:
        pattern = self.params.pattern
        if pattern == "horizontal":
            return self._horizontal(tile_box)
        if pattern == "vertical":
            return self._vertical(tile_box)
        if pattern == "diagonal":
            return self._diagonal(tile_box)
        if pattern == "staggered":
            return self._staggered(tile_box)
        raise ValueError(f"Unsupported pattern: {pattern}")

    def _horizontal(self, tile_box: db.Box) -> db.Region:
        p = self.params
        tx0, ty0, tx1, ty1 = tile_box.left, tile_box.bottom, tile_box.right, tile_box.top
        half_lo = p.width_dbu // 2
        half_hi = p.width_dbu - half_lo
        k_min = math.floor((ty0 - half_hi) / p.pitch_f) - 1
        k_max = math.ceil((ty1 + half_lo) / p.pitch_f) + 1
        boxes = []
        for k in range(k_min, k_max + 1):
            yc = round(k * p.pitch_f)
            cy0 = max(yc - half_lo, ty0)
            cy1 = min(yc + half_hi, ty1)
            if cy0 < cy1:
                boxes.append(db.Box(tx0, cy0, tx1, cy1))
        return db.Region(boxes)

    def _vertical(self, tile_box: db.Box) -> db.Region:
        p = self.params
        tx0, ty0, tx1, ty1 = tile_box.left, tile_box.bottom, tile_box.right, tile_box.top
        half_lo = p.width_dbu // 2
        half_hi = p.width_dbu - half_lo
        k_min = math.floor((tx0 - half_hi) / p.pitch_f) - 1
        k_max = math.ceil((tx1 + half_lo) / p.pitch_f) + 1
        boxes = []
        for k in range(k_min, k_max + 1):
            xc = round(k * p.pitch_f)
            cx0 = max(xc - half_lo, tx0)
            cx1 = min(xc + half_hi, tx1)
            if cx0 < cx1:
                boxes.append(db.Box(cx0, ty0, cx1, ty1))
        return db.Region(boxes)

    def _diagonal(self, tile_box: db.Box) -> db.Region:
        p = self.params
        tx0, ty0, tx1, ty1 = tile_box.left, tile_box.bottom, tile_box.right, tile_box.top
        c_min = ty0 - tx1
        c_max = ty1 - tx0
        delta_c = p.diag_delta_c
        step_c = p.diag_step_c
        k_min = math.floor((c_min - delta_c) / step_c) - 1
        k_max = math.ceil((c_max + delta_c) / step_c) + 1
        polys = []
        half_dc = delta_c / 2.0
        for k in range(k_min, k_max + 1):
            c_lo = round(k * step_c - half_dc)
            c_hi = c_lo + delta_c
            if c_hi <= c_min or c_lo >= c_max:
                continue
            poly = _clip_box_diagonal_strip(tx0, ty0, tx1, ty1, c_lo, c_hi)
            if poly is not None:
                polys.append(poly)
        return db.Region(polys)

    def _staggered(self, tile_box: db.Box) -> db.Region:
        if self._staggered_fast_top is not None and self._staggered_fast_layer is not None:
            it = self._staggered_fast_top.begin_shapes_rec_touching(self._staggered_fast_layer, tile_box)
            return db.Region(it) & db.Region(tile_box)

        p = self.params
        tx0, ty0, tx1, ty1 = tile_box.left, tile_box.bottom, tile_box.right, tile_box.top
        half_lo = p.width_dbu // 2
        half_hi = p.width_dbu - half_lo
        dash_lo = -(p.dash_len_dbu // 2)
        dash_hi = dash_lo + p.dash_len_dbu
        k_min = math.floor((ty0 - half_hi) / p.pitch_f) - 1
        k_max = math.ceil((ty1 + half_lo) / p.pitch_f) + 1
        boxes = []
        for k in range(k_min, k_max + 1):
            yc = round(k * p.pitch_f)
            cy0 = max(yc - half_lo, ty0)
            cy1 = min(yc + half_hi, ty1)
            if cy0 >= cy1:
                continue
            phase = 0.5 if (k & 1) else 0.0
            m_min = math.floor((tx0 - dash_hi) / p.dash_f - phase) - 1
            m_max = math.ceil((tx1 - dash_lo) / p.dash_f - phase) + 1
            for m in range(m_min, m_max + 1):
                x0 = round((m + phase) * p.dash_f) + dash_lo
                x1 = x0 + p.dash_len_dbu
                cx0 = max(x0, tx0)
                cx1 = min(x1, tx1)
                if cx0 < cx1:
                    boxes.append(db.Box(cx0, cy0, cx1, cy1))
        return db.Region(boxes)


def polygon_to_preview_segment(poly: db.Polygon, pattern: str, dbu_um: float) -> list[float]:
    """Extract a display-only centerline segment [x0, y0, x1, y1] in µm from a fill polygon."""
    if pattern == "diagonal":
        u_min = None
        u_max = None
        v_min = None
        v_max = None
        for pt in poly.each_point_hull():
            u = pt.x + pt.y
            v = pt.y - pt.x
            if u_min is None or u < u_min:
                u_min = u
            if u_max is None or u > u_max:
                u_max = u
            if v_min is None or v < v_min:
                v_min = v
            if v_max is None or v > v_max:
                v_max = v
        assert u_min is not None and u_max is not None and v_min is not None and v_max is not None
        v_mid = 0.5 * (v_min + v_max)
        x0 = 0.5 * (u_min - v_mid) * dbu_um
        y0 = 0.5 * (u_min + v_mid) * dbu_um
        x1 = 0.5 * (u_max - v_mid) * dbu_um
        y1 = 0.5 * (u_max + v_mid) * dbu_um
        return [round(x0, 4), round(y0, 4), round(x1, 4), round(y1, 4)]

    box = poly.bbox()
    if pattern == "vertical":
        xm = 0.5 * (box.left + box.right) * dbu_um
        return [round(xm, 4), round(box.bottom * dbu_um, 4), round(xm, 4), round(box.top * dbu_um, 4)]

    # horizontal and staggered
    ym = 0.5 * (box.bottom + box.top) * dbu_um
    return [round(box.left * dbu_um, 4), round(ym, 4), round(box.right * dbu_um, 4), round(ym, 4)]


def extract_preview_segments(shapes: db.Shapes, pattern: str, dbu_um: float,
                             limit: int = MAX_PREVIEW_SEGMENTS) -> tuple[list[list[float]], bool]:
    """Deterministically extract up to `limit` centerline segments from final fill shapes."""
    total = shapes.size()
    if total == 0:
        return [], False
    truncated = total > limit
    if not truncated:
        segments = [
            polygon_to_preview_segment(shape.polygon, pattern, dbu_um)
            for shape in shapes.each()
            if shape.is_box() or shape.is_polygon()
        ]
        return segments, False

    # Uniform deterministic sampling across the shape list so the whole wafer is represented.
    step = total / float(limit)
    segments: list[list[float]] = []
    next_pick = 0.0
    for idx, shape in enumerate(shapes.each()):
        if idx + 1e-9 >= next_pick and len(segments) < limit:
            if shape.is_box() or shape.is_polygon():
                segments.append(polygon_to_preview_segment(shape.polygon, pattern, dbu_um))
            next_pick += step
    return segments, True
