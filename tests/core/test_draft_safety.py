"""External changes and storage failures at the workspace commit boundaries."""

from copy import deepcopy
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from test_core import chip, fixture
from wafer_studio import workspace
from wafer_studio.artifacts import ARTIFACTS, verify_export
from wafer_studio.model import ConflictError, ValidationError, encode


class DraftSafetyTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(dir=os.environ.get("WAFER_STUDIO_TEST_ROOT"))
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.ws = workspace.Workspace(self.root / "workspace", self.root)
        self.raw = self.ws.inputs / "die.gds"
        self.input_bytes = fixture(self.raw)
        self.alternate = fixture(self.root / "different.gds", width=1200003)
        state = self.ws.init()
        self.blank = deepcopy(state["plan"])
        plan = state["plan"]
        plan["chips"] = [chip(state["catalog"][0])]
        self.request = dict(plan=plan, base_sha256=state["base_sha256"])

    def action(self, name, request=None):
        with self.ws.locked():
            return self.ws.action(name, self.request if request is None else request)

    def assert_diagnostic(self, code, callback, field=None):
        with self.assertRaises((ConflictError, ValidationError)) as caught:
            callback()
        error = caught.exception
        self.assertEqual(error.code, code)
        self.assertTrue(error.field and error.hint)
        if field:
            self.assertEqual(error.field, field)
        return error

    def preview_request(self):
        preview = self.action("preview")
        return self.request | {"preview_sha256": preview["preview_sha256"]}

    def export(self, request):
        self.action("export", request)
        return self.ws.exports / next(iter(self.ws.deliveries))

    def test_old_base_and_missing_known_draft_then_recovery(self):
        saved = self.action("save")
        data = self.ws.plan_path.read_bytes()
        self.assert_diagnostic("STALE_PLAN", lambda: self.action("save"), "base_sha256")
        self.ws.plan_path.unlink()
        updated = self.request | {"base_sha256": saved["base_sha256"]}
        self.assert_diagnostic("STALE_PLAN", lambda: self.action("save", updated), "plan.json")
        self.assertFalse(self.ws.plan_path.exists())
        with self.assertRaises(ValidationError):
            self.ws.init()
        restarted = workspace.Workspace(self.ws.root, self.root)
        with restarted.locked():
            self.assert_diagnostic("STALE_PLAN", lambda: restarted.action("save", updated))
        self.ws.plan_path.write_bytes(data)
        self.assertEqual(self.action("save", updated)["base_sha256"], saved["base_sha256"])

    def test_corruption_uses_recovery_hint_preserves_exact_bytes(self):
        broken = (b'{"schema_version":', b'\xff\x80', b'{"schema_version":1,"schema_version":1}',
                  b'{"schema_version":9}')
        for data in broken:
            with self.subTest(data=data):
                self.ws.plan_path.write_bytes(data)
                error = self.assert_diagnostic("STALE_PLAN", lambda: self.action("save"), "plan.json")
                self.assertIn("Preserve", error.hint)
                self.assertEqual(self.ws.plan_path.read_bytes(), data)

    def test_cli_restore_over_damaged_draft_gives_hint_and_preserves_both_files(self):
        damaged = b'{"schema_version":'
        self.ws.plan_path.write_bytes(damaged)
        snapshot = self.root / "recovery.json"
        healthy = encode(self.blank)
        snapshot.write_bytes(healthy)
        args = [sys.executable, "-E", "-s", "-B", "-X", "utf8", "-m", "wafer_studio", "restore", str(snapshot)]
        rejected = subprocess.run(args + ["--workspace", str(self.ws.root), "--replace"],
                                  capture_output=True, timeout=15)
        self.assertEqual(rejected.returncode, 1)
        self.assertIn(b'"code":"STALE_PLAN"', rejected.stderr)
        self.assertIn(b'Preserve the existing plan.json', rejected.stderr)
        self.assertEqual(self.ws.plan_path.read_bytes(), damaged)
        other = self.root / "healthy-workspace"
        restored = subprocess.run(args + ["--workspace", str(other)], capture_output=True, timeout=15)
        self.assertEqual(restored.returncode, 0, restored.stderr)
        self.assertEqual((other / "plan.json").read_bytes(), healthy + b"\n")
        self.assertEqual(snapshot.read_bytes(), healthy)

    def test_external_save_during_staged_write_keeps_external_bytes(self):
        saved = self.action("save")
        ext = encode(saved["plan"] | {"mask_title": "External edit"}) + b"\n"
        request = self.request | {"base_sha256": saved["base_sha256"]}
        real_fsync = os.fsync

        def external_edit(descriptor):
            real_fsync(descriptor)
            self.ws.plan_path.write_bytes(ext)

        with patch.object(workspace.os, "fsync", side_effect=external_edit):
            self.assert_diagnostic("STALE_PLAN", lambda: self.action("save", request))
        self.assertEqual(self.ws.plan_path.read_bytes(), ext)
        self.assertEqual(list(self.ws.root.glob(".staged-*")), [])
        self.assertEqual(self.raw.read_bytes(), self.input_bytes)

    def test_external_source_replacement_during_save_and_preview(self):
        real_fsync = os.fsync

        def replace_source(descriptor):
            real_fsync(descriptor)
            self.raw.write_bytes(self.alternate)

        with patch.object(workspace.os, "fsync", side_effect=replace_source):
            error = self.assert_diagnostic("SOURCE_CHANGED", lambda: self.action("save"))
        self.assertTrue(error.issues)
        self.assertFalse(self.ws.plan_path.exists())
        self.assertEqual(self.raw.read_bytes(), self.alternate)
        self.raw.write_bytes(self.input_bytes)
        real_preview = workspace.run_preview

        def late_preview(*args):
            result = real_preview(*args)
            self.raw.unlink()
            return result

        with patch.object(workspace, "run_preview", side_effect=late_preview):
            self.assert_diagnostic("SOURCE_MISSING", lambda: self.action("preview"))
        self.assertEqual(self.ws.previews, {})
        self.raw.write_bytes(self.input_bytes)
        request = self.preview_request()
        self.assertTrue(request["preview_sha256"])

    def test_rescan_discards_catalog_that_changed_during_scan(self):
        real_scan = workspace.scan

        def replace_after_scan(*args):
            result = real_scan(*args)
            self.raw.write_bytes(self.alternate)
            return result

        with patch.object(workspace, "scan", side_effect=replace_after_scan):
            self.assert_diagnostic("SOURCE_CHANGED", self.ws.init, "inputs")
        fresh = self.ws.init()
        self.assertNotEqual(fresh["catalog"][0]["source_sha256"], self.request["plan"]["chips"][0]["source_sha256"])
        self.assertEqual(self.raw.read_bytes(), self.alternate)

    def test_save_rolls_back_when_fsync_or_replace_fails(self):
        saved = self.action("save")
        before = self.ws.plan_path.read_bytes()
        request = dict(plan=saved["plan"] | {"mask_title": "After"}, base_sha256=saved["base_sha256"])
        for operation in ("fsync", "replace"):
            with self.subTest(operation=operation), patch.object(workspace.os, operation, side_effect=OSError("fault")):
                self.assert_diagnostic("SERVER_ERROR", lambda: self.action("save", request), "plan.json")
                self.assertEqual(self.ws.plan_path.read_bytes(), before)
                self.assertEqual(list(self.ws.root.glob(".staged-*")), [])
        self.assertEqual(self.action("save", request)["plan"]["mask_title"], "After")

    def test_export_revalidates_preview_sources_and_draft_after_readback(self):
        saved = self.action("save")
        original_draft = self.ws.plan_path.read_bytes()
        self.request = dict(plan=saved["plan"], base_sha256=saved["base_sha256"])
        request = self.preview_request()
        prior = self.export(request)
        frozen = {name: (prior / name).read_bytes() for name in ARTIFACTS}
        real_export = workspace.write_export

        def change_after_export(mutation):
            def write(*args):
                result = real_export(*args)
                mutation()
                return result
            return write

        def add_external_draft():
            self.ws.plan_path.write_bytes(encode(self.blank | {"mask_title": "External draft"}))

        cases = (
            ("STALE_PREVIEW", self.ws.previews.clear, lambda: None),
            ("SOURCE_CHANGED", lambda: self.raw.write_bytes(self.alternate), lambda: self.raw.write_bytes(self.input_bytes)),
            ("STALE_PLAN", add_external_draft, lambda: self.ws.plan_path.write_bytes(original_draft)),
        )
        for code, mutate, recover in cases:
            with self.subTest(code=code):
                request = self.preview_request()
                with patch.object(workspace, "write_export", side_effect=change_after_export(mutate)):
                    self.assert_diagnostic(code, lambda: self.export(request))
                self.assertEqual(list(self.ws.deliveries), [prior.name])
                self.assertEqual(list(self.ws.exports.iterdir()), [prior])
                self.assertEqual({name: (prior / name).read_bytes() for name in ARTIFACTS}, frozen)
                recover()
        self.assertNotEqual(self.export(self.preview_request()), prior)

    def test_export_fsync_rename_and_partial_writes_keep_old_export(self):
        request = self.preview_request()
        prior = self.export(request)
        frozen = {name: (prior / name).read_bytes() for name in ARTIFACTS}

        def interrupted_write(plan, evaluation, stage, preview_sha256):
            (stage / "wafer.gds").write_bytes(b"partial")
            raise OSError("disk full during export")

        failures = (
            patch.object(workspace, "write_export", new=interrupted_write),
            patch.object(workspace.os, "fsync", side_effect=OSError("fsync failed")),
            patch.object(Path, "rename", side_effect=OSError("rename failed")),
        )
        for failure in failures:
            with failure:
                self.assert_diagnostic("SERVER_ERROR", lambda: self.export(request), "exports")
            self.assertEqual(list(self.ws.exports.iterdir()), [prior])
            self.assertEqual(list(self.ws.deliveries), [prior.name])
            self.assertEqual({name: (prior / name).read_bytes() for name in ARTIFACTS}, frozen)
            self.assertEqual(self.raw.read_bytes(), self.input_bytes)
        self.assertNotEqual(self.export(request), prior)

    @staticmethod
    def windows_busy(code=32):
        error = PermissionError("Export is in use")
        error.winerror = code
        return error

    def test_export_retries_only_the_final_rename(self):
        request = self.preview_request()
        actual_rename = Path.rename
        attempts = []

        def busy_once(stage, destination):
            attempts.append((stage, destination))
            if len(attempts) == 1:
                raise self.windows_busy(5)
            return actual_rename(stage, destination)

        with patch.object(workspace, "write_export", wraps=workspace.write_export) as write, \
                patch.object(Path, "rename", new=busy_once), patch.object(workspace.time, "sleep") as pause:
            folder = self.export(request)
        write.assert_called_once()
        pause.assert_called_once()
        self.assertEqual(attempts, [attempts[0]] * 2)
        self.assertEqual(set(self.ws.exports.iterdir()), {folder})
        self.assertEqual(set(p.name for p in folder.iterdir()), set(ARTIFACTS))
        verify_export(folder / "manifest.json")

    def test_export_rechecks_the_stage_and_inputs_after_contention(self):
        self.request["base_sha256"] = self.action("save")["base_sha256"]
        previous = self.ws.plan_path.read_bytes()
        prior = self.export(self.preview_request())
        frozen = {name: (prior / name).read_bytes() for name in ARTIFACTS}
        for kind, code in (("input", "SOURCE_CHANGED"), ("draft", "STALE_PLAN"), ("preview", "STALE_PREVIEW"),
                           ("file", "READBACK_MISMATCH"), ("extra", "READBACK_MISMATCH")):
            with self.subTest(change=kind):
                request = self.preview_request()

                def change(_delay):
                    (stage,) = self.ws.exports.glob(".export-*")
                    if kind == "input":
                        self.raw.write_bytes(self.alternate)
                    elif kind == "draft":
                        self.ws.plan_path.write_bytes(encode(self.blank))
                    elif kind == "preview":
                        self.ws.previews.clear()
                    elif kind == "file":
                        # Same length as the original.
                        file = stage / "wafer.gds"
                        content = bytearray(file.read_bytes())
                        content[-1] ^= 1
                        file.write_bytes(content)
                    else:
                        (stage / "user.txt").write_bytes(b"preserve me")

                with patch.object(Path, "rename", side_effect=self.windows_busy()) as rename, \
                        patch.object(workspace.time, "sleep", side_effect=change):
                    self.assert_diagnostic(code, lambda: self.export(request))
                rename.assert_called_once()
                self.assertEqual(list(self.ws.deliveries), [prior.name])
                self.assertEqual({name: (prior / name).read_bytes() for name in ARTIFACTS}, frozen)
                if kind == "extra":
                    (leftover,) = self.ws.exports.glob(".export-*")
                    self.assertEqual((leftover / "user.txt").read_bytes(), b"preserve me")
                    self.assertEqual(len(list(leftover.iterdir())), 1)
                else:
                    self.assertEqual(list(self.ws.exports.iterdir()), [prior])
                if kind == "input":
                    self.raw.write_bytes(self.input_bytes)
                if kind == "draft":
                    self.ws.plan_path.write_bytes(previous)

    def test_export_stops_retrying_and_keeps_the_last_good_delivery(self):
        request = self.preview_request()
        prior = self.export(request)
        for error in (self.windows_busy(32), self.windows_busy(33), self.windows_busy(1224),
                      self.windows_busy(112), PermissionError("Permission denied")):
            with self.subTest(winerror=getattr(error, "winerror", None)), \
                    patch.object(Path, "rename", side_effect=error) as rename, \
                    patch.object(workspace.time, "sleep") as wait:
                self.assert_diagnostic("SERVER_ERROR", lambda: self.export(request), "exports")
                if getattr(error, "winerror", None) in (32, 33, 1224):
                    self.assertGreater(rename.call_count, 1)
                    self.assertLessEqual(rename.call_count, 8)
                    self.assertLessEqual(sum(c.args[0] for c in wait.call_args_list), 2)
                else:
                    rename.assert_called_once()
                    wait.assert_not_called()
                self.assertEqual(list(self.ws.deliveries), [prior.name])
                self.assertEqual(list(self.ws.exports.iterdir()), [prior])
        verify_export(prior / "manifest.json")
        self.assertNotEqual(self.export(request), prior)

    def test_export_retry_cannot_overwrite_another_folder(self):
        request = self.preview_request()
        prior = self.export(request)
        original = {}

        def busy(stage, destination):
            original.update(stage=stage, destination=destination)
            raise self.windows_busy()

        def new_destination(_delay):
            dest = original["destination"]
            dest.mkdir()
            (dest / "existing.txt").write_bytes(b"other export")

        with patch.object(Path, "rename", new=busy), patch.object(workspace.time, "sleep", side_effect=new_destination):
            self.assert_diagnostic("SERVER_ERROR", lambda: self.export(request), "exports")
        self.assertEqual((original["destination"] / "existing.txt").read_bytes(), b"other export")
        self.assertFalse(original["stage"].exists())
        self.assertEqual(list(self.ws.deliveries), [prior.name])

        def replace_stage(_delay):
            stage = original["stage"]
            os.rename(stage, self.root / "staged-elsewhere")
            stage.mkdir()
            (stage / "wafer.gds").write_bytes(b"unrelated data")

        with patch.object(Path, "rename", new=busy), patch.object(workspace.time, "sleep", side_effect=replace_stage):
            self.assert_diagnostic("SERVER_ERROR", lambda: self.export(request), "exports")
        self.assertEqual((original["stage"] / "wafer.gds").read_bytes(), b"unrelated data")
        self.assertFalse(original["destination"].exists())
        self.assertEqual(list(self.ws.deliveries), [prior.name])
        verify_export(prior / "manifest.json")

    def test_abrupt_exit_leaves_stage_unlisted_after_restart(self):
        prior = self.export(self.preview_request())
        helper = """import os, sys
from pathlib import Path
from wafer_studio import workspace
from wafer_studio.artifacts import load_json

def interrupt(plan, evaluation, stage, preview_sha256):
    (stage / 'wafer.gds').write_bytes(b'interrupted')
    os._exit(23)

root, saved_layout = map(Path, sys.argv[1:])
ws = workspace.Workspace(root, root.parent)
with ws.locked():
    request = dict(plan=load_json(saved_layout), base_sha256=ws.init()['base_sha256'])
    preview = ws.action('preview', request)
    workspace.write_export = interrupt
    ws.action('export', request | dict(preview_sha256=preview['preview_sha256']))
"""
        child = subprocess.run([sys.executable, "-E", "-s", "-B", "-X", "utf8", "-c", helper,
                                str(self.ws.root), str(prior / "layout.wafer.json")],
                               check=False, capture_output=True, timeout=15)
        self.assertEqual(child.returncode, 23, child.stderr)
        (residue,) = self.ws.exports.glob(".export-*")
        restarted = workspace.Workspace(self.ws.root, self.root)
        self.assertEqual(restarted.deliveries, {})
        for key in (residue.name, prior.name):
            self.assert_diagnostic("STALE_ARTIFACT", lambda: restarted.delivery_record(key, "wafer.gds"))
        self.assertTrue(verify_export(prior / "manifest.json")["ok"])
        self.assertEqual((residue / "wafer.gds").read_bytes(), b"interrupted")
        self.assertEqual(self.raw.read_bytes(), self.input_bytes)

    def test_diagnosed_draft_can_be_saved_and_partial_export_can_recover(self):
        fixture(self.ws.inputs / "other.gds", width=1200002)
        self.raw.unlink()
        saved = self.action("save")
        self.assertIn("SOURCE_MISSING", {item["code"] for item in saved["issues"]})
        self.assertEqual(self.ws.plan()["chips"], saved["plan"]["chips"])
        self.raw.write_bytes(self.input_bytes)
        self.request = dict(plan=saved["plan"], base_sha256=saved["base_sha256"])
        preview = self.action("preview")
        self.assertEqual((preview["stats"]["placed"], preview["stats"]["unplaced"]), (1, 1))
        self.assertEqual([item["code"] for item in preview["issues"]], ["UNPLACED"])
        export = self.export(self.request | {"preview_sha256": preview["preview_sha256"]})
        self.assertTrue(verify_export(export / "manifest.json")["ok"])
