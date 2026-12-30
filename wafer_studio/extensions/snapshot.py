"""Project untrusted JSON onto the placement snapshot fields available to modules."""

from collections.abc import Mapping

from .protocol import REFERENCE, ModuleError, finite_number
from ..model import MAX_CHIPS, validate_wafer

STATS_FIELDS = frozenset({
    "placed", "unplaced", "outside", "overlaps", "gap_violations", "utilization",
    "platform_violations", "safe_area_um2", "used_area_um2", "remaining_area_um2",
})


def invalid():
    return ModuleError("SNAPSHOT_INVALID", "Expected a version 1 geometry snapshot.",
                       "Use the documented fields and finite dimensions. The HTTP service builds its own snapshot.")


def reference(value):
    if not isinstance(value, str) or not REFERENCE.fullmatch(value):
        raise invalid()
    return value


def numbers(record, *fields):
    values = {field: record.get(field) for field in fields}
    if not all(finite_number(value) for value in values.values()):
        raise invalid()
    return values


def records(snapshot, key):
    value = snapshot.get(key)
    if not isinstance(value, list) or len(value) > MAX_CHIPS or not all(isinstance(item, Mapping) for item in value):
        raise invalid()
    return value


def sanitize(snapshot):
    if not isinstance(snapshot, Mapping):
        raise invalid()
    if type(snapshot.get("schema_version")) is not int or snapshot["schema_version"] != 1:
        raise ModuleError("SNAPSHOT_VERSION", "Unsupported snapshot version.",
                          "Use a version 1 snapshot from the current engine.")
    try:
        wafer = validate_wafer(snapshot.get("wafer"))
    except ValueError:
        raise invalid() from None

    columns = []
    ids = set()
    for column in records(snapshot, "col_boxes"):
        key = reference(column.get("id"))
        box = numbers(column, "x0", "y0", "x1", "y1")
        if key in ids or box["x0"] >= box["x1"] or box["y0"] >= box["y1"]:
            raise invalid()
        columns.append(dict(id=key, **box))
        ids.add(key)

    chips = []
    ids = set()
    for chip in records(snapshot, "chips"):
        key = reference(chip.get("id"))
        rotation, column = chip.get("rot"), chip.get("col_id")
        position = numbers(chip, "x", "y", "w", "h")
        if (key in ids or type(rotation) is not int or rotation not in range(4)
                or position["w"] <= 0 or position["h"] <= 0):
            raise invalid()
        chips.append(dict(id=key, rot=rotation, col_id=None if column is None else reference(column), **position))
        ids.add(key)

    stats = snapshot.get("stats")
    if not isinstance(stats, Mapping):
        raise invalid()
    values = {key: stats[key] for key in sorted(STATS_FIELDS & stats.keys())}
    if not all(value is None or finite_number(value) for value in values.values()):
        raise invalid()
    return dict(schema_version=1, wafer=wafer, chips=chips, col_boxes=columns, stats=values)
