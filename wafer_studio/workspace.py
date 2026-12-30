"""Workspace isolation, atomic drafts and grouped export publication."""

from contextlib import contextmanager
from hashlib import sha256
from pathlib import Path
import re
from tempfile import NamedTemporaryFile, TemporaryDirectory, TemporaryFile, mkdtemp
from threading import RLock
from uuid import uuid4
import os
import time

from .arrange import arrange
from .artifacts import (ARTIFACTS, copy_verified, file_stamp, load_json, matches_artifact, open_regular,
                        parse_json, plain_path, preview_key, run_preview, stale_artifact, verify_export, write_export)
from .example_history import EXAMPLE_HISTORY
from .gds import mismatch
from .geometry import bound_sources, common_grid, evaluate, issue, source_size
from .model import ConflictError, ValidationError, blank_plan, digest, encode, source_hash, source_key, validate_plan
from .platforms import device_spec, freeze_devices
from .sources import MAX_GDS_BYTES, gds_files, input_path, is_link, read_source, safe_child, scan, source_bytes


# A Windows file viewer or indexer can briefly deny the atomic directory rename.
# Limit the wait, and retry only that operation after rechecking the whole export.
_EXPORT_PAUSES = (0.03, 0.06, 0.12, 0.20, 0.30, 0.40, 0.50)


def _busy_on_windows(error):
    # Open descendants can make a directory rename fail with ACCESS_DENIED
    # instead of SHARING_VIOLATION. Other platforms do not supply winerror.
    return getattr(error, "winerror", None) in (5, 32, 33, 1224)


def _check_stage(stage, original):
    plain_path(stage)
    if not os.path.samestat(stage.stat(), original):
        raise OSError("The export staging directory was replaced.")


def _discard_export(stage, original):
    # Clean up our private files only. A replacement, an unexpected file or a
    # sustained lock must not turn a failed export into a different error.
    for delay in (0, 0.05, 0.1, 0.2):
        if delay:
            time.sleep(delay)
        try:
            _check_stage(stage, original)
            for name in (*ARTIFACTS, "unfilled.gds"):
                (stage / name).unlink(missing_ok=True)
            stage.rmdir()
            return
        except OSError as error:
            if not _busy_on_windows(error):
                return


def atomic_bytes(path, data, *, before_replace=None):
    staged = None
    try:
        with NamedTemporaryFile(dir=path.parent, prefix=".staged-", delete=False) as stream:
            staged = Path(stream.name)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        if before_replace is not None:
            before_replace()
        os.replace(staged, path)
    finally:
        if staged is not None:
            staged.unlink(missing_ok=True)


@contextmanager
def file_lock(path):
    if is_link(path):
        raise ValidationError("Workspace lock cannot be a link.")
    with path.open("a+b") as stream:
        stream.seek(0)
        if os.name == "nt":
            import msvcrt

            try:
                msvcrt.locking(stream.fileno(), msvcrt.LK_LOCK, 1)
            except OSError as error:
                raise ConflictError("Workspace is busy. Retry when the current operation finishes.") from error
            try:
                yield
            finally:
                stream.seek(0)
                msvcrt.locking(stream.fileno(), msvcrt.LK_UNLCK, 1)
        else:
            import fcntl

            fcntl.flock(stream, fcntl.LOCK_EX)
            yield


def stale_plan():
    error = ConflictError("The saved plan changed. Reload it before continuing.")
    error.code = "STALE_PLAN"
    error.field = "base_sha256"
    error.hint = "Reload the current workspace and reapply your edits if needed."
    return error


def stale_preview():
    error = ConflictError("Preview is missing or stale. Preview the current plan before exporting.")
    error.code = "STALE_PREVIEW"
    error.field = "preview_sha256"
    error.hint = "Run Preview again for the current draft and inputs."
    return error


def require_sources(issues):
    if issues:
        first = issues[0]
        raise ValidationError(first["message"], code=first["code"], field=first["field"],
                              hint=first["hint"], issues=issues)


def source_bindings(plan):
    return {row["raw_source"] for row in (*plan["chips"], *plan["platform"]["devices"])}


def source_issue(raw, current, ids, field):
    if current is None:
        return issue("SOURCE_MISSING", ids, f"{raw}: The input GDS is missing or cannot be read safely.",
                     field, "Restore the exact GDS under the workspace input directory.")
    return issue("SOURCE_CHANGED", ids, f"{raw}: The input GDS changed.",
                 field, "Restore the exact input or reimport and bind a new placement.")


class Workspace:
    def __init__(self, directory, assets, *, expect_draft=False):
        absolute = Path(os.path.abspath(directory))
        if any(is_link(part) for part in (absolute, *absolute.parents) if part != Path(part.anchor)):
            raise ValidationError("Workspace cannot be reached through a symbolic link or junction.")
        self.root = absolute.resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.inputs = self.folder("inputs")
        self.exports = self.folder("exports")
        self.plan_path = safe_child(self.root, "plan.json")
        self.lock_path = safe_child(self.root, ".workspace.lock")
        self.assets = assets
        self.cache = {}
        self.guard = RLock()
        self.previews = {}
        self.deliveries = {}
        self.draft_seen = expect_draft

    def folder(self, name):
        result = safe_child(self.root, name)
        result.mkdir(exist_ok=True)
        return result

    @contextmanager
    def locked(self):
        with self.guard:
            plain_path(self.root)
            with file_lock(self.lock_path):
                yield

    def draft(self):
        hint = ("Preserve the existing plan.json for recovery. Restore a known-good snapshot to a new "
                "workspace, or put the exact draft back here and reload.")
        try:
            plain_path(self.plan_path)
            self.plan_path.lstat()
        except FileNotFoundError:
            if self.draft_seen:
                raise ValidationError("The previously saved draft is missing.", code="STALE_PLAN",
                                      field="plan.json", hint=hint) from None
            return validate_plan(blank_plan()), digest({"draft": None})
        except OSError as error:
            raise ValidationError("The saved plan cannot be opened safely.", code="STALE_PLAN",
                                  field="plan.json", hint=hint) from error
        self.draft_seen = True
        try:
            with open_regular(self.plan_path) as stream:
                data = stream.read()
            plan = validate_plan(parse_json(data))
        except (OSError, ValueError) as error:
            raise ValidationError("The saved plan cannot be read or validated.", code="STALE_PLAN",
                                  field="plan.json", hint=hint) from error
        return plan, sha256(data).hexdigest()

    def plan(self):
        return self.draft()[0]

    def require_draft(self, base):
        if self.draft()[1] != base:
            raise stale_plan()

    def save_draft(self, plan, base, sources):
        data = encode(plan) + b"\n"

        def check():
            self.require_inputs(sources)
            self.require_draft(base)

        try:
            atomic_bytes(self.plan_path, data, before_replace=check)
        except OSError as error:
            raise ValidationError("The draft could not be written.", code="SERVER_ERROR", field="plan.json",
                                  hint="Check workspace storage and permissions, then retry the save.") from error
        self.draft_seen = True
        return sha256(data).hexdigest()

    def example_rows(self, *, silicon=False, mpw=False):
        root = self.assets / "examples"
        catalog = (root / "mpw" if mpw else root / "silicon" if silicon else root) / "catalog.json"
        if not catalog.is_file():
            return {}
        try:
            rows = {}
            names = set()
            for row in load_json(catalog)["devices"]:
                raw = source_key(row["raw_source"])
                key = source_hash(row["source_sha256"])
                if raw.casefold() in names:
                    raise ValueError("Duplicate installation path.")
                names.add(raw.casefold())
                rows[raw, key] = row
            return rows
        except (ValueError, TypeError, OSError, KeyError) as error:
            raise ValidationError("The example catalog could not be read.", field="examples",
                                  hint="Use an intact installation and retry.") from error

    def input_inventory(self):
        try:
            plain_path(self.inputs)
        except OSError:
            require_sources([source_issue("inputs", None, [], "inputs")])
        if not self.inputs.is_dir():
            require_sources([source_issue("inputs", None, [], "inputs")])
        return {raw: file_stamp((self.inputs / raw).lstat()) for raw in gds_files(self.inputs)}

    def catalog(self):
        try:
            before = self.input_inventory()
            descriptions = self.example_rows() | self.example_rows(silicon=True) | self.example_rows(mpw=True)
            rows, issues = scan(self.inputs, self.cache)
            after = self.input_inventory()
        except FileNotFoundError:
            require_sources([source_issue("inputs", None, [], "inputs")])
        if before != after:
            changed = sorted(raw for raw in before.keys() | after.keys() if before.get(raw) != after.get(raw))
            require_sources([source_issue(raw, after.get(raw), [raw], "inputs") for raw in changed])
        for row in rows:
            key = row["raw_source"], row["source_sha256"]
            metadata = EXAMPLE_HISTORY.get(key, descriptions.get(key, {}))
            row.update(device_spec(row | metadata))
            for name in ("name", "name_en", "name_zh"):
                if isinstance(metadata.get(name), str) and metadata[name].isprintable():
                    row[name] = metadata[name][:160]
        return rows, issues

    def init(self):
        plan, base = self.draft()
        catalog, issues = self.catalog()
        self.require_draft(base)
        from . import PRODUCT_NAME, __version__, build_time

        return dict(catalog=catalog, plan=plan, base_sha256=base, issues=issues,
                    product_name=PRODUCT_NAME, version=__version__, build_time=build_time())

    def input_signature(self, raw):
        try:
            path = input_path(self.inputs, raw)
            with open_regular(path) as stream:
                info = os.fstat(stream.fileno())
                if info.st_size > MAX_GDS_BYTES:
                    return None, file_stamp(info)
                checksum = sha256()
                remaining = info.st_size
                while remaining and (chunk := stream.read(min(remaining, 1024 * 1024))):
                    checksum.update(chunk)
                    remaining -= len(chunk)
                if remaining or stream.read(1):
                    return None, file_stamp(info)
                return checksum.hexdigest(), None
        except (OSError, ValidationError):
            return None, None

    def require_inputs(self, initial):
        issues = []
        for raw, expected in initial.items():
            current = self.input_signature(raw)
            if current != expected:
                issues.append(source_issue(raw, current[0] or current[1], [raw], "chips"))
        require_sources(issues)

    def require_live_sources(self, plan, signatures=None):
        if signatures is None:
            signatures = {raw: self.input_signature(raw) for raw in sorted(source_bindings(plan))}
        issues = []
        for rows, field in ((plan["chips"], "chips"), (plan["platform"]["devices"], "platform.devices")):
            affected = {}
            for row in rows:
                raw = row["raw_source"]
                current, _ = signatures[raw]
                if current != row["source_sha256"]:
                    affected.setdefault(raw, []).append(row.get("id", raw))
            issues.extend(source_issue(raw, signatures[raw][0], ids, field) for raw, ids in affected.items())
        require_sources(issues)

    def import_files(self, entries):
        if is_link(self.inputs):
            raise ValidationError("The input directory cannot be a link.")
        paths = {}
        data_to_write = []
        for raw, data in entries:
            raw = source_key(raw)
            path = input_path(self.inputs, raw)
            normalized = raw.casefold()
            if normalized in paths or path.exists():
                raise ConflictError(f"Input filename already exists: {raw}. Rename the file and try again.")
            paths[normalized] = path
            try:
                read_source(data)
            except ValidationError as error:
                raise ValidationError(f"{raw}: {error}", field="files") from error
            data_to_write.append((path, data))
        created = []
        directories = []
        try:
            for path, data in data_to_write:
                parent = self.inputs
                for part in path.parent.relative_to(self.inputs).parts:
                    parent /= part
                    try:
                        parent.mkdir()
                        directories.append(parent)
                    except FileExistsError:
                        if is_link(parent) or not parent.is_dir():
                            raise
                with path.open("xb") as stream:
                    created.append(path)
                    stream.write(data)
                    stream.flush()
                    os.fsync(stream.fileno())
        except BaseException as error:
            try:
                for path in reversed(created):
                    path.unlink(missing_ok=True)
                for directory in reversed(directories):
                    try:
                        directory.rmdir()
                    except FileNotFoundError:
                        pass
            except OSError as cleanup:
                raise ValidationError("Could not finish rolling back the input import.", code="SERVER_ERROR",
                                      field="files",
                                      hint="Check directory permissions and inspect this workspace before retrying.") from cleanup
            if isinstance(error, OSError):
                raise ValidationError("Input import could not be written.", code="SERVER_ERROR", field="files",
                                      hint="Check workspace storage and permissions, then retry.") from error
            raise

    def demo_entries(self, *, silicon=False, mpw=False):
        root = self.assets / "examples"
        release = (root / "mpw" if mpw else root / "silicon" if silicon else root) / "gds"
        rows = self.example_rows(silicon=silicon, mpw=mpw)
        hint = "Use an intact installation and retry."
        if not release.is_dir() or not rows:
            raise ValidationError("The example GDS catalog is unavailable.", field="examples", hint=hint)
        try:
            plain_path(release)
            release = release.resolve()
        except OSError as error:
            raise ValidationError("The example GDS directory cannot be opened safely.", field="examples",
                                  hint=hint) from error
        entries = []
        for raw, key in rows:
            try:
                data = source_bytes(input_path(release, raw))
            except (OSError, ValidationError) as error:
                raise ValidationError(f"Could not read the installed example {raw}.", field="examples",
                                      hint=hint) from error
            if sha256(data).hexdigest() != key:
                raise ValidationError(f"Example hash mismatch for {raw}.", field="examples", hint=hint)
            try:
                existing = input_path(self.inputs, raw)
            except ValidationError as error:
                raise self.example_conflict(raw) from error
            if existing.exists():
                if self.input_signature(raw)[0] != key:
                    raise self.example_conflict(raw)
                continue
            entries.append((raw, data))
        return entries

    @staticmethod
    def example_conflict(raw):
        error = ConflictError(f"The example {raw} conflicts with an input already in this workspace.")
        error.code = "SOURCE_CHANGED"
        error.field = "inputs"
        error.hint = ("Open a separate new workspace to load the current examples. "
                      "Keep the existing input for its draft.")
        return error

    def demo_inputs(self, *, silicon=False, mpw=False):
        self.import_files(self.demo_entries(silicon=silicon, mpw=mpw))

    def evaluate(self, plan, catalog):
        bindings = {}
        for chip in plan["chips"]:
            bindings.setdefault(chip["raw_source"], set()).add(chip["source_sha256"])
        freeze_devices(plan, [row for row in catalog if bindings.get(row["raw_source"]) == {row["source_sha256"]}])
        sources, issues = bound_sources(plan, self.inputs)
        return evaluate(plan, sources, issues, catalog)

    def action(self, action, payload):
        _, base = self.draft()
        if payload.get("base_sha256") != base:
            raise stale_plan()
        plan = validate_plan(payload.get("plan"))
        initial_sources = {}
        if action in ("save", "preview", "export"):
            initial_sources = {raw: self.input_signature(raw) for raw in sorted(source_bindings(plan))}
        catalog, _ = self.catalog()
        if action == "arrange":
            if plan.get("groups") and payload.get("confirm_rebuild_groups") is not True:
                raise ValidationError("Auto Arrange will rebuild the layout and remove existing groups.",
                                      code="GROUP_REBUILD_REQUIRED", field="confirm_rebuild_groups")
            plan.pop("groups", None)
            if plan["chips"]:
                self.require_live_sources(plan)
            mode = payload.get("mode")
            if mode not in ("once", "fill", "balanced"):
                raise ValidationError("Expected arrangement mode once, fill or balanced.", field="mode")
            freeze_devices(plan, catalog, all_sources=True)
            rows = plan["platform"]["devices"]
            active = {(row["raw_source"], row["source_sha256"]) for row in catalog}
            bindings = {row["raw_source"]: row["source_sha256"] for row in rows}
            if any(bindings.get(raw) != key for raw, key in active):
                raise ValidationError("One or more platform overrides use an older GDS revision.",
                                      code="SOURCE_CHANGED", field="platform.devices",
                                      hint="Rebind or remove the obsolete device override.")
            source_plan = dict(plan, chips=[])
            sources, source_issues = bound_sources(source_plan, self.inputs)
            if source_issues:
                source_issue = source_issues[0]
                raise ValidationError(source_issue["message"], code=source_issue["code"], field=source_issue["field"],
                                      hint=source_issue["hint"], issues=source_issues)
            dbu = common_grid(sources, plan["wafer"]["diameter_mm"])
            plan = validate_plan(arrange(plan, {key: sources[key] for key in sorted(active)}, dbu, mode))
        evaluation = self.evaluate(plan, catalog)
        response = evaluation.reply(plan, base)
        if action == "save":
            response["base_sha256"] = self.save_draft(plan, base, initial_sources)
        elif action in ("preview", "export"):
            self.require_live_sources(plan, initial_sources)
            evaluation.require_valid()
            revision = base, tuple(initial_sources.items())
            if action == "preview":
                computed = run_preview(plan, evaluation, self.exports)
                sha = computed["preview_sha256"]
                self.require_inputs(initial_sources)
                self.require_draft(base)
                if sha not in self.previews and len(self.previews) >= 16:
                    self.previews.pop(next(iter(self.previews)))
                self.previews[sha] = revision
                response.update(computed)
            else:
                sha = payload.get("preview_sha256")
                self.require_preview(plan, sha, revision)
                response.update(self.publish(plan, evaluation, sha, base, initial_sources))
        return response

    def require_preview(self, plan, sha, revision):
        if sha != preview_key(plan) or self.previews.get(sha) != revision:
            raise stale_preview()

    def publish(self, plan, evaluation, preview_sha256, base, sources):
        stage = original = None
        export_id = uuid4().hex
        try:
            plain_path(self.exports)
            stage = Path(mkdtemp(prefix=".export-", dir=self.exports))
            original = stage.stat()
            result, delivery = write_export(plan, evaluation, stage, preview_sha256)
            for artifact in delivery.artifacts:
                with open_regular(stage / artifact.name, "r+b") as stream:
                    os.fsync(stream.fileno())
            destination = self.exports / export_id
            revision = base, tuple(sources.items())
            pauses = iter(_EXPORT_PAUSES)
            deadline = None
            while True:
                _check_stage(stage, original)
                if ({entry.name for entry in stage.iterdir()} != set(ARTIFACTS)
                        or not all(matches_artifact(stage / item.name, item) for item in delivery.artifacts)):
                    raise mismatch("The staged export changed before publication.")
                self.require_inputs(sources)
                self.require_draft(base)
                self.require_preview(plan, preview_sha256, revision)
                _check_stage(stage, original)
                if destination.exists() or is_link(destination):
                    raise OSError("The export ID already exists.")
                try:
                    stage.rename(destination)
                except OSError as error:
                    pause = next(pauses, None)
                    if pause is None or not _busy_on_windows(error):
                        raise
                    now = time.monotonic()
                    if deadline is None:
                        deadline = now + 2.0
                    if now + pause > deadline:
                        raise
                    time.sleep(pause)
                else:
                    stage = None
                    break
        except OSError as error:
            raise ValidationError("The export could not be published.", code="SERVER_ERROR", field="exports",
                                  hint="Check workspace storage and permissions, then retry the export.") from error
        finally:
            if stage is not None and original is not None:
                _discard_export(stage, original)
        self.deliveries = {export_id: delivery}
        result["artifacts"] = [
            dict(name=name, url=f"/api/download/{export_id}/{name}") for name in ARTIFACTS
        ]
        return result

    def delivery_record(self, export_id, name):
        if not isinstance(export_id, str) or not re.fullmatch(r"[a-f0-9]{32}", export_id):
            raise stale_artifact("The export ID is invalid.", "export_id")
        if export_id not in self.deliveries:
            raise stale_artifact("The export is no longer current in this workspace.", "export_id")
        if name not in ARTIFACTS:
            raise stale_artifact("The requested file is outside the four-piece export.")
        return self.deliveries[export_id]

    @contextmanager
    def checked_artifact(self, export_id, name):
        """Verify all four pinned files before providing a private, bounded copy of one."""
        record = self.delivery_record(export_id, name)
        original = self.exports / export_id
        try:
            plain_path(original)
            if not original.is_dir():
                raise stale_artifact("The current export directory is missing.", "export_id")
        except OSError as error:
            raise stale_artifact("The current export directory cannot be opened safely.", "export_id") from error
        with TemporaryDirectory(prefix=".delivery-", dir=self.exports) as directory:
            snapshot = Path(directory)
            # The verifier needs named paths. Serve the selected bytes through
            # an already-open, automatically removed temporary file.
            with TemporaryFile(dir=snapshot) as stream:
                for item in record.artifacts:
                    try:
                        copy_verified(original / item.name, snapshot / item.name, item,
                                      delivery_stream=stream if item.name == name else None)
                    except OSError as error:
                        raise stale_artifact(f"The current {item.name} could not be copied safely.") from error
                verified = verify_export(snapshot / "manifest.json", include_plan=True)
                if verified["manifest_sha256"] != record.manifest_sha256:
                    raise mismatch("The manifest does not match the verified delivery record.")
                self.require_live_sources(verified["plan"])
                self.delivery_record(export_id, name)
                artifact = next(item for item in record.artifacts if item.name == name)
                stream.seek(0)
                yield original / name, stream, artifact

    def snapshot(self, payload):
        self.require_draft(payload.get("base_sha256"))
        plan = validate_plan(payload.get("plan"))
        catalog, _ = self.catalog()
        evaluation = self.evaluate(plan, catalog)
        evaluation.require_valid()
        # User labels can contain local paths. The extension receives geometry
        # and stable references without catalog paths or unrestricted names.
        def reference(value):
            if value is None or re.fullmatch(r"[A-Za-z0-9_-]+", value):
                return value
            return "ref-" + digest(value)

        chips = []
        for item in evaluation.placements:
            chip = item.chip
            w, h = source_size(item.source)
            if chip["rot"] % 2:
                w, h = h, w
            chips.append(dict(id=reference(chip["id"]), x=item.xy[0], y=item.xy[1], w=w, h=h, rot=chip["rot"],
                              col_id=reference(chip["col_id"])))
        columns = [dict(row, id=reference(row["id"]), name=str(index))
                   for index, row in enumerate(plan["col_boxes"], 1)]
        return dict(schema_version=1, wafer=plan["wafer"], chips=chips, col_boxes=columns, stats=evaluation.stats)
