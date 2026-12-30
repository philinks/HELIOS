"""Audit real full and partial exports against the complete source directory."""

from __future__ import annotations

import copy
import csv
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import klayout.db as kdb

ROOT = Path(__file__).resolve().parents[2]
AUDIT = ROOT / "scripts" / "audit" / "check_export.py"
sys.path[:0] = [str(AUDIT.parent), str(ROOT)]

from check_export import AuditError, check_export, file_hash, read_json  # noqa: E402
from check_export_audit import rebind_fixture  # noqa: E402
from wafer_studio.artifacts import verify_export  # noqa: E402
from wafer_studio.workspace import Workspace  # noqa: E402


class PartialExportAudit(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        scratch = tempfile.TemporaryDirectory(prefix="audit-")
        cls.addClassCleanup(scratch.cleanup)
        cls.root = Path(scratch.name)
        ws = Workspace(cls.root / "demo", ROOT)
        cls.inputs = ws.inputs
        with ws.locked():
            ws.demo_inputs()
            state = ws.init()
            base = state["base_sha256"]
            full = ws.action("arrange", dict(plan=state["plan"], mode="once", base_sha256=base))["plan"]
            cls.full = cls.export(ws, full, base, 14, 0)

            partial = copy.deepcopy(full)
            omitted = partial["chips"].pop()
            cls.omitted = {key: omitted[key] for key in ("raw_source", "source_sha256")}
            partial["styles"].append(cls.omitted | {"color": "#234567", "tags": ["unplaced"]})
            cls.partial = cls.export(ws, partial, base, 13, 1)

            partial = copy.deepcopy(partial)
            partial["platform"]["devices"] = [row for row in partial["platform"]["devices"]
                                              if row["raw_source"] != omitted["raw_source"]]
            partial["styles"] = []
            cls.partial_without_binding = cls.export(ws, partial, base, 13, 1)

        duplicate = Workspace(cls.root / "duplicate", ROOT)
        cls.duplicate_inputs = duplicate.inputs
        cls.alias = "Alias/copy.GDS"
        with duplicate.locked():
            duplicate.demo_inputs()
            duplicate.import_files([(cls.alias, (cls.inputs / omitted["raw_source"]).read_bytes())])
            state = duplicate.init()
            base = state["base_sha256"]
            full = duplicate.action("arrange", dict(plan=state["plan"], mode="once", base_sha256=base))["plan"]
            cls.full_with_alias = cls.export(duplicate, full, base, 15, 0)
            full["chips"] = [row for row in full["chips"] if row["raw_source"] != cls.alias]
            cls.partial_with_alias = cls.export(duplicate, full, base, 14, 1)

    @staticmethod
    def export(ws, plan, base, placed, unplaced):
        request = dict(plan=plan, base_sha256=base)
        preview = ws.action("preview", request)
        assert preview["stats"]["placed"] == placed
        assert preview["stats"]["unplaced"] == unplaced
        assert [row["code"] for row in preview["issues"]] == ["UNPLACED"] * unplaced
        result = ws.action("export", request | {"preview_sha256": preview["preview_sha256"]})
        url = next(row["url"] for row in result["artifacts"] if row["name"] == "manifest.json")
        path = ws.exports / url.split("/")[-2] / "manifest.json"
        assert verify_export(path)["ok"]
        return path

    def cli(self, manifest, *flags):
        process = subprocess.run([sys.executable, "-B", "-X", "utf8", str(AUDIT), str(manifest),
                                  "--inputs", str(self.inputs), *flags], capture_output=True,
                                 cwd=self.root, encoding="utf-8", timeout=30)
        self.assertEqual(process.stderr, "")
        return process.returncode, json.loads(process.stdout)

    def test_full_export_passes_both_modes(self):
        for flags in ((), ("--require-all",)):
            code, result = self.cli(self.full, *flags)
            self.assertEqual(code, 0, result)
            self.assertEqual((result["placements"], result["sources"], result["unplaced"]), (14, 14, 0))
            self.assertEqual(result["unplaced_sources"], [])
        self.assertTrue(check_export(self.full, self.inputs, require_all=True)["ok"])

    def test_partial_export_passes_by_default_and_fails_strictly(self):
        code, result = self.cli(self.partial)
        self.assertEqual(code, 0, result)
        self.assertEqual((result["placements"], result["sources"], result["unplaced"]), (13, 13, 1))
        self.assertEqual(result["unplaced_sources"], [self.omitted])
        self.assertEqual(result["geometry_xor"], "empty per source instance and layer")
        self.assertEqual(check_export(self.partial, self.inputs), result)
        code, strict = self.cli(self.partial, "--require-all")
        self.assertEqual(code, 1)
        self.assertFalse(strict["ok"])
        self.assertIn(self.omitted["raw_source"], strict["error"])
        with self.assertRaisesRegex(AuditError, "Full coverage required"):
            check_export(self.partial, self.inputs, require_all=True)

    def test_unbound_input_is_counted_from_disk(self):
        inputs = self.copy_inputs()
        (inputs / "readme.txt").write_text("catalog notes", encoding="utf-8")
        (inputs / "broken.gds").write_bytes(b"not a GDS file")
        layout = kdb.Layout()
        layout.create_cell("EMPTY")
        layout.write(str(inputs / "empty.gds"))
        result = check_export(self.partial_without_binding, inputs)
        self.assertEqual(result["unplaced_sources"], [self.omitted])
        (inputs / self.omitted["raw_source"]).unlink()
        with self.assertRaisesRegex(AuditError, "stats.unplaced"):
            check_export(self.partial_without_binding, inputs)

    def test_same_hash_different_paths_are_counted_separately(self):
        result = check_export(self.full_with_alias, self.duplicate_inputs, require_all=True)
        self.assertEqual((result["sources"], result["unplaced"]), (15, 0))
        result = check_export(self.partial_with_alias, self.duplicate_inputs)
        self.assertEqual((result["sources"], result["unplaced"]), (14, 1))
        self.assertEqual(result["unplaced_sources"], [self.omitted | {"raw_source": self.alias}])

    def copy_inputs(self):
        scratch = tempfile.TemporaryDirectory(dir=self.root, prefix="in-")
        self.addCleanup(scratch.cleanup)
        return shutil.copytree(self.inputs, Path(scratch.name) / "inputs")

    def copy_export(self):
        scratch = tempfile.TemporaryDirectory(dir=self.root, prefix="bad-")
        self.addCleanup(scratch.cleanup)
        export = shutil.copytree(self.partial.parent, Path(scratch.name) / "export")
        return export, read_json(export / "layout.wafer.json"), read_json(export / "manifest.json")

    def test_tampered_coverage_and_bindings(self):
        manifest = read_json(self.partial)
        stats, placed_inputs = manifest["stats"], manifest["inputs"]
        wrong_sha = placed_inputs[0]["source_sha256"]
        platform = manifest["platform"]
        devices = platform["devices"]
        index = next(i for i, row in enumerate(devices) if row["raw_source"] == self.omitted["raw_source"])
        device = devices[index]
        bad_style = manifest["styles"][0] | {"source_sha256": wrong_sha}

        def replace_device(**changes):
            return {"platform": platform | {"devices": [*devices[:index], device | changes, *devices[index + 1:]]}}

        cases = (
            ("wrong count", "stats.unplaced", {}, {"stats": stats | {"unplaced": 0}}),
            ("float count", "stats.unplaced", {}, {"stats": stats | {"unplaced": 1.0}}),
            ("placed count", "stats.placed", {}, {"stats": stats | {"placed": 14}}),
            ("geometry count", "stats.overlaps", {}, {"stats": stats | {"overlaps": 1}}),
            ("empty placements", "no placements", {"chips": []}, {"placements": []}),
            ("empty inputs", "Manifest inputs", {}, {"inputs": []}),
            ("duplicate input", "Manifest inputs", {}, {"inputs": [*placed_inputs, placed_inputs[0]]}),
            ("extra input", "Manifest inputs", {}, {"inputs": [*placed_inputs, self.omitted]}),
            ("platform hash", "Platform device is not bound", replace_device(source_sha256=wrong_sha), {}),
            ("duplicate device", "Duplicate platform device source path",
             {"platform": platform | {"devices": [*devices, device]}}, {}),
            ("platform span", "Access span exceeds source edge",
             replace_device(access=[{"side": "N", "kind": "optical", "span_um": [0, 1e6]}]), {}),
            ("style hash", "Source style is not bound", {"styles": [bad_style]}, {"styles": [bad_style]}),
            ("manifest style hash", "Plan styles differ", {}, {"styles": [bad_style]}),
            ("readback", "successful hierarchy and pose readback", {},
             {"readback": manifest["readback"] | {"poses_checked": False}}),
        )
        for case, expected, plan_changes, manifest_changes in cases:
            with self.subTest(case=case):
                export, plan, manifest = self.copy_export()
                plan.update(plan_changes)
                manifest.update(manifest_changes)
                manifest["platform"] = plan["platform"]
                rebind_fixture(export, plan, manifest)
                for strict in (False, True):
                    with self.assertRaisesRegex(AuditError, expected):
                        check_export(export / "manifest.json", self.inputs, require_all=strict)

    def test_missing_unplaced_original_and_swapped_placed_original(self):
        inputs = self.copy_inputs()
        unplaced = inputs / self.omitted["raw_source"]
        unplaced.unlink()
        with self.assertRaisesRegex(AuditError, "Platform device is not bound"):
            check_export(self.partial, inputs)

        placed = read_json(self.partial)["inputs"][0]["raw_source"]
        shutil.copyfile(self.inputs / self.omitted["raw_source"], inputs / placed)
        with self.assertRaisesRegex(AuditError, "Placed source is missing, invalid or has a different SHA-256"):
            check_export(self.partial, inputs)

    def test_partial_export_still_checks_plan_coordinates_and_gds_pose(self):
        export, plan, manifest = self.copy_export()
        plan["chips"][0]["x"] += 10
        rebind_fixture(export, plan, manifest)
        with self.assertRaisesRegex(AuditError, "Plan and manifest coordinate differs"):
            check_export(export / "manifest.json", self.inputs)

        export, plan, manifest = self.copy_export()
        wafer = export / "wafer.gds"
        layout = kdb.Layout()
        layout.read(str(wafer))
        wrapper = layout.cell(manifest["placements"][0]["cell"])
        next(wrapper.each_inst()).transform(kdb.Trans(100, 0))
        layout.write(str(wafer))
        manifest["artifacts"][wafer.name] = file_hash(wafer)
        rebind_fixture(export, plan, manifest)
        with self.assertRaisesRegex(AuditError, "GDS rotation or offset differs"):
            check_export(export / "manifest.json", self.inputs)

    def test_nonfinite_csv_coordinate_is_rejected(self):
        export, plan, manifest = self.copy_export()
        table = export / "placements.csv"
        with table.open(encoding="utf-8", newline="") as stream:
            rows = list(csv.reader(stream))
        rows[1][rows[0].index("x")] = "nan"
        with table.open("w", encoding="utf-8", newline="") as stream:
            csv.writer(stream).writerows(rows)
        manifest["artifacts"][table.name] = file_hash(table)
        rebind_fixture(export, plan, manifest)
        with self.assertRaisesRegex(AuditError, "CSV x differs"):
            check_export(export / "manifest.json", self.inputs)
