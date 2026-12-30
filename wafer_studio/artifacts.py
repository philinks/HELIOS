"""Use one export pipeline for preview, publication and standalone verification."""

from contextlib import contextmanager
import csv
from dataclasses import dataclass
from hashlib import file_digest, sha256
import importlib
import io
import json
import math
import os
from pathlib import Path
import re
import stat
from tempfile import TemporaryDirectory

from . import __version__
from .gds import assemble, inspect_gds, mismatch
from .model import ValidationError, digest, encode, file_hash, validate_plan, radius
from .sources import is_link

ARTIFACTS = ("wafer.gds", "layout.wafer.json", "placements.csv", "manifest.json")
CSV_FIELDS = ("id", "raw_source", "source_sha256", "x", "y", "rot", "col_id", "cell")


def unique_fields(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError(f"Duplicate JSON field: {key}.")
        result[key] = value
    return result


def parse_json(data):
    return json.loads(data.decode("utf-8-sig"), object_pairs_hook=unique_fields)


def load_json(path):
    return parse_json(path.read_bytes())


@dataclass(frozen=True)
class Artifact:
    name: str
    size: int
    sha256: str


@dataclass(frozen=True)
class Delivery:
    manifest_sha256: str
    artifacts: tuple[Artifact, ...]


def stale_artifact(message, field="name"):
    return ValidationError(message, code="STALE_ARTIFACT", field=field,
                           hint="Use the current workspace's verified export or export the plan again.")


def plain_path(path):
    if any(is_link(part) for part in (path, *path.parents)):
        raise OSError("A path component is a link.")


def file_stamp(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


@contextmanager
def open_regular(path, mode="rb"):
    """Reject links, nonregular files and changes to the opened path during a check."""
    plain_path(path)
    before = path.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1:
        raise OSError("Expected a regular, independently stored file.")
    with path.open(mode) as stream:
        opened = os.fstat(stream.fileno())
        # Windows fstat and lstat can report different creation times for one file.
        if opened.st_nlink != 1 or file_stamp(before)[:4] != file_stamp(opened)[:4]:
            raise OSError("File changed while it was being opened.")
        yield stream
        plain_path(path)
        after = path.lstat()
        if after.st_nlink != 1 or file_stamp(before) != file_stamp(after):
            raise OSError("File changed while it was being read.")


def copy_verified(source, target, artifact, *, delivery_stream=None):
    """Copy up to the recorded length and authenticate the exact bytes copied."""
    checksum = sha256()
    remaining = artifact.size
    with open_regular(source) as stream, target.open("xb") as output:
        if os.fstat(stream.fileno()).st_size != remaining:
            raise stale_artifact(f"The current {artifact.name} has a different length.")
        while remaining and (chunk := stream.read(min(remaining, 1024 * 1024))):
            checksum.update(chunk)
            output.write(chunk)
            if delivery_stream is not None:
                delivery_stream.write(chunk)
            remaining -= len(chunk)
        if remaining or stream.read(1) or checksum.hexdigest() != artifact.sha256:
            raise stale_artifact(f"The current {artifact.name} does not match the export record.")


def matches_artifact(path, artifact):
    with open_regular(path) as stream:
        return (os.fstat(stream.fileno()).st_size == artifact.size
                and file_digest(stream, "sha256").hexdigest() == artifact.sha256)


def write_json(path, value):
    path.write_bytes(encode(value) + b"\n")


def preview_key(plan):
    return digest(dict(engine_version=__version__, plan=plan))


def optional_module(name):
    module_name = f"wafer_studio.{name}"
    try:
        return importlib.import_module(module_name)
    except ModuleNotFoundError as error:
        if error.name != module_name:
            raise
        return None


def coverage_equal(expected, current):
    if type(expected) in (int, float) and type(current) in (int, float):
        return math.isclose(expected, current, rel_tol=1e-11, abs_tol=1e-8)
    if type(expected) is not type(current):
        return False
    if isinstance(expected, dict):
        return expected.keys() == current.keys() and all(coverage_equal(value, current[key])
                                                         for key, value in expected.items())
    if isinstance(expected, list):
        return len(expected) == len(current) and all(coverage_equal(a, b) for a, b in zip(expected, current))
    return expected == current


def fill_call(module, name, *args, **kwargs):
    try:
        return getattr(module, name)(*args, **kwargs)
    except module.FillError as error:
        raise ValidationError(str(getattr(error, "message", error)), code=error.code, field=error.field,
                              hint="Review the fill parameters, layer selection and protected geometry.") from error


def build_gds(plan, evaluation, directory):
    evaluation.require_valid()
    raw = directory / "unfilled.gds"
    target = directory / "wafer.gds"
    metadata = assemble(plan, evaluation, raw)
    metadata["physical_radius_um"] = plan["wafer"]["diameter_mm"] * 500
    module = optional_module("fill")
    if module is None or not hasattr(module, "process"):
        module = None
        if plan["fill"]["enabled"] or plan["fill"]["measure_layers"] is not None:
            raise ValidationError("The fill module is unavailable.", code="FILL_INVALID", field="fill.enabled",
                                  hint="Install the fill module or disable its settings.")
    if module is not None and plan["fill"]["enabled"]:
        computed = fill_call(module, "process", raw, target, plan=plan, context=metadata["context"])
        raw.unlink()
    else:
        # With no fill the assembled GDS is already the final file. Pin its
        # bytes instead of copying it and repeating the same tiled layer union.
        with open_regular(raw) as stream:
            assembled = file_digest(stream, "sha256").digest()
        raw.replace(target)
        computed = dict(coverage=None, fill_layer=None, fill_preview=[], fill_preview_truncated=False)
    metadata["fill_layer"] = computed["fill_layer"]
    metadata["coverage"] = computed["coverage"]
    readback = inspect_gds(target, metadata, plan, evaluation.stats)
    if not plan["fill"]["enabled"]:
        with open_regular(target) as stream:
            if file_digest(stream, "sha256").digest() != assembled:
                raise mismatch("The unfilled GDS changed during readback.")
            if module is not None:
                # Always measure the actual output. Export verification reads
                # and recomputes it again, independently of this preview.
                result = fill_call(module, "inspect_gds", target, plan=plan,
                                   context=metadata["context"], fill_layer=None)
                if not isinstance(result.get("coverage"), dict) or result.get("fill_layer") is not None:
                    raise mismatch("Expected original-layer coverage without a fill layer.")
                metadata["coverage"] = computed["coverage"] = result["coverage"]
    elif module is not None:
        compare_fill(module, target, plan, metadata)
    readback["coverage_checked"] = module is not None
    return metadata, readback, computed


def compare_fill(module, path, plan, metadata):
    inspected = fill_call(module, "inspect_gds", path, plan=plan, context=metadata["context"],
                          fill_layer=metadata["fill_layer"])
    actual = inspected["coverage"] if "coverage" in inspected else inspected
    if not coverage_equal(metadata["coverage"], actual):
        raise mismatch("Coverage calculated before writing differs from the GDS readback.")


def run_preview(plan, evaluation, stage_root):
    with TemporaryDirectory(prefix=".preview-", dir=stage_root) as directory:
        _, readback, computed = build_gds(plan, evaluation, Path(directory))
    return computed | {"preview_sha256": preview_key(plan), "readback": readback}


def csv_content(rows):
    payload = io.StringIO(newline="")
    writer = csv.DictWriter(payload, fieldnames=CSV_FIELDS, extrasaction="ignore")
    writer.writeheader()
    mapped = {key: {} for key in ("id", "raw_source", "col_id")}
    for row in rows:
        safe = dict(row)
        for key, seen in mapped.items():
            value = safe[key]
            if isinstance(value, str) and value.startswith(("=", "+", "-", "@")):
                safe[key] = "'" + value
            if seen.setdefault(safe[key], value) != value:
                raise ValidationError(f"CSV protection makes distinct {key} values ambiguous.",
                                      code="READBACK_MISMATCH", field="placements.csv",
                                      hint="Rename the colliding values, then preview and export again.")
        writer.writerow(safe)
    return payload.getvalue().encode("utf-8")


def write_export(plan, evaluation, directory, preview_sha256):
    expected = preview_key(plan)
    if preview_sha256 != expected:
        raise ValidationError("Preview is missing or stale.", code="STALE_PREVIEW", field="preview_sha256",
                              hint="Run Preview again for the current plan and inputs.")
    metadata, readback, computed = build_gds(plan, evaluation, directory)
    write_json(directory / "layout.wafer.json", plan)
    (directory / "placements.csv").write_bytes(csv_content(metadata["placements"]))
    manifest = dict(format="wafer-studio.export/1", engine_version=__version__, plan_sha256=digest(plan),
                    preview_sha256=expected, wafer=plan["wafer"], platform=plan["platform"], fill=plan["fill"],
                    strategy=plan["strategy"], mask_title=plan["mask_title"], styles=plan["styles"],
                    stats=evaluation.stats, readback=readback, **metadata)
    for key in ("groups", "write_title_to_gds", "column_spacing_layers"):
        if key in plan:
            manifest[key] = plan[key]
    manifest["artifacts"] = {name: file_hash(directory / name) for name in ARTIFACTS[:-1]}
    manifest["manifest_sha256"] = digest(manifest)
    manifest_bytes = encode(manifest) + b"\n"
    manifest_path = directory / "manifest.json"
    manifest_path.write_bytes(manifest_bytes)
    hashes = manifest["artifacts"] | {"manifest.json": sha256(manifest_bytes).hexdigest()}
    delivery = Delivery(manifest["manifest_sha256"], tuple(
        Artifact(name, (directory / name).stat().st_size, hashes[name]) for name in ARTIFACTS
    ))
    verified = verify_export(manifest_path)
    if (verified["manifest_sha256"] != delivery.manifest_sha256
            or not all(matches_artifact(directory / item.name, item) for item in delivery.artifacts)):
        raise mismatch("Export files changed during verification.")
    return dict(coverage=computed["coverage"], fill_layer=computed["fill_layer"], readback=readback), delivery


def verify_export(manifest_path, *, include_plan=False):
    try:
        result, plan = _verify_export(manifest_path)
        if include_plan:
            result["plan"] = plan
        return result
    except (OSError, KeyError, TypeError, ValueError, AttributeError, OverflowError, RuntimeError) as error:
        if isinstance(error, ValidationError) and error.code == "READBACK_MISMATCH":
            raise
        raise mismatch("Export is incomplete, malformed or does not match the manifest.") from error


def _verify_export(manifest_path):
    root = manifest_path.parent
    with open_regular(manifest_path) as stream:
        manifest = parse_json(stream.read())
    claimed_hash = manifest.pop("manifest_sha256", None)
    if manifest.get("format") != "wafer-studio.export/1" or digest(manifest) != claimed_hash:
        raise mismatch("Manifest schema or digest did not match.")
    if set(manifest["artifacts"]) != set(ARTIFACTS[:-1]):
        raise mismatch("Unexpected artifact list.")
    for name, sha in manifest["artifacts"].items():
        path = root / name
        with open_regular(path) as stream:
            if file_digest(stream, "sha256").hexdigest() != sha:
                raise mismatch(f"Artifact hash differs for {name}.")
    raw_plan = load_json(root / "layout.wafer.json")
    plan = validate_plan(raw_plan)
    version = manifest["engine_version"]
    version_pattern = r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?"
    if not isinstance(version, str) or not re.fullmatch(version_pattern, version):
        raise mismatch("Manifest engine version is invalid.")
    optional_fields = ("groups", "write_title_to_gds", "column_spacing_layers")
    legacy = (version == "0.1.0" and "column_spacing" not in manifest["readback"]
              and not any(field in raw_plan or field in manifest for field in optional_fields))
    shared_fields = ("strategy", "mask_title", "styles")
    if (not legacy and (plan != raw_plan or any(field not in raw_plan or field not in manifest
                                                for field in shared_fields))):
        raise mismatch("The export is missing fields from the current plan contract.")
    key = digest(dict(engine_version=version, plan=plan))
    if (digest(plan) != manifest["plan_sha256"] or key != manifest["preview_sha256"]
            or any(encode(plan[field]) != encode(manifest[field]) for field in ("wafer", "platform", "fill"))
            or any(encode(plan[field]) != encode(manifest.get(field, plan[field])) for field in shared_fields)):
        raise mismatch("Plan and preview identities do not match the manifest.")
    for field in optional_fields:
        if ((field in manifest) != (field in plan)
                or encode(manifest.get(field)) != encode(plan.get(field))):
            raise mismatch(f"The manifest {field} differs from the plan.")
    rows = manifest["placements"]
    stats = manifest["stats"]
    if (any(type(stats.get(key)) is not int or stats[key] < 0 for key in ("placed", "unplaced"))
            or len(plan["chips"]) != len(rows) or len(rows) != stats["placed"]):
        raise mismatch("Plan and manifest placement counts differ.")
    for requested, written in zip(plan["chips"], rows):
        if any(written.get(k) != value for k, value in requested.items() if k not in ("x", "y")):
            raise mismatch("Plan and manifest placement identifiers differ.")
        if max(abs(written[axis] - requested[axis]) for axis in ("x", "y")) > manifest["context"]["dbu_um"] / 2 + 1e-8:
            raise mismatch("A recorded centre differs by more than half an output DBU.")
    identities = [(row["raw_source"], row["source_sha256"]) for row in manifest["inputs"]]
    if len(identities) != len(set(identities)) or set(identities) != {
        (row["raw_source"], row["source_sha256"]) for row in rows
    }:
        raise mismatch("Manifest input and placement identities differ.")
    if (root / "placements.csv").read_bytes() != csv_content(rows):
        raise mismatch("CSV does not agree with manifest placements.")
    if (not math.isclose(manifest["context"]["safe_radius_um"], radius(plan["wafer"]), abs_tol=1e-9)
            or manifest["physical_radius_um"] != plan["wafer"]["diameter_mm"] * 500):
        raise mismatch("Manifest wafer radii do not match the plan.")
    fill_layer = manifest["fill_layer"]
    if (plan["fill"]["enabled"] != (fill_layer is not None)
            or (plan["fill"]["layer"] is not None and fill_layer is not None
                and plan["fill"]["layer"] != fill_layer)
            or (manifest["coverage"] is None and (fill_layer is not None or plan["fill"]["measure_layers"] is not None))):
        raise mismatch("The requested fill and measurement settings differ from the recorded result.")
    readback = inspect_gds(root / "wafer.gds", manifest, plan, stats, report_spacing=not legacy)
    if manifest["coverage"] is not None:
        module = optional_module("fill")
        if module is None:
            raise mismatch("Install the fill module to recheck the recorded coverage.")
        compare_fill(module, root / "wafer.gds", plan, manifest)
        readback["coverage_checked"] = True
    else:
        readback["coverage_checked"] = False
    if not coverage_equal(readback, manifest["readback"]):
        raise mismatch("Current readback differs from the recorded result.")
    return dict(readback, manifest_sha256=claimed_hash), plan
