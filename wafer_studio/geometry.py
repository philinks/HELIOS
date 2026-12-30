"""Core geometry checks used by arranging, editing, exporting and readback."""

from collections import Counter
from dataclasses import dataclass
from fractions import Fraction
from itertools import combinations
from math import gcd, hypot, lcm

from .model import MAX_GDS_COORD, ValidationError, bottom_distance, field_half_size, radius, usable_area
from .platforms import access_rectangles, local_geometry, permitted, protection_ring
from .sources import bound_source

NOMINAL_DBU = Fraction(1, 1000)
EPS = 1e-8


def common_grid(sources, diameter):
    grids = {NOMINAL_DBU, *(source.grid for source in sources.values())}
    denominator = lcm(*(grid.denominator for grid in grids))
    dbu = Fraction(gcd(*(grid.numerator * (denominator // grid.denominator) for grid in grids)), denominator)
    if diameter * 500 / dbu + 2 > MAX_GDS_COORD:
        raise ValidationError("The exact shared GDS grid would overflow signed 32-bit wafer coordinates.",
                              code="GRID_UNREPRESENTABLE", field="wafer.diameter_mm",
                              hint="Use inputs with a coarser common DBU or a smaller wafer.")
    return dbu


def issue(code, ids, message, field, hint):
    return dict(code=code, ids=ids, message=message, field=field, hint=hint)


def bound_sources(plan, root):
    sources, issues = {}, []
    references = {}
    for row in [*plan["chips"], *plan["platform"]["devices"]]:
        references.setdefault(row["raw_source"], {}).setdefault(row["source_sha256"], []).append(
            row.get("id", row["raw_source"])
        )
    for raw, bindings in references.items():
        for key, identifiers in bindings.items():
            try:
                sources[raw, key] = bound_source(root, raw, key)
            except ValidationError as error:
                changed = "changed since" in str(error)
                issues.append(issue("SOURCE_CHANGED" if changed else "SOURCE_MISSING",
                                    identifiers, f"{raw}: {error}", "chips",
                                    "Restore the exact input or reimport and bind a new placement."))
            except OSError:
                issues.append(issue("SOURCE_MISSING", identifiers, f"{raw}: GDS cannot be opened.",
                                    "chips", "Restore the file under the workspace input directory."))
    return sources, issues


def shift(box, x, y):
    return (box[0] + x, box[1] + y, box[2] + x, box[3] + y)


def outside(box, safe_radius):
    x0, y0, x1, y1 = box
    return hypot(max(abs(x0), abs(x1)), max(abs(y0), abs(y1))) > safe_radius + EPS


def outside_zone(box, wafer):
    field = field_half_size(wafer)
    if field:
        return not contains((-field[0], -field[1], *field), box)
    return (outside(box, radius(wafer)) or
            bool(wafer.get("flat_length_mm") and box[1] < -bottom_distance(wafer) - EPS))


def intersection(first, second):
    return (min(first[2], second[2]) - max(first[0], second[0]),
            min(first[3], second[3]) - max(first[1], second[1]))


def intersects(first, second):
    return all(amount > EPS for amount in intersection(first, second))


def intersects_closed(first, second):
    return all(amount >= -EPS for amount in intersection(first, second))


def envelope(rects):
    return tuple((min if axis < 2 else max)(r[axis] for r in rects) for axis in range(4))


def contains(box, inner, tolerance=EPS):
    return (box[0] <= inner[0] + tolerance and box[1] <= inner[1] + tolerance
            and box[2] >= inner[2] - tolerance and box[3] >= inner[3] - tolerance)


def source_size(source):
    box = source.cell.bbox()
    return float(source.grid * (box.right - box.left)), float(source.grid * (box.top - box.bottom))


def pose(chip, source, dbu):
    from .groups import turn

    box = source.cell.bbox()
    scale = int(source.grid / dbu)
    corners = [turn(x * scale, y * scale, chip["rot"])
               for x in (box.left, box.right) for y in (box.bottom, box.top)]
    xs, ys = zip(*corners)
    edges = min(xs), min(ys), max(xs), max(ys)
    mid_x = Fraction(edges[0] + edges[2], 2)
    mid_y = Fraction(edges[1] + edges[3], 2)
    dx = round(Fraction(str(chip["x"])) / dbu - mid_x)
    dy = round(Fraction(str(chip["y"])) / dbu - mid_y)
    world = tuple(value + (dx, dy)[i % 2] for i, value in enumerate(edges))
    if max(abs(dx), abs(dy), *map(abs, edges), *map(abs, world)) > MAX_GDS_COORD:
        raise ValidationError("Source bounds or placement translation overflow signed GDS coordinates.",
                              code="GRID_UNREPRESENTABLE", field="chips")
    return (dx, dy), (float((mid_x + dx) * dbu), float((mid_y + dy) * dbu))


@dataclass
class Placement:
    chip: dict
    source: object
    xy: tuple
    offset: tuple
    width: float
    height: float
    body: tuple
    street: tuple
    access: list
    protect: list

    @property
    def protected(self):
        return protection_ring(self.body, self.street) + self.access + self.protect


@dataclass
class Evaluation:
    placements: list
    issues: list
    stats: dict
    dbu: Fraction

    def reply(self, plan, base):
        return dict(plan=plan, base_sha256=base, issues=self.issues, stats=self.stats)

    def require_valid(self):
        blocking = [row for row in self.issues if row["code"] != "UNPLACED"]
        if blocking:
            first = blocking[0]
            raise ValidationError(first["message"], code=first["code"], field=first["field"],
                                  hint=first["hint"], issues=self.issues)


def candidate_pairs(placements, gap):
    boxes = [envelope([p.street, *p.access, (p.body[0] - gap, p.body[1] - gap,
                                             p.body[2] + gap, p.body[3] + gap)])
             for p in placements]
    if not boxes:
        return
    span = [max(box[i + 2] for box in boxes) - min(box[i] for box in boxes) for i in range(2)]
    lengths = [sum(box[i + 2] - box[i] for box in boxes) for i in range(2)]
    axis = max(range(2), key=lambda i: span[i] / max(lengths[i], EPS))
    ordered = sorted(range(len(boxes)), key=lambda index: boxes[index][axis])
    active = []
    for index in ordered:
        box = boxes[index]
        active = [other for other in active if boxes[other][axis + 2] >= box[axis] - EPS]
        other_axis = 1 - axis
        for other in active:
            candidate = boxes[other]
            if min(box[other_axis + 2], candidate[other_axis + 2]) >= max(box[other_axis], candidate[other_axis]) - EPS:
                yield placements[other], placements[index]
        active.append(index)


def evaluate(plan, sources, source_issues=(), catalog=(), *, output_dbu=None):
    platform = plan["platform"]
    rules = {(row["raw_source"], row["source_sha256"]): row for row in platform["devices"]}
    assigned_hashes = {raw: key for raw, key in rules}
    wafer = plan["wafer"]
    gap = plan["wafer"]["gap_um"]
    dbu = output_dbu if output_dbu is not None else common_grid(sources, plan["wafer"]["diameter_mm"])
    issues = list(source_issues)
    placements = []
    outside_ids = set()
    platform_codes = {"ROTATION_FORBIDDEN", "STREET_CLEARANCE", "KEEPOUT", "ACCESS_BLOCKED", "ACCESS_SPAN",
                      "STREET_OUTSIDE", "ACCESS_OUTSIDE"}

    for key, device in rules.items():
        if key not in sources:
            continue
        try:
            access_rectangles(*source_size(sources[key]), platform, device)
        except ValidationError as error:
            issues.append(issue("ACCESS_SPAN", [key[0]], str(error), error.field,
                                "Keep the span within the unrotated source edge."))

    columns = {}
    for col in plan["col_boxes"]:
        bounds = tuple(col[axis] for axis in ("x0", "y0", "x1", "y1"))
        columns[col["id"]] = bounds
        if outside_zone(bounds, wafer):
            issues.append(issue("COLUMN_OUTSIDE", [col["id"]], "Column extends outside the usable area.",
                                "col_boxes", "Resize or move the column inside all four safe corners."))
    for (first_id, first), (second_id, second) in combinations(columns.items(), 2):
        if intersects(first, second):
            issues.append(issue("COLUMN_OVERLAP", [first_id, second_id], "Columns overlap.",
                                "col_boxes", "Separate the two column frames."))

    for chip in plan["chips"]:
        key = chip["raw_source"], chip["source_sha256"]
        source = sources.get(key)
        if source is None:
            continue
        ids = [chip["id"]]
        device = rules.get(key, {})
        if chip["rot"] not in permitted(platform, device):
            issues.append(issue("ROTATION_FORBIDDEN", ids, "Rotation is outside the allowed platform and device sets.",
                                "chips.rot", "Use a permitted orientation or edit the applicable constraint."))
        if assigned_hashes.get(key[0], key[1]) != key[1]:
            issues.append(issue("SOURCE_CHANGED", ids, "Platform override is bound to a different source revision.",
                                "platform.devices", "Rebind the override to the current source hash."))
        try:
            offset, (x, y) = pose(chip, source, dbu)
            width, height = source_size(source)
            body, street, access, protect = local_geometry(width, height, platform, device, chip["rot"])
        except ValidationError as error:
            issues.append(issue(error.code if error.code != "INVALID_INPUT" else "ACCESS_SPAN", ids,
                                f"{key[0]}: {error}", error.field, "Correct this instance or its source constraints."))
            continue
        placement = Placement(chip, source, (x, y), offset, width, height, shift(body, x, y), shift(street, x, y),
                              [shift(box, x, y) for box in access], [shift(box, x, y) for box in protect])
        placements.append(placement)
        if outside_zone(placement.body, wafer) or outside_zone(shift(body, chip["x"], chip["y"]), wafer):
            outside_ids.add(chip["id"])
            issues.append(issue("OUTSIDE", ids, "Chip bounding box extends outside the usable area.",
                                "chips", "Move the chip inward or change the wafer settings."))
        if placement.street != placement.body and outside_zone(placement.street, wafer):
            outside_ids.add(chip["id"])
            issues.append(issue("STREET_OUTSIDE", ids, "Street envelope extends outside the usable area.",
                                "platform", "Move the chip inward to preserve the street margin."))
        if any(outside_zone(box, wafer) for box in placement.access):
            outside_ids.add(chip["id"])
            issues.append(issue("ACCESS_OUTSIDE", ids, "A test channel extends outside the usable area.",
                                "platform.devices", "Move or rotate the chip to keep the test channel inside."))
        col_id = chip["col_id"]
        if col_id is not None and (col_id not in columns or not contains(columns[col_id], placement.body, float(dbu) / 2 + EPS)):
            issues.append(issue("COLUMN_MEMBERSHIP", ids + [col_id], "Chip is outside its assigned column.",
                                "chips.col_id", "Expand the column, move the chip or clear its column assignment."))
        for keepout in platform["keepouts"]:
            if any(intersects_closed(keepout["box"], box) for box in (placement.street, *placement.access)):
                issues.append(issue("KEEPOUT", ids + [keepout["id"]], "Chip, street or test channel enters a keepout.",
                                    "platform.keepouts", "Move the chip clear of the closed exclusion rectangle."))

    for left, right in candidate_pairs(placements, gap):
        ids = [left.chip["id"], right.chip["id"]]
        dx, dy = intersection(left.body, right.body)
        if min(dx, dy) > EPS:
            issues.append(issue("OVERLAP", ids, "Chip bounding boxes overlap.", "chips", "Move the chips apart."))
        elif hypot(max(0, -dx), max(0, -dy)) < gap - EPS:
            issues.append(issue("GAP", ids, "Distance between chip bounds is below the requested gap.",
                                "wafer.gap_um", "Increase chip spacing or change the minimum gap."))
        if intersects(left.street, right.street) and platform["street_x_um"] + platform["street_y_um"]:
            issues.append(issue("STREET_CLEARANCE", ids, "Street envelopes overlap.", "platform",
                                "Increase spacing along a wafer axis to meet the street widths."))
        if (any(intersects(box, other) for box in left.access for other in [right.body, *right.access])
                or any(intersects(box, left.body) for box in right.access)):
            issues.append(issue("ACCESS_BLOCKED", ids, "A test channel intersects another device or channel.",
                                "platform.devices", "Move or rotate the devices to leave the test area open."))

    used = {(p.chip["raw_source"], p.chip["source_sha256"]) for p in placements}
    missing = [row["raw_source"] for row in catalog if (row["raw_source"], row["source_sha256"]) not in used]
    for raw in missing:
        forbidden = not permitted(platform, next((row for key, row in rules.items() if key[0] == raw), {}))
        message = "No orientation is permitted for this source." if forbidden else "This source has no placed instance."
        issues.append(issue("UNPLACED", [raw], message, "chips",
                            "Review direction, footprint, available chord and keepouts, or place it manually."))
    counts = Counter(row["code"] for row in issues)
    fail = any(code != "UNPLACED" for code in counts)
    safe_area = usable_area(wafer)
    used_area = min(safe_area, sum(p.width * p.height for p in placements)) if not fail else None
    utilization = used_area / safe_area if used_area is not None and safe_area else None
    stats = dict(placed=len(plan["chips"]), unplaced=len(missing), outside=len(outside_ids),
                 overlaps=counts["OVERLAP"], gap_violations=counts["GAP"], utilization=utilization,
                 platform_violations=sum(counts[code] for code in platform_codes),
                 safe_area_um2=safe_area, used_area_um2=used_area,
                 remaining_area_um2=safe_area - used_area if used_area is not None else None)
    return Evaluation(placements, issues, stats, dbu)
