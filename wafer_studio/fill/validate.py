"""Validation, conservative grid quantization, and layer resolution for fill."""

from dataclasses import dataclass
from fractions import Fraction
import math
from typing import Iterable

import klayout.db as db

from ..fill_config import fill_spec
from ..model import MAX_GDS_COORD, ValidationError

SAFE_CIRCLE_VERTICES = 4096
MAX_FILL_PRIMITIVES = 10_000_000
MAX_OUTPUT_POLYGONS = 10_000_000
DEFAULT_TIME_BUDGET_S = 120.0
RETRY_CLEARANCE_MARGINS_DBU = (3, 6, 12)
ZERO_RETRY_CLEARANCE_MARGINS_DBU = (0, 1, 2, 4)


class FillError(Exception):
    """Structured error raised by the fill module and mapped by artifacts.py."""

    def __init__(self, code: str, message: str, field: str | None = "fill", *, details: dict | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.field = field
        self.details = details or {}


@dataclass(frozen=True)
class FillParams:
    enabled: bool
    pattern: str
    width_um: float
    pitch_um: float
    clearance_um: float
    dash_um: float
    duty: float
    layer: tuple[int, int] | None
    measure_layers: tuple[tuple[int, int], ...] | None
    avoid_layers: tuple[tuple[int, int], ...] | None
    dbu_um: float
    width_dbu: int
    pitch_f: float
    clearance_dbu: int
    dash_f: float
    dash_len_dbu: int
    diag_delta_c: int
    diag_step_c: float


@dataclass(frozen=True)
class FillContext:
    top_cell: str
    dbu_um: float
    safe_radius_um: float
    aux_layers: tuple[tuple[int, int], ...]
    protected_boxes: tuple[tuple[float, float, float, float], ...]


def _is_finite_number(value) -> bool:
    return type(value) in (int, float) and math.isfinite(value)


def _layer_pair(value, field: str) -> tuple[int, int]:
    if (not isinstance(value, (list, tuple)) or len(value) != 2
            or any(type(v) is not int or not 0 <= v <= 65535 for v in value)):
        raise FillError("FILL_INVALID", f"{field} must contain [layer, datatype] integers in 0..65535.", field)
    return int(value[0]), int(value[1])


def parse_context(context) -> FillContext:
    if not isinstance(context, dict):
        raise FillError("FILL_INVALID", "Fill context must be an object.", "context")
    top_cell = context.get("top_cell")
    if not isinstance(top_cell, str) or not top_cell:
        raise FillError("FILL_INVALID", "Fill context requires a non-empty top_cell name.", "context.top_cell")
    dbu_um = context.get("dbu_um")
    if not _is_finite_number(dbu_um) or dbu_um <= 0:
        raise FillError("FILL_INVALID", "Fill context requires a positive finite dbu_um.", "context.dbu_um")
    safe_radius_um = context.get("safe_radius_um")
    if not _is_finite_number(safe_radius_um) or safe_radius_um <= 0:
        raise FillError("FILL_INVALID", "Fill context requires a positive finite safe_radius_um.",
                        "context.safe_radius_um")
    r_dbu = safe_radius_um / float(dbu_um)
    if r_dbu < 1.0:
        raise FillError("GRID_UNREPRESENTABLE",
                        "Safe radius is smaller than one output grid unit.",
                        "wafer.edge_exclusion_mm")
    if r_dbu + 4.0 > MAX_GDS_COORD:
        raise FillError("GRID_UNREPRESENTABLE",
                        "Safe radius exceeds the signed 32-bit GDS coordinate range on the output grid.",
                        "wafer.diameter_mm")

    raw_aux = context.get("aux_layers", [])
    if not isinstance(raw_aux, (list, tuple)):
        raise FillError("FILL_INVALID", "aux_layers must be a list of [layer, datatype] pairs.", "context.aux_layers")
    aux_layers = tuple(sorted({_layer_pair(pair, "context.aux_layers") for pair in raw_aux}))

    raw_boxes = context.get("protected_boxes", [])
    if not isinstance(raw_boxes, (list, tuple)):
        raise FillError("FILL_INVALID", "protected_boxes must be a list of [x0, y0, x1, y1] rectangles.",
                        "context.protected_boxes")
    protected_boxes = []
    for box in raw_boxes:
        if not isinstance(box, (list, tuple)) or len(box) != 4 or not all(_is_finite_number(v) for v in box):
            raise FillError("FILL_INVALID", "Each protected box must contain four finite coordinates.",
                            "context.protected_boxes")
        x0, y0, x1, y1 = (float(v) for v in box)
        if x0 >= x1 or y0 >= y1:
            raise FillError("FILL_INVALID", "Each protected box must have positive width and height.",
                            "context.protected_boxes")
        protected_boxes.append((x0, y0, x1, y1))

    return FillContext(
        top_cell=top_cell,
        dbu_um=float(dbu_um),
        safe_radius_um=float(safe_radius_um),
        aux_layers=aux_layers,
        protected_boxes=tuple(protected_boxes),
    )


def clearance_to_dbu(clearance_um: float, dbu_um: float) -> int:
    """Exact decimal-rational ceiling of clearance_um onto the DBU grid.

    Zero stays 0; any strictly positive clearance never rounds down to 0 and never
    subtracts an arbitrary epsilon.
    """
    if clearance_um == 0:
        return 0
    ratio = Fraction(str(clearance_um)) / Fraction(str(dbu_um))
    ceiled = (ratio.numerator + ratio.denominator - 1) // ratio.denominator
    return max(1, ceiled)


def parse_fill_params(plan, ctx: FillContext) -> FillParams:
    if not isinstance(plan, dict):
        raise FillError("FILL_INVALID", "Plan must be an object.", "plan")
    try:
        spec = fill_spec(plan.get("fill", {}))
    except ValidationError as error:
        raise FillError(error.code or "FILL_INVALID", str(error), error.field or "fill") from error

    dbu = ctx.dbu_um
    width_um = float(spec["width_um"])
    pitch_um = float(spec["pitch_um"])
    clearance_um = float(spec["clearance_um"])
    dash_um = float(spec["dash_um"])
    duty = float(spec["duty"])

    width_f = width_um / dbu
    pitch_f = pitch_um / dbu
    width_dbu = round(width_f)
    pitch_dbu = round(pitch_f)
    if width_dbu < 1:
        raise FillError("FILL_INVALID",
                        f"Fill width {width_um} µm is smaller than one output grid unit ({dbu} µm).",
                        "fill.width_um")
    if pitch_dbu <= width_dbu:
        raise FillError("FILL_INVALID",
                        "Fill pitch must exceed fill width by at least one output grid unit.",
                        "fill.pitch_um")
    if pitch_f > MAX_GDS_COORD:
        raise FillError("FILL_INVALID", "Fill pitch exceeds the GDS coordinate range.", "fill.pitch_um")

    clearance_dbu = clearance_to_dbu(clearance_um, dbu)
    if clearance_dbu > 0:
        max_margin = max(RETRY_CLEARANCE_MARGINS_DBU)
        if ctx.safe_radius_um / dbu + clearance_dbu + max_margin + 16 > MAX_GDS_COORD:
            raise FillError("GRID_UNREPRESENTABLE",
                            "Clearance expansion exceeds the signed 32-bit GDS coordinate range.",
                            "fill.clearance_um")

    dash_f = dash_um / dbu
    dash_period_dbu = round(dash_f)
    dash_len_dbu = round(dash_f * duty)
    if spec["pattern"] == "staggered":
        if dash_period_dbu < 2 or dash_len_dbu < 1 or dash_len_dbu >= dash_period_dbu:
            raise FillError("FILL_INVALID",
                            "Staggered dash length and gap must each be at least one output grid unit.",
                            "fill.dash_um")
        if dash_f > MAX_GDS_COORD:
            raise FillError("FILL_INVALID", "Staggered dash period exceeds the GDS coordinate range.", "fill.dash_um")

    sqrt2 = math.sqrt(2.0)
    diag_delta_c = max(1, round(width_f * sqrt2))
    diag_step_c = pitch_f * sqrt2
    if spec["pattern"] == "diagonal":
        if round(diag_step_c) <= diag_delta_c:
            raise FillError("FILL_INVALID",
                            "Diagonal fill pitch must leave at least one grid unit gap between adjacent lines.",
                            "fill.pitch_um")

    layer = tuple(spec["layer"]) if spec["layer"] is not None else None
    measure = tuple(tuple(p) for p in spec["measure_layers"]) if spec["measure_layers"] is not None else None
    avoid = tuple(tuple(p) for p in spec["avoid_layers"]) if spec["avoid_layers"] is not None else None

    return FillParams(
        enabled=spec["enabled"],
        pattern=spec["pattern"],
        width_um=width_um,
        pitch_um=pitch_um,
        clearance_um=clearance_um,
        dash_um=dash_um,
        duty=duty,
        layer=layer,
        measure_layers=measure,
        avoid_layers=avoid,
        dbu_um=dbu,
        width_dbu=width_dbu,
        pitch_f=pitch_f,
        clearance_dbu=clearance_dbu,
        dash_f=dash_f,
        dash_len_dbu=dash_len_dbu,
        diag_delta_c=diag_delta_c,
        diag_step_c=diag_step_c,
    )


def estimate_primitives(params: FillParams, safe_radius_um: float) -> int:
    """Analytical upper bound on fill primitives inside the safe circle."""
    if not params.enabled:
        return 0
    if params.pattern in ("horizontal", "vertical", "diagonal"):
        return max(1, math.ceil(2.0 * safe_radius_um / params.pitch_um) + 2)
    # Staggered: area of safe disk divided by cell area (pitch * dash) plus perimeter margin.
    disk_area = math.pi * safe_radius_um * safe_radius_um
    cell_area = params.pitch_um * params.dash_um
    perimeter_margin = math.ceil(2.0 * math.pi * safe_radius_um / min(params.pitch_um, params.dash_um))
    return max(1, math.ceil(disk_area / cell_area) + perimeter_margin)


def check_primitive_budget(params: FillParams, safe_radius_um: float,
                           max_primitives: int = MAX_FILL_PRIMITIVES) -> int:
    estimated = estimate_primitives(params, safe_radius_um)
    if estimated > max_primitives:
        raise FillError(
            "FILL_INVALID",
            f"Estimated fill primitive count ({estimated:,}) exceeds budget ({max_primitives:,}); "
            "increase fill.pitch_um or fill.dash_um.",
            "fill.pitch_um",
        )
    return estimated


def layout_layers(layout: db.Layout) -> list[tuple[int, int]]:
    return sorted({(info.layer, info.datatype) for info in layout.layer_infos()})


def resolve_fill_layer(existing_layers: Iterable[tuple[int, int]],
                       aux_layers: Iterable[tuple[int, int]],
                       requested: tuple[int, int] | None) -> tuple[int, int]:
    """Validate an explicit fill layer or pick the first unused layer."""
    occupied = set(existing_layers) | set(aux_layers)
    if requested is not None:
        if requested in occupied:
            raise FillError(
                "LAYER_CONFLICT",
                f"Requested fill layer {requested[0]}/{requested[1]} conflicts with an existing or auxiliary layer.",
                "fill.layer",
            )
        return requested
    for layer_num in range(900, 65536):
        candidate = (layer_num, 0)
        if candidate not in occupied:
            return candidate
    for layer_num in range(0, 900):
        candidate = (layer_num, 0)
        if candidate not in occupied:
            return candidate
    for datatype in range(1, 65536):
        for layer_num in range(900, 65536):
            candidate = (layer_num, datatype)
            if candidate not in occupied:
                return candidate
    raise FillError("LAYER_CONFLICT", "No unused GDS layer is available for dummy fill.", "fill.layer")


def safe_circle_polygon(safe_radius_um: float, dbu_um: float,
                        vertices: int = SAFE_CIRCLE_VERTICES,
                        inward_margin_dbu: float = 0.0) -> db.Polygon:
    """Strictly inscribed N-gon so every vertex satisfies hypot(x, y) * dbu <= safe_radius_um.

    Passing inward_margin_dbu=1.0 reserves 1 DBU (> sqrt(0.5^2 + 0.5^2) ≈ 0.707 DBU) so even
    non-Manhattan (+45 deg) boolean intersection vertices rounded to integer DBU never exceed
    safe_radius_um.
    """
    r_exact = safe_radius_um / dbu_um
    r_target = max(1.0, r_exact - inward_margin_dbu) if r_exact > inward_margin_dbu + 1.0 else r_exact
    r_sq_limit = math.floor(r_target * r_target)
    pts: list[db.Point] = []
    two_pi_over_n = 2.0 * math.pi / vertices
    for i in range(vertices):
        angle = i * two_pi_over_n
        x = round(r_target * math.cos(angle))
        y = round(r_target * math.sin(angle))
        # Pull conservatively toward origin until strictly inside or on the target circle.
        while x * x + y * y > r_sq_limit:
            if abs(x) >= abs(y) and x != 0:
                x -= 1 if x > 0 else -1
            elif y != 0:
                y -= 1 if y > 0 else -1
            else:
                break
        pt = db.Point(x, y)
        if not pts or pt != pts[-1]:
            pts.append(pt)
    if len(pts) > 1 and pts[0] == pts[-1]:
        pts.pop()
    if len(pts) < 3:
        raise FillError("GRID_UNREPRESENTABLE",
                        "Safe circle cannot form a positive-area polygon on the output grid.",
                        "wafer.edge_exclusion_mm")
    return db.Polygon(pts)


def conservative_box_dbu(box_um: tuple[float, float, float, float],
                         dbu_um: float, pad_dbu: int = 0) -> db.Box:
    """Convert a µm rectangle to integer DBU rounding strictly outward, then enlarge by pad_dbu."""
    x0, y0, x1, y1 = box_um
    left = math.floor(x0 / dbu_um + 1e-12) - pad_dbu
    bottom = math.floor(y0 / dbu_um + 1e-12) - pad_dbu
    right = math.ceil(x1 / dbu_um - 1e-12) + pad_dbu
    top = math.ceil(y1 / dbu_um - 1e-12) + pad_dbu
    if max(abs(left), abs(bottom), abs(right), abs(top)) > MAX_GDS_COORD:
        raise FillError("GRID_UNREPRESENTABLE",
                        "Protected region expansion exceeds signed 32-bit GDS coordinates.",
                        "platform.keepouts")
    return db.Box(left, bottom, right, top)
