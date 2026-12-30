"""Portable plan schema and deterministic JSON identity."""

import hashlib
import json
import math
import re


DEFAULT_WAFER = {"diameter_mm": 100, "edge_exclusion_mm": 3, "gap_um": 100}
ZONE_KEYS = frozenset(("flat_length_mm", "field_width_mm", "field_height_mm"))
STRATEGIES = ("family_center", "wide_center")
MAX_CHIPS = 100_000
MAX_GDS_COORD = 2_147_483_647
HASH = re.compile(r"[0-9a-f]{64}")
RESERVED = {"CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$"} | {
    prefix + number for prefix in ("COM", "LPT") for number in "123456789¹²³"
}


class ValidationError(ValueError):
    def __init__(self, message, *, code="INVALID_INPUT", field=None, hint=None, issues=None):
        super().__init__(message)
        self.code, self.field, self.hint, self.issues = code, field, hint, issues or []


class ConflictError(ValueError):
    pass


def encode(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"),
                      allow_nan=False).encode("utf-8")


def digest(value):
    return hashlib.sha256(encode(value)).hexdigest()


def file_hash(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def source_key(raw):
    if not isinstance(raw, str) or not raw or len(raw) > 1024:
        raise ValidationError("Expected a GDS path relative to the input directory.")
    pieces = raw.split("/")
    if any(
        part in ("", ".", "..") or part.endswith((" ", ".")) or part.partition(".")[0].rstrip().upper() in RESERVED
        or any(ch in '\\:*?"<>|' or not ch.isprintable() for ch in part)
        for part in pieces
    ) or not pieces[-1].lower().endswith(".gds"):
        raise ValidationError("Expected a safe POSIX relative path ending in .gds.")
    return raw


def source_hash(value):
    if not isinstance(value, str) or not HASH.fullmatch(value):
        raise ValidationError("Expected a lowercase SHA-256 source digest.")
    return value


def number(value, label):
    if type(value) not in (int, float) or abs(value) > 1e15 or not math.isfinite(value):
        raise ValidationError(f"{label} must be a finite number within the supported coordinate range.")
    return (0 if value == 0 else int(value)) if value == int(value) else value


def text(value, label, length=160, empty=True):
    if (not isinstance(value, str) or len(value) > length or (not empty and not value.strip())
            or any(not ch.isprintable() for ch in value)):
        raise ValidationError(f"{label} must be printable text of at most {length} characters.")
    return value


def object_value(value, label):
    if not isinstance(value, dict):
        raise ValidationError(f"{label} must be an object.")
    return value


def radius(wafer):
    return (wafer["diameter_mm"] / 2 - wafer["edge_exclusion_mm"]) * 1000


def validate_wafer(value):
    wafer = object_value(value, "wafer")
    result = {key: number(wafer.get(key), key) for key in DEFAULT_WAFER}
    diameter, edge, gap = result.values()
    if diameter <= 0 or not 0 <= edge < diameter / 2 or gap < 0:
        raise ValidationError("Require a positive diameter, 0 ≤ edge exclusion < diameter/2 and a nonnegative gap.")
    if diameter * 500 > MAX_GDS_COORD * 0.001:
        raise ValidationError("The physical wafer exceeds the signed GDS coordinate range at 0.001 µm DBU.")
    flat = number(wafer.get("flat_length_mm", 0), "flat_length_mm")
    if flat < 0 or flat >= diameter or (flat and math.sqrt((diameter-flat)*(diameter+flat)) <= 2*edge):
        raise ValidationError("Bottom flat must leave the wafer centre inside the edge exclusion.",
                              field="wafer.flat_length_mm")
    if flat:
        result["flat_length_mm"] = flat
    fw = number(wafer.get("field_width_mm", 0), "field_width_mm")
    fh = number(wafer.get("field_height_mm", 0), "field_height_mm")
    if fw or fh:
        if (fw <= 0 or fh <= 0 or math.hypot(fw, fh)*500 > radius(result) + 1e-8
                or fh*500 > bottom_distance(result) + 1e-8):
            raise ValidationError("The entire centred rectangular field must fit the safe wafer above the flat.",
                                  field="wafer.field_width_mm")
        result.update(field_width_mm=fw, field_height_mm=fh)
    return result


def bottom_distance(wafer, *, physical=False):
    """Distance in micrometres from (0, 0) to the bottom edge. Flat length is a chord."""
    d = wafer["diameter_mm"]
    f = wafer.get("flat_length_mm", 0)
    return math.sqrt((d - f) * (d + f)) * 500 - (0 if physical else wafer["edge_exclusion_mm"] * 1000)


def field_half_size(wafer):
    if wafer.get("field_width_mm"):
        return wafer["field_width_mm"] * 500, wafer["field_height_mm"] * 500
    return None


def usable_area(wafer):
    field = field_half_size(wafer)
    if field:
        return 4 * field[0] * field[1]
    r = radius(wafer)
    if not wafer.get("flat_length_mm"):
        return math.pi * r**2
    h = min(r, bottom_distance(wafer))
    return (math.pi - math.acos(h / r)) * r**2 + h * math.sqrt((r-h)*(r+h))


def blank_plan():
    return {"schema_version": 1, "wafer": DEFAULT_WAFER.copy(), "strategy": STRATEGIES[0],
            "mask_title": "HELIOS", "chips": [], "col_boxes": []}


def records(value, label):
    if not isinstance(value, list) or len(value) > MAX_CHIPS:
        raise ValidationError(f"{label} must be an array with at most {MAX_CHIPS} entries.")
    identifiers = set()
    for row in value:
        row = object_value(row, label)
        identifier = text(row.get("id"), "id", empty=False)
        if identifier in identifiers:
            raise ValidationError(f"Duplicate {label} id {identifier}.")
        identifiers.add(identifier)
        yield row


def style_fields(value):
    result = {}
    if "color" in value:
        color = value["color"]
        if not isinstance(color, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
            raise ValidationError("Use a color written as #RRGGBB.", field="styles.color")
        result["color"] = color.upper()
    if "tags" in value:
        tags = value["tags"]
        if not isinstance(tags, list) or len(tags) > 12:
            raise ValidationError("Use up to 12 tags per style.", field="styles.tags")
        result["tags"] = list(dict.fromkeys(text(tag, "tag", length=32, empty=False).strip() for tag in tags))
    return result


def source_styles(value):
    if not isinstance(value, list) or len(value) > MAX_CHIPS:
        raise ValidationError("styles must be an array.", field="styles")
    rows = []
    seen = set()
    for row in value:
        row = object_value(row, "style")
        raw, sha = source_key(row.get("raw_source")), source_hash(row.get("source_sha256"))
        if (raw, sha) in seen:
            raise ValidationError("Duplicate source style.", field="styles")
        seen.add((raw, sha))
        rows.append(dict(raw_source=raw, source_sha256=sha, **style_fields(row)))
    return rows


def validate_plan(value):
    plan = object_value(value, "plan")
    if type(plan.get("schema_version")) is not int or plan["schema_version"] != 1:
        raise ValidationError("Expected plan schema_version 1.")
    wafer = validate_wafer(plan.get("wafer"))
    if plan.get("strategy") not in STRATEGIES:
        raise ValidationError("Unknown arrangement strategy.")
    chips = []
    for row in records(plan.get("chips"), "chips"):
        rot = row.get("rot")
        if type(rot) is not int or rot not in range(4):
            raise ValidationError("rot must be 0, 1, 2 or 3 counterclockwise quarter turns.")
        col_id = row.get("col_id")
        if col_id is not None:
            text(col_id, "col_id", empty=False)
        chips.append(dict(id=row["id"], raw_source=source_key(row.get("raw_source")),
                          source_sha256=source_hash(row.get("source_sha256")),
                          x=number(row.get("x"), "x"), y=number(row.get("y"), "y"), rot=rot, col_id=col_id,
                          **style_fields(row)))
    columns = []
    for row in records(plan.get("col_boxes"), "col_boxes"):
        edges = {axis: number(row.get(axis), axis) for axis in ("x0", "y0", "x1", "y1")}
        if edges["x0"] >= edges["x1"] or edges["y0"] >= edges["y1"]:
            raise ValidationError("Column bounds must have positive width and height.")
        columns.append(dict(id=row["id"], name=text(row.get("name"), "column name"), **edges))
    from .fill_config import fill_spec
    from .platforms import platform_spec

    result = dict(schema_version=1, platform=platform_spec(plan.get("platform", {})),
                fill=fill_spec(plan.get("fill", {})), wafer=wafer, strategy=plan["strategy"],
                mask_title=text(plan.get("mask_title", ""), "mask title"), chips=chips, col_boxes=columns,
                styles=source_styles(plan.get("styles", [])))

    from .groups import validate_groups
    from .fill_config import layer_pair

    groups = validate_groups(plan.get("groups", []), chips)
    if groups:
        result["groups"] = groups
    layer_list = plan.get("column_spacing_layers", [])
    if not isinstance(layer_list, list) or len(layer_list) > 256:
        raise ValidationError("Select up to 256 spacing layers.", field="column_spacing_layers")
    if layer_list:
        result["column_spacing_layers"] = [
            list(pair) for pair in sorted({tuple(layer_pair(v, "column_spacing_layers")) for v in layer_list})
        ]
    title_enabled = plan.get("write_title_to_gds", False)
    if type(title_enabled) is not bool:
        raise ValidationError("Expected a boolean title switch.", field="write_title_to_gds")
    if title_enabled:
        if not result["mask_title"].strip() or not result["mask_title"].isascii():
            raise ValidationError("Auxiliary GDS text requires a nonempty ASCII title.", field="mask_title")
        result["write_title_to_gds"] = True
    return result
