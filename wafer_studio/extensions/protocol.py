"""Versioned module envelopes and bounded JSON exchange."""

import json
from math import isfinite
import re

API_VERSION = 1
MAX_INPUT_BYTES = 32 * 1024 * 1024
MAX_OUTPUT_BYTES = 128 * 1024
MAX_ROWS = 512
IDENTIFIER = re.compile(r"[a-z][a-z0-9_]{0,63}")
REFERENCE = re.compile(r"[A-Za-z0-9_-]{1,160}")


class ModuleError(Exception):
    def __init__(self, code, message, hint):
        super().__init__(message)
        self.details = dict(code=code, message=message, hint=hint)


def envelope(*, modules=None, result=None, error=None):
    return dict(ok=error is None, api_version=API_VERSION, modules=modules or [],
                result=result, error=error.details if error else None)


def finite_number(value):
    return type(value) is int and value.bit_length() <= 53 or type(value) is float and isfinite(value)


def display_text(value, limit):
    return isinstance(value, str) and 0 < len(value) <= limit and all(char.isprintable() for char in value)


def labels_valid(value):
    return type(value) is dict and value.keys() == {"en", "zh"} and all(
        display_text(label, 120) for label in value.values()
    )


def encode(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")


def json_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("Duplicate JSON key")
        result[key] = value
    return result


def reject_constant(value):
    raise ValueError("Expected finite JSON numbers")


def read_json(path, limit=MAX_INPUT_BYTES):
    with path.open("rb") as stream:
        raw = stream.read(limit + 1)
    if len(raw) > limit:
        raise ValueError("JSON exceeds size limit")
    return json.loads(raw.decode("utf-8-sig"), object_pairs_hook=json_object, parse_constant=reject_constant)


def validate_output(result):
    def invalid():
        return ModuleError("MODULE_OUTPUT_INVALID", "A module returned an invalid diagnostic result.",
                           "Return unique, bilingual rows with scalar JSON values and a text or null unit.")

    if type(result) is not dict or result.keys() != {"rows"} or type(result["rows"]) is not list:
        raise invalid()
    rows = result["rows"]
    if len(rows) > MAX_ROWS:
        raise ModuleError("MODULE_OUTPUT_TOO_LARGE", "A module exceeded the diagnostic row limit.",
                          "Aggregate rows before returning the result.")
    keys = set()
    for row in rows:
        if type(row) is not dict or row.keys() != {"key", "labels", "value", "unit"}:
            raise invalid()
        key, value, unit = row["key"], row["value"], row["unit"]
        if (not display_text(key, 120) or key in keys or not labels_valid(row["labels"])
                or not (value is None or type(value) is bool or finite_number(value) or display_text(value, 240))
                or not (unit is None or display_text(unit, 24))):
            raise invalid()
        keys.add(key)
    if len(encode(result)) > MAX_OUTPUT_BYTES:
        raise ModuleError("MODULE_OUTPUT_TOO_LARGE", "A module exceeded the diagnostic byte limit.",
                          "Return fewer or shorter diagnostic rows.")
    return result
