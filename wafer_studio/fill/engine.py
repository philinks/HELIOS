"""Tiled mask dummy fill engine, bounded clearance retry, and exact GDS readback."""

import logging
import math
import os
from pathlib import Path
import time
from uuid import uuid4

import klayout.db as db

from ..model import MAX_GDS_COORD, bottom_distance, field_half_size, usable_area
from .clearance import AREA_SHAPE_FLAGS, verify_fill_geometry
from .patterns import MAX_PREVIEW_SEGMENTS, PatternGenerator, extract_preview_segments
from .validate import (
    DEFAULT_TIME_BUDGET_S,
    MAX_OUTPUT_POLYGONS,
    RETRY_CLEARANCE_MARGINS_DBU,
    ZERO_RETRY_CLEARANCE_MARGINS_DBU,
    FillContext,
    FillError,
    FillParams,
    check_primitive_budget,
    conservative_box_dbu,
    layout_layers,
    parse_context,
    parse_fill_params,
    resolve_fill_layer,
    safe_circle_polygon,
)

LOG = logging.getLogger("wafer_studio.fill")
DEFAULT_TILE_SIZE_UM = 10_000.0
POSITIVE_CLEARANCE_MARGIN_DBU = RETRY_CLEARANCE_MARGINS_DBU[0]


def _read_layout_bytes(data: bytes, ctx: FillContext) -> tuple[db.Layout, db.Cell]:
    if not data.startswith(b"\x00\x06\x00\x02"):
        raise FillError("FILL_INVALID", "Input file does not have a valid GDSII header.", "wafer.gds")
    layout = db.Layout()
    try:
        layout.read_bytes(data)
    except RuntimeError as error:
        raise FillError("FILL_INVALID", "Input GDS could not be parsed.", "wafer.gds") from error
    top = layout.cell(ctx.top_cell)
    if top is None:
        raise FillError("FILL_INVALID", f"Top cell {ctx.top_cell} was not found in the GDS.", "context.top_cell")
    if not math.isclose(layout.dbu, ctx.dbu_um, rel_tol=1e-12, abs_tol=0.0):
        raise FillError("FILL_INVALID", "GDS DBU does not match the fill context DBU.", "context.dbu_um")
    return layout, top


def _read_layout(path: Path, ctx: FillContext) -> tuple[db.Layout, db.Cell]:
    if not path.is_file():
        raise FillError("FILL_INVALID", "Source GDS file does not exist.", "wafer.gds")
    return _read_layout_bytes(path.read_bytes(), ctx)


def _save_layout(layout: db.Layout, path: Path) -> None:
    options = db.SaveLayoutOptions()
    options.gds2_libname = "WAFER_STUDIO"
    options.gds2_write_timestamps = False
    options.gds2_write_cell_properties = True
    options.gds2_max_vertex_count = 8190
    path.parent.mkdir(parents=True, exist_ok=True)
    layout.write(str(path), options)


def _tile_grid(bounds: db.Box, tile_size_dbu: int) -> tuple[list[int], list[int]]:
    step = max(1, tile_size_dbu)
    xs = list(range(bounds.left, bounds.right, step))
    if not xs or xs[-1] < bounds.right:
        xs.append(bounds.right)
    ys = list(range(bounds.bottom, bounds.top, step))
    if not ys or ys[-1] < bounds.top:
        ys.append(bounds.top)
    return xs, ys


def _bucket_protected_boxes(boxes_um: tuple[tuple[float, float, float, float], ...],
                            dbu_um: float, clearance_dbu: int,
                            bounds: db.Box, tile_step: int,
                            nx: int, ny: int) -> dict[tuple[int, int], list[db.Box]]:
    buckets: dict[tuple[int, int], list[db.Box]] = {}
    if not boxes_um:
        return buckets
    x_origin = bounds.left
    y_origin = bounds.bottom
    for box_um in boxes_um:
        expanded = conservative_box_dbu(box_um, dbu_um, pad_dbu=clearance_dbu)
        if not expanded.overlaps(bounds):
            continue
        ix0 = max(0, (expanded.left - x_origin) // tile_step)
        ix1 = min(nx - 1, (expanded.right - 1 - x_origin) // tile_step)
        iy0 = max(0, (expanded.bottom - y_origin) // tile_step)
        iy1 = min(ny - 1, (expanded.top - 1 - y_origin) // tile_step)
        for ix in range(ix0, ix1 + 1):
            for iy in range(iy0, iy1 + 1):
                buckets.setdefault((ix, iy), []).append(expanded)
    return buckets


def _query_area_region(top: db.Cell, layer_idx: int, query_box: db.Box) -> db.Region:
    it = top.begin_shapes_rec_touching(layer_idx, query_box)
    it.shape_flags = AREA_SHAPE_FLAGS
    return db.Region(it)


def _filter_slivers(region: db.Region, width_dbu: int) -> db.Region:
    """Remove tiny specks and razor-thin slivers deterministically at any angle.

    Rules:
      1. Minimum polygon area: max(1, round(0.25 * width_dbu^2))  (>= 0.25 * w^2).
      2. Minimum core thickness: if erode = width_dbu // 8 >= 1, keep only polygons
         that intersect their own inward mode=2 sizing by -erode.
    """
    if region.is_empty():
        return region
    min_area = max(1, round(0.25 * width_dbu * width_dbu))
    # KLayout requires the 3-argument overload (min, max, inverse=False) for a range filter;
    # the 2-argument form with_area(value, inverse) tests exact equality.
    filtered = region.with_area(min_area, None, False)
    if filtered.is_empty():
        return filtered
    erode = width_dbu // 8
    if erode >= 1:
        cores = filtered.sized(-erode, -erode, 2)
        if cores.is_empty():
            return db.Region()
        filtered = filtered.interacting(cores)
    return filtered


def _select_layers(layout: db.Layout, aux_layers: tuple[tuple[int, int], ...],
                   fill_layer: tuple[int, int] | None,
                   params: FillParams) -> tuple[list[tuple[int, int]], list[tuple[int, int]]]:
    excluded = set(aux_layers)
    if fill_layer is not None:
        excluded.add(fill_layer)
    original_layers = [pair for pair in layout_layers(layout) if pair not in excluded]

    if params.measure_layers is None:
        measure_layers = list(original_layers)
    else:
        measure_layers = sorted(pair for pair in params.measure_layers if pair not in excluded)

    if params.avoid_layers is None:
        avoid_layers = list(original_layers)
    else:
        avoid_layers = sorted(
            pair for pair in params.avoid_layers
            if pair not in excluded and layout.find_layer(*pair) is not None
        )
    return measure_layers, avoid_layers


def _ratio(numerator: float, denominator: float) -> float | None:
    if denominator <= 0.0:
        return None
    return numerator / denominator


def _usable_region(ctx, plan, margin=0):
    wafer = plan.get("wafer", {})
    field = field_half_size(wafer)
    if field:
        x, y = [math.floor(v / ctx.dbu_um) - margin for v in field]
        if min(x, y) <= 0:
            raise FillError("FILL_INVALID", "Exposure field is too small for this grid.", "wafer")
        return db.Region(db.Box(-x, -y, x, y))
    region = db.Region(safe_circle_polygon(ctx.safe_radius_um, ctx.dbu_um, inward_margin_dbu=margin))
    if wafer.get("flat_length_mm"):
        limit = math.floor(bottom_distance(wafer) / ctx.dbu_um) - margin
        b = region.bbox()
        region &= db.Region(db.Box(b.left, -limit, b.right, b.top))
    return region


def _measure_coverage(layout: db.Layout, top: db.Cell, ctx: FillContext, params: FillParams,
                      safe_region: db.Region, fill_layer: tuple[int, int] | None,
                      *, wafer=None, tile_size_um: float | None = None,
                      start_t: float | None = None,
                      time_budget_s: float = DEFAULT_TIME_BUDGET_S) -> dict:
    """Compute exact tiled coverage area metrics cleanly separated from clearance verification."""
    t0 = time.perf_counter() if start_t is None else start_t
    step_um = DEFAULT_TILE_SIZE_UM if tile_size_um is None else tile_size_um
    measure_layers, _ = _select_layers(layout, ctx.aux_layers, fill_layer, params)
    bounds = safe_region.bbox()
    tile_step = max(1, round(step_um / ctx.dbu_um))
    xs, ys = _tile_grid(bounds, tile_step)
    nx, ny = len(xs) - 1, len(ys) - 1

    fill_layer_idx = layout.find_layer(*fill_layer) if fill_layer is not None else None
    measure_indices = [(pair, layout.find_layer(*pair)) for pair in measure_layers]

    per_layer_dbu2 = {pair: 0 for pair in measure_layers}
    orig_dbu2 = 0
    fill_dbu2 = 0
    overlap_dbu2 = 0

    for ix in range(nx):
        tx0, tx1 = xs[ix], xs[ix + 1]
        for iy in range(ny):
            if time.perf_counter() - t0 > time_budget_s:
                raise FillError("FILL_INVALID",
                                f"Coverage computation exceeded time budget ({time_budget_s:.0f}s).",
                                "fill")
            ty0, ty1 = ys[iy], ys[iy + 1]
            tile_box = db.Box(tx0, ty0, tx1, ty1)
            tile_box_reg = db.Region(tile_box)
            tile_safe = safe_region & tile_box_reg
            if tile_safe.is_empty():
                continue

            tile_orig = db.Region()
            for pair, idx in measure_indices:
                if idx is None:
                    continue
                raw_reg = _query_area_region(top, idx, tile_box)
                if raw_reg.is_empty():
                    continue
                clipped = raw_reg & tile_safe
                if clipped.is_empty():
                    continue
                per_layer_dbu2[pair] += clipped.area()
                tile_orig.insert(clipped)

            if not tile_orig.is_empty():
                tile_orig.merge()
                orig_dbu2 += tile_orig.area()

            tile_fill = db.Region()
            if fill_layer_idx is not None:
                raw_fill = _query_area_region(top, fill_layer_idx, tile_box)
                if not raw_fill.is_empty():
                    tile_fill = raw_fill & tile_safe
                    if not tile_fill.is_empty():
                        tile_fill.merge()
                        fill_dbu2 += tile_fill.area()

            if not tile_orig.is_empty() and not tile_fill.is_empty():
                overlap_dbu2 += (tile_orig & tile_fill).area()

    union_dbu2 = orig_dbu2 + fill_dbu2 - overlap_dbu2
    dbu2 = ctx.dbu_um * ctx.dbu_um
    safe_um2 = (usable_area(wafer) if wafer and (wafer.get("flat_length_mm") or field_half_size(wafer))
                else math.pi * ctx.safe_radius_um * ctx.safe_radius_um)
    original_um2 = orig_dbu2 * dbu2
    fill_um2 = fill_dbu2 * dbu2
    overlap_um2 = overlap_dbu2 * dbu2
    union_um2 = union_dbu2 * dbu2

    by_layer = [
        {
            "layer": [pair[0], pair[1]],
            "area_um2": per_layer_dbu2[pair] * dbu2,
            "ratio": _ratio(per_layer_dbu2[pair] * dbu2, safe_um2),
        }
        for pair in measure_layers
    ]
    return {
        "safe_um2": safe_um2,
        "original_um2": original_um2,
        "fill_um2": fill_um2,
        "overlap_um2": overlap_um2,
        "union_um2": union_um2,
        "original_ratio": _ratio(original_um2, safe_um2),
        "fill_ratio": _ratio(fill_um2, safe_um2),
        "union_ratio": _ratio(union_um2, safe_um2),
        "fill_share": _ratio(fill_um2, union_um2),
        "by_layer": by_layer,
    }


def _insert_expanded_primitive(poly: db.Polygon, size_amount: int, target_shapes: db.Shapes) -> None:
    """Expand one unclipped primitive independently with mode=2 (square/miter-limited) sizing."""
    if poly.is_box():
        box = poly.bbox()
        if box.width() > 0 and box.height() > 0:
            target_shapes.insert(box.enlarged(size_amount, size_amount) if size_amount > 0 else box)
        return
    reg = db.Region(poly)
    if size_amount > 0:
        reg = reg.sized(size_amount, size_amount, 2)
    else:
        reg.merge()
    if not reg.is_empty():
        target_shapes.insert(reg)


def _build_per_primitive_exclusion(layout: db.Layout, top: db.Cell,
                                   avoid_indices: list[int], size_amount: int,
                                   active_bounds: db.Box,
                                   start_t: float, time_budget_s: float) -> tuple[db.Layout, db.Cell, int]:
    """Build a hierarchical exclusion layout by expanding every original primitive independently.

    Because KLayout mode=2 square/miter-limited sizing commutes with orthogonal dihedral
    transforms (90-degree rotations, reflections, and integer translations), each unique
    cell's primitives are expanded individually once without pre-merging or pre-clipping,
    preserving full hierarchy and avoiding unbounded flat wafer expansion. Complex
    instances (non-orthogonal angles or magnification) fall back to direct per-primitive
    expansion after applying their full ICplxTrans.
    """
    excl = db.Layout()
    excl.dbu = layout.dbu
    ely = excl.layer(1, 0)
    mirrored: dict[int, db.Cell] = {}
    top_index = top.cell_index()

    def mirror(cell: db.Cell) -> db.Cell:
        cid = cell.cell_index()
        if cid in mirrored:
            return mirrored[cid]
        if time.perf_counter() - start_t > time_budget_s:
            raise FillError("FILL_INVALID",
                            f"Fill generation exceeded time budget ({time_budget_s:.0f}s).",
                            "fill")
        mc = excl.create_cell(f"EXCL_{cid}")
        mirrored[cid] = mc
        sh_out = mc.shapes(ely)
        is_top = cid == top_index

        for idx in avoid_indices:
            for sh in cell.shapes(idx).each(AREA_SHAPE_FLAGS):
                if is_top and not sh.bbox().overlaps(active_bounds):
                    continue
                if sh.is_box():
                    box = sh.box
                    if box.width() > 0 and box.height() > 0:
                        sh_out.insert(box.enlarged(size_amount, size_amount) if size_amount > 0 else box)
                elif sh.is_path():
                    if sh.path.width > 0:
                        _insert_expanded_primitive(sh.polygon, size_amount, sh_out)
                else:
                    _insert_expanded_primitive(sh.polygon, size_amount, sh_out)

        for inst in cell.each_inst():
            if not inst.is_complex():
                child = mirror(inst.cell)
                if inst.is_regular_array():
                    mc.insert(db.CellInstArray(
                        child.cell_index(), inst.trans, inst.a, inst.b, inst.na, inst.nb
                    ))
                else:
                    mc.insert(db.CellInstArray(child.cell_index(), inst.trans))
            else:
                base_tr = inst.cplx_trans
                na = inst.na if inst.is_regular_array() else 1
                nb = inst.nb if inst.is_regular_array() else 1
                for ia in range(na):
                    for ib in range(nb):
                        if inst.is_regular_array():
                            disp = inst.a * ia + inst.b * ib
                            elem_tr = db.ICplxTrans(1.0, 0.0, False, disp) * base_tr
                        else:
                            elem_tr = base_tr
                        for idx in avoid_indices:
                            it = inst.cell.begin_shapes_rec(idx)
                            it.shape_flags = AREA_SHAPE_FLAGS
                            while not it.at_end():
                                sh = it.shape()
                                if not (sh.is_path() and sh.path.width == 0):
                                    poly = sh.polygon.transformed(elem_tr * it.itrans())
                                    _insert_expanded_primitive(poly, size_amount, sh_out)
                                it.next()
        return mc

    return excl, mirror(top), ely


def _generate_fill_into_layout(layout: db.Layout, top: db.Cell, ctx: FillContext,
                               params: FillParams, safe_region: db.Region,
                               fill_layer: tuple[int, int],
                               *, clearance_margin_dbu: int | None = None,
                               tile_size_um: float | None = None,
                               start_t: float | None = None,
                               time_budget_s: float = DEFAULT_TIME_BUDGET_S) -> int:
    """Generate tiled, phase-locked, seam-free fill polygons directly into top cell.

    Each original primitive is expanded independently (never pre-merged or pre-clipped)
    with KLayout mode=2 sizing by clearance_dbu + clearance_margin_dbu. Final output is
    verified independently on disk via exact uncut-edge checks.
    """
    t0 = time.perf_counter() if start_t is None else start_t
    step_um = DEFAULT_TILE_SIZE_UM if tile_size_um is None else tile_size_um
    if clearance_margin_dbu is None:
        clearance_margin_dbu = POSITIVE_CLEARANCE_MARGIN_DBU if params.clearance_dbu > 0 else 0
    check_primitive_budget(params, ctx.safe_radius_um)

    _, avoid_layers = _select_layers(layout, ctx.aux_layers, fill_layer, params)
    avoid_indices = [layout.find_layer(*pair) for pair in avoid_layers]
    avoid_indices = [idx for idx in avoid_indices if idx is not None]

    bounds = safe_region.bbox()
    tile_step = max(1, round(step_um / ctx.dbu_um))
    xs, ys = _tile_grid(bounds, tile_step)
    nx, ny = len(xs) - 1, len(ys) - 1

    protected_buckets = _bucket_protected_boxes(
        ctx.protected_boxes, ctx.dbu_um, params.clearance_dbu, bounds, tile_step, nx, ny
    )
    generator = PatternGenerator(params, bounds)

    size_amount = params.clearance_dbu + clearance_margin_dbu
    if size_amount > 0 and ctx.safe_radius_um / ctx.dbu_um + size_amount + 16 > MAX_GDS_COORD:
        raise FillError("GRID_UNREPRESENTABLE",
                        "Clearance expansion exceeds the signed 32-bit GDS coordinate range.",
                        "fill.clearance_um")
    query_margin = 2 * size_amount + 10 if size_amount > 0 else 2

    excl_layout = None
    excl_top = None
    excl_layer_idx = None
    if avoid_indices and size_amount > 0:
        active_bounds = bounds.enlarged(query_margin, query_margin)
        excl_layout, excl_top, excl_layer_idx = _build_per_primitive_exclusion(
            layout, top, avoid_indices, size_amount, active_bounds, t0, time_budget_s
        )

    fill_layer_idx = layout.layer(*fill_layer)
    fill_shapes = top.shapes(fill_layer_idx)
    boundary_region = db.Region()
    emitted_count = 0

    for ix in range(nx):
        tx0, tx1 = xs[ix], xs[ix + 1]
        for iy in range(ny):
            if time.perf_counter() - t0 > time_budget_s:
                raise FillError("FILL_INVALID",
                                f"Fill generation exceeded time budget ({time_budget_s:.0f}s).",
                                "fill")
            ty0, ty1 = ys[iy], ys[iy + 1]
            tile_box = db.Box(tx0, ty0, tx1, ty1)
            tile_box_reg = db.Region(tile_box)
            tile_safe = safe_region & tile_box_reg
            if tile_safe.is_empty():
                continue

            # Build tile exclusion: union of per-primitive expanded avoided shapes U protected boxes.
            # Keep expanded exclusion polygons unclipped before subtraction from tile_safe so
            # diagonal/curved edges do not suffer ±0.5 DBU tile-cut snapping on the exclusion boundary.
            exclusion = db.Region()
            if excl_top is not None and excl_layer_idx is not None:
                part = _query_area_region(excl_top, excl_layer_idx, tile_box)
                if not part.is_empty():
                    exclusion.insert(part)
            elif avoid_indices:
                # clearance_um == 0: exact unexpanded avoidance shapes touching tile_box.
                for idx in avoid_indices:
                    part = _query_area_region(top, idx, tile_box)
                    if not part.is_empty():
                        exclusion.insert(part)

            pboxes = protected_buckets.get((ix, iy))
            if pboxes:
                exclusion.insert(db.Region(pboxes) & tile_box_reg)

            if not exclusion.is_empty():
                exclusion.merge()

            # Check if tile is completely excluded before generating candidate pattern.
            usable_tile = tile_safe - exclusion if not exclusion.is_empty() else tile_safe
            if usable_tile.is_empty():
                continue

            candidate = generator.generate_tile(tile_box)
            if candidate.is_empty():
                continue

            tile_fill = (candidate & usable_tile).merged()
            if tile_fill.is_empty():
                continue

            # Split polygons touching the tile edges (to merge seamlessly across tiles)
            # from strictly interior polygons (which can be sliver-filtered and emitted now).
            touching, interior = tile_fill.split_interacting(db.Edges(tile_box))
            if not interior.is_empty():
                kept_interior = _filter_slivers(interior, params.width_dbu)
                if not kept_interior.is_empty():
                    emitted_count += kept_interior.count()
                    if emitted_count > MAX_OUTPUT_POLYGONS:
                        raise FillError("FILL_INVALID",
                                        f"Generated fill polygon count exceeded budget ({MAX_OUTPUT_POLYGONS:,}).",
                                        "fill.pitch_um")
                    fill_shapes.insert(kept_interior)
            if not touching.is_empty():
                boundary_region.insert(touching)

    # Seamlessly merge cross-tile boundary pieces, then apply the exact same global sliver filter.
    if not boundary_region.is_empty():
        boundary_region.merge()
        kept_boundary = _filter_slivers(boundary_region, params.width_dbu)
        if not kept_boundary.is_empty():
            emitted_count += kept_boundary.count()
            if emitted_count > MAX_OUTPUT_POLYGONS:
                raise FillError("FILL_INVALID",
                                f"Generated fill polygon count exceeded budget ({MAX_OUTPUT_POLYGONS:,}).",
                                "fill.pitch_um")
            fill_shapes.insert(kept_boundary)

    elapsed = time.perf_counter() - t0
    if emitted_count == 0:
        LOG.warning("Fill is enabled (%s, +%d DBU) but produced 0 polygons after exclusion and sliver filtering (%.3fs).",
                    params.pattern, clearance_margin_dbu, elapsed)
        raise FillError(
            "FILL_INVALID",
            "Fill is enabled but no fill shapes could be placed within the safe circle after applying "
            "clearance, protected zones, and sliver filtering; reduce clearance_um, width_um, or pitch_um, "
            "or review keepouts.",
            "fill",
        )
    LOG.info("Generated %d fill polygons (%s, +%d DBU) across %dx%d tiles in %.3fs.",
             emitted_count, params.pattern, clearance_margin_dbu, nx, ny, elapsed)
    return emitted_count


def _same_file_path(source_path: Path, target_path: Path) -> bool:
    """Detect whether source_path and target_path refer to the same file or alias."""
    try:
        if target_path.exists() and os.path.samefile(source_path, target_path):
            return True
    except OSError:
        pass
    try:
        return source_path.resolve() == target_path.resolve()
    except OSError:
        return os.path.normcase(os.path.abspath(source_path)) == os.path.normcase(os.path.abspath(target_path))


def process(source_gds, target_gds, *, plan, context) -> dict:
    """Apply optional mask dummy fill from source_gds to target_gds with verified clearance."""
    start_t = time.perf_counter()
    source_path = Path(source_gds)
    target_path = Path(target_gds)
    ctx = parse_context(context)
    params = parse_fill_params(plan, ctx)
    if not source_path.is_file():
        raise FillError("FILL_INVALID", "Source GDS file does not exist.", "wafer.gds")
    if _same_file_path(source_path, target_path):
        raise FillError(
            "FILL_INVALID",
            "Source and target GDS paths must refer to distinct files.",
            "wafer.gds",
        )
    source_bytes = source_path.read_bytes()
    base_layout, base_top = _read_layout_bytes(source_bytes, ctx)
    safe_region = _usable_region(ctx, plan)

    if not params.enabled:
        coverage = _measure_coverage(base_layout, base_top, ctx, params, safe_region, fill_layer=None, wafer=plan.get("wafer"),
                                     start_t=start_t, time_budget_s=DEFAULT_TIME_BUDGET_S)
        target_path.parent.mkdir(parents=True, exist_ok=True)
        staged_path = target_path.with_name(f".{target_path.name}.{uuid4().hex}.tmp")
        try:
            staged_path.write_bytes(source_bytes)
            os.replace(staged_path, target_path)
        finally:
            staged_path.unlink(missing_ok=True)
        return {
            "coverage": coverage,
            "fill_layer": None,
            "fill_preview": [],
            "fill_preview_truncated": False,
        }

    fill_layer = resolve_fill_layer(layout_layers(base_layout), ctx.aux_layers, params.layer)
    _, avoid_layers = _select_layers(base_layout, ctx.aux_layers, fill_layer, params)
    fill_clip_region = _usable_region(ctx, plan, margin=1)

    margins = ZERO_RETRY_CLEARANCE_MARGINS_DBU if params.clearance_dbu == 0 else RETRY_CLEARANCE_MARGINS_DBU
    target_path.parent.mkdir(parents=True, exist_ok=True)
    staged_path = target_path.with_name(f".{target_path.name}.{uuid4().hex}.tmp")
    last_clearance_error: FillError | None = None

    try:
        for attempt_idx, margin in enumerate(margins, start=1):
            # Always start cleanly from the unfilled source layout; never overlay previous attempts.
            layout, top = (base_layout, base_top) if attempt_idx == 1 else _read_layout_bytes(source_bytes, ctx)
            try:
                _generate_fill_into_layout(
                    layout, top, ctx, params, fill_clip_region, fill_layer,
                    clearance_margin_dbu=margin,
                    start_t=start_t,
                    time_budget_s=DEFAULT_TIME_BUDGET_S,
                )
            except FillError as gen_error:
                if last_clearance_error is not None and gen_error.code == "FILL_INVALID":
                    details = dict(last_clearance_error.details)
                    details["attempts"] = attempt_idx
                    details["margins_tried_dbu"] = list(margins[:attempt_idx])
                    details["retry_empty"] = True
                    raise FillError(
                        "FILL_CLEARANCE",
                        f"{last_clearance_error.message} Conservative retry (+{margin} DBU) left no valid fill geometry.",
                        last_clearance_error.field or "fill.clearance_um",
                        details=details,
                    ) from gen_error
                raise
            _save_layout(layout, staged_path)
            rb_layout, rb_top = _read_layout(staged_path, ctx)

            try:
                verify_fill_geometry(
                    rb_layout, rb_top, ctx, params, safe_region, fill_layer, avoid_layers,
                    start_t=start_t, time_budget_s=DEFAULT_TIME_BUDGET_S,
                )
            except FillError as error:
                staged_path.unlink(missing_ok=True)
                if error.code == "FILL_CLEARANCE" and error.details.get("reason") == "source_clearance":
                    last_clearance_error = error
                    if attempt_idx < len(margins):
                        LOG.warning("Fill attempt %d/%d (+%d DBU) failed source clearance; retrying with +%d DBU.",
                                    attempt_idx, len(margins), margin, margins[attempt_idx])
                        continue
                    details = dict(error.details)
                    details["attempts"] = attempt_idx
                    details["margins_tried_dbu"] = list(margins)
                    raise FillError(
                        "FILL_CLEARANCE",
                        f"{error.message} Bounded retries exhausted (margins tried: {list(margins)} DBU).",
                        error.field or "fill.clearance_um",
                        details=details,
                    ) from error
                raise

            # Compute coverage and preview BEFORE committing staged_path so any late failure
            # leaves any pre-existing target_path untouched and cleans up only staged_path.
            coverage = _measure_coverage(
                rb_layout, rb_top, ctx, params, safe_region, fill_layer=fill_layer, wafer=plan.get("wafer"),
                start_t=start_t, time_budget_s=DEFAULT_TIME_BUDGET_S,
            )
            fill_layer_idx = rb_layout.find_layer(*fill_layer)
            if fill_layer_idx is not None:
                preview, truncated = extract_preview_segments(
                    rb_top.shapes(fill_layer_idx), params.pattern, ctx.dbu_um, limit=MAX_PREVIEW_SEGMENTS
                )
            else:
                preview, truncated = [], False

            # All generation, verification, coverage, and preview steps succeeded: atomic commit.
            os.replace(staged_path, target_path)
            LOG.info("Committed verified fill on attempt %d/%d (+%d DBU) in %.3fs.",
                     attempt_idx, len(margins), margin, time.perf_counter() - start_t)
            return {
                "coverage": coverage,
                "fill_layer": [fill_layer[0], fill_layer[1]],
                "fill_preview": preview,
                "fill_preview_truncated": truncated,
            }

        assert last_clearance_error is not None
        raise last_clearance_error
    finally:
        staged_path.unlink(missing_ok=True)


def inspect_gds(path, *, plan, context, fill_layer) -> dict:
    """Re-read a written GDS from disk, verify exact fill clearance/safety, and recompute coverage."""
    start_t = time.perf_counter()
    gds_path = Path(path)
    ctx = parse_context(context)
    params = parse_fill_params(plan, ctx)
    layout, top = _read_layout(gds_path, ctx)
    safe_region = _usable_region(ctx, plan)

    resolved_fill_layer: tuple[int, int] | None = None
    if not params.enabled:
        if fill_layer is not None:
            raise FillError("FILL_INVALID",
                            "Fill is disabled in the plan, so fill_layer must be null.",
                            "fill.layer")
    else:
        if fill_layer is None:
            raise FillError("FILL_INVALID",
                            "Fill is enabled in the plan, so fill_layer must be specified.",
                            "fill.layer")
        if (not isinstance(fill_layer, (list, tuple)) or len(fill_layer) != 2
                or any(type(v) is not int or not 0 <= v <= 65535 for v in fill_layer)):
            raise FillError("FILL_INVALID", "fill_layer must be a [layer, datatype] integer pair.", "fill.layer")
        resolved_fill_layer = (int(fill_layer[0]), int(fill_layer[1]))
        if resolved_fill_layer in set(ctx.aux_layers):
            raise FillError("LAYER_CONFLICT",
                            "fill_layer conflicts with an auxiliary wafer outline layer.",
                            "fill.layer")
        if params.layer is not None and resolved_fill_layer != params.layer:
            raise FillError("LAYER_CONFLICT",
                            "Recorded fill_layer does not match the requested plan fill.layer.",
                            "fill.layer")

        _, avoid_layers = _select_layers(layout, ctx.aux_layers, resolved_fill_layer, params)
        verify_fill_geometry(
            layout, top, ctx, params, safe_region, resolved_fill_layer, avoid_layers,
            start_t=start_t, time_budget_s=DEFAULT_TIME_BUDGET_S,
        )

    coverage = _measure_coverage(
        layout, top, ctx, params, safe_region,
        fill_layer=resolved_fill_layer, wafer=plan.get("wafer"),
        start_t=start_t,
        time_budget_s=DEFAULT_TIME_BUDGET_S,
    )
    if params.enabled and coverage["fill_um2"] <= 0.0:
        raise FillError(
            "FILL_INVALID",
            "Fill is enabled in the plan, but the readback GDS contains no fill geometry on the fill layer.",
            "fill.layer",
        )
    return {
        "coverage": coverage,
        "fill_layer": [resolved_fill_layer[0], resolved_fill_layer[1]] if resolved_fill_layer is not None else None,
    }
