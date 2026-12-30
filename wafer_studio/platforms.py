"""Editable geometry scenarios shared by both arrangement strategies."""

from .model import ValidationError, number, object_value, records, source_hash, source_key, text

SCENARIOS = (
    ("generic", 0, 0, (0, 1, 2, 3), 0, 0),
    ("sin", 60, 60, (0, 1, 2, 3), 120, 0),
    ("sio2", 140, 80, (0, 2), 200, 0),
    ("soi", 110, 70, (0, 2), 80, 120),
    ("inp", 160, 90, (0,), 240, 100),
    ("ln", 80, 160, (0, 2), 100, 220),
    ("hybrid", 180, 180, (0, 1, 2, 3), 250, 250),
)
SIDES = ("W", "E", "N", "S")


def profiles():
    return [
        dict(id=key, street_x_um=sx, street_y_um=sy, allowed_rots=list(rots),
             optical_um=optical, probe_um=probe, keepouts=[], devices=[])
        for key, sx, sy, rots, optical, probe in SCENARIOS
    ]


def rotations(value):
    if (not isinstance(value, list) or len(value) > 4
            or any(type(rot) is not int or rot not in range(4) for rot in value)
            or len(set(value)) != len(value)):
        raise ValidationError("allowed_rots must contain distinct quarter turns in the range 0–3.",
                              field="platform.allowed_rots")
    return sorted(value)


def rectangle(value, label):
    if not isinstance(value, list) or len(value) != 4:
        raise ValidationError(f"{label} must contain four coordinates.", field=label)
    left, bottom, right, top = [number(item, label) for item in value]
    if left >= right or bottom >= top:
        raise ValidationError(f"{label} needs positive width and height.", field=label)
    return [left, bottom, right, top]


def access_specs(value):
    if not isinstance(value, list) or len(value) > 64:
        raise ValidationError("access must be an array of at most 64 entries.", field="platform.devices.access")
    result = []
    for raw in value:
        row = object_value(raw, "access")
        kind, side = row.get("kind"), row.get("side")
        if kind not in ("optical", "probe") or side not in SIDES:
            raise ValidationError("Access needs an optical or probe kind and a W/E/N/S side.",
                                  field="platform.devices.access")
        item = dict(kind=kind, side=side)
        if "span_um" in row:
            span = row["span_um"]
            if not isinstance(span, list) or len(span) != 2:
                raise ValidationError("span_um must contain two coordinates.", field="platform.devices.access")
            start, end = [number(v, "span_um") for v in span]
            if start >= end:
                raise ValidationError("Access span must have positive length.", field="platform.devices.access")
            item["span_um"] = [start, end]
        result.append(item)
    return result


def protect_boxes(value):
    if not isinstance(value, list) or len(value) > 8192:
        raise ValidationError("protect_boxes must be an array of at most 8192 rectangles.",
                              field="platform.devices.protect_boxes")
    return [rectangle(box, "platform.devices.protect_boxes") for box in value]


def device_spec(row):
    return dict(raw_source=source_key(row.get("raw_source")), source_sha256=source_hash(row.get("source_sha256")),
                allowed_rots=rotations(row.get("allowed_rots", [0, 1, 2, 3])),
                access=access_specs(row.get("access", [])), protect_boxes=protect_boxes(row.get("protect_boxes", [])))


def platform_spec(value):
    raw = object_value(value, "platform")
    key = text(raw.get("id", "generic"), "platform.id", empty=False)
    defaults = next((p for p in profiles() if p["id"] == key), None)
    if defaults is None and key != "custom":
        raise ValidationError("Unknown platform. Use a published profile id or custom.", field="platform.id")
    result = (defaults or profiles()[0]) | {"id": key}
    for name in ("street_x_um", "street_y_um", "optical_um", "probe_um"):
        result[name] = number(raw.get(name, result[name]), f"platform.{name}")
        if result[name] < 0:
            raise ValidationError(f"{name} must be nonnegative.", field=f"platform.{name}")
    result["allowed_rots"] = rotations(raw.get("allowed_rots", result["allowed_rots"]))
    result["keepouts"] = [dict(id=row["id"], box=rectangle(row.get("box"), "platform.keepouts.box"))
                          for row in records(raw.get("keepouts", []), "keepouts")]
    devices = raw.get("devices", [])
    if not isinstance(devices, list) or len(devices) > 100_000:
        raise ValidationError("platform.devices must be an array.", field="platform.devices")
    found = set()
    for item in devices:
        row = device_spec(object_value(item, "platform device"))
        if row["raw_source"] in found:
            raise ValidationError("Duplicate platform device override.", field="platform.devices")
        found.add(row["raw_source"])
        result["devices"].append(row)
    return result


def freeze_devices(plan, catalog, *, all_sources=False):
    platform = plan["platform"]
    known = {row["raw_source"] for row in platform["devices"]}
    used = {row["raw_source"] for row in plan["chips"]}
    for row in catalog:
        raw = row["raw_source"]
        if raw not in known and (all_sources or raw in used):
            platform["devices"].append(device_spec(row))
    platform["devices"].sort(key=lambda row: row["raw_source"])


def permitted(platform, device):
    return sorted(set(platform["allowed_rots"]) & set(device.get("allowed_rots", range(4))))


def rotate(x, y, rot):
    return ((x, y), (-y, x), (-x, -y), (y, -x))[rot]


def transform_box(box, rot, x=0, y=0):
    first = rotate(box[0], box[1], rot)
    second = rotate(box[2], box[3], rot)
    return (min(first[0], second[0]) + x, min(first[1], second[1]) + y,
            max(first[0], second[0]) + x, max(first[1], second[1]) + y)


def access_rectangles(width, height, platform, device):
    half_w, half_h = width / 2, height / 2
    result = []
    for row in device.get("access", []):
        side = row["side"]
        half = half_h if side in ("E", "W") else half_w
        lo, hi = row.get("span_um", (-half, half))
        if lo < -half - 1e-9 or hi > half + 1e-9:
            raise ValidationError(f"Access span exceeds edge of {device['raw_source']}.",
                                  field="platform.devices.access")
        depth = platform[row["kind"] + "_um"]
        if depth:
            result.append({
                "W": (-half_w - depth, lo, -half_w, hi),
                "E": (half_w, lo, half_w + depth, hi),
                "S": (lo, -half_h - depth, hi, -half_h),
                "N": (lo, half_h, hi, half_h + depth),
            }[side])
    return result


def local_geometry(width, height, platform, device, rot):
    body = transform_box((-width / 2, -height / 2, width / 2, height / 2), rot)
    x, y = platform["street_x_um"] / 2, platform["street_y_um"] / 2
    street = (body[0] - x, body[1] - y, body[2] + x, body[3] + y)
    access = [transform_box(box, rot) for box in access_rectangles(width, height, platform, device)]
    protect = [transform_box(box, rot) for box in device.get("protect_boxes", [])]
    return body, street, access, protect


def protection_ring(body, street):
    x0, y0, x1, y1 = body
    a, b, c, d = street
    return [rect for rect in ((a, b, x0, d), (x1, b, c, d), (x0, b, x1, y0), (x0, y1, x1, d))
            if rect[0] < rect[2] and rect[1] < rect[3]]
