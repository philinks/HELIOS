"""Normalize fill settings while the geometry implementation remains optional."""

from .model import ValidationError, number, object_value

DEFAULT_FILL = dict(enabled=False, pattern="horizontal", width_um=5, pitch_um=100,
                    clearance_um=10, dash_um=200, duty=0.6, layer=None,
                    measure_layers=None, avoid_layers=None)
PATTERNS = ("horizontal", "vertical", "diagonal", "staggered")


def layer_pair(value, field):
    if (not isinstance(value, list) or len(value) != 2
            or any(type(item) is not int or not 0 <= item <= 65535 for item in value)):
        raise ValidationError("Expected a GDS layer/datatype pair.", code="FILL_INVALID", field=field)
    return value


def fill_spec(value):
    raw = object_value(value, "fill")
    result = {key: raw.get(key, default) for key, default in DEFAULT_FILL.items()}
    if type(result["enabled"]) is not bool or result["pattern"] not in PATTERNS:
        raise ValidationError("Expected a fill switch and a supported pattern.",
                              code="FILL_INVALID", field="fill.pattern")
    for key in ("width_um", "pitch_um", "clearance_um", "dash_um", "duty"):
        try:
            result[key] = number(result[key], "fill." + key)
        except ValidationError as error:
            raise ValidationError(str(error), code="FILL_INVALID", field="fill." + key) from error
    if not 0 < result["width_um"] < result["pitch_um"]:
        raise ValidationError("Fill width must be positive and less than pitch.",
                              code="FILL_INVALID", field="fill.width_um")
    if result["clearance_um"] < 0 or result["dash_um"] <= 0 or not 0 < result["duty"] < 1:
        raise ValidationError("Require nonnegative clearance, positive dash period and duty between 0 and 1.",
                              code="FILL_INVALID", field="fill")
    if result["layer"] is not None:
        result["layer"] = layer_pair(result["layer"], "fill.layer")
    for key in ("measure_layers", "avoid_layers"):
        values = result[key]
        if values is None:
            continue
        if not isinstance(values, list) or len(values) > 65536:
            raise ValidationError("Expected a list of selected GDS layers.", code="FILL_INVALID", field="fill." + key)
        result[key] = [list(pair) for pair in sorted({tuple(layer_pair(v, "fill." + key)) for v in values})]
    return result
