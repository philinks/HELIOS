"""Built-in verification against synthetic bundles with refreshed outer hashes."""

from copy import deepcopy
import csv
from io import StringIO
from os import environ
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

import klayout.db as db

from test_core import chip, fixture
from wafer_studio.artifacts import ARTIFACTS, CSV_FIELDS, csv_content, load_json, verify_export, write_json
from wafer_studio.gds import GROUP_WITNESS, save_layout
from wafer_studio.model import ValidationError, digest, file_hash
from wafer_studio.workspace import Workspace


class BundleContractTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(dir=environ.get("WAFER_STUDIO_TEST_ROOT"))
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.ws = Workspace(root / "workspace", root)
        fixture(self.ws.inputs / "die.gds")
        state = self.ws.init()
        plan = state["plan"]
        device = state["catalog"][0]
        plan["chips"] = [chip(device, xy=(0, -1000), identifier="=lower"),
                         chip(device, xy=(0, 1000), identifier="+upper")]
        for row in plan["chips"]:
            row["col_id"] = "@column"
        plan["col_boxes"] = [dict(id="@column", name="Test column", x0=-1000, x1=1000, y0=-2000, y1=2000)]
        plan["column_spacing_layers"] = [[77, 0]]
        plan["groups"] = [dict(id="together", name="Test group", x_um=0, y_um=0, rot=0, members=[
            dict(chip_id=row["id"], raw_source=row["raw_source"], source_sha256=row["source_sha256"],
                 dx_um=row["x"], dy_um=row["y"], rot=row["rot"]) for row in plan["chips"]
        ])]
        self.payload = dict(plan=plan, base_sha256=state["base_sha256"])
        with self.ws.locked():
            preview = self.ws.action("preview", self.payload)
            self.ws.action("export", self.payload | {"preview_sha256": preview["preview_sha256"]})
        self.bundle = self.ws.exports / next(iter(self.ws.deliveries))
        self.manifest = self.bundle / "manifest.json"
        self.original = {name: (self.bundle / name).read_bytes() for name in ARTIFACTS}
        self.plan = load_json(self.bundle / "layout.wafer.json")
        self.record = load_json(self.manifest)

    def restore_bundle(self):
        for name, data in self.original.items():
            (self.bundle / name).write_bytes(data)

    def reseal(self, record, plan=None, *, placements=False):
        if plan is not None:
            write_json(self.bundle / "layout.wafer.json", plan)
            record["plan_sha256"] = digest(plan)
            record["preview_sha256"] = digest(dict(engine_version=record["engine_version"], plan=plan))
        if placements:
            (self.bundle / "placements.csv").write_bytes(csv_content(record["placements"]))
        record["artifacts"] = {name: file_hash(self.bundle / name) for name in ARTIFACTS[:-1]}
        record.pop("manifest_sha256", None)
        record["manifest_sha256"] = digest(record)
        write_json(self.manifest, record)

    def assert_readback(self, message):
        with self.assertRaisesRegex(ValidationError, message) as caught:
            verify_export(self.manifest)
        error = caught.exception
        self.assertEqual(error.code, "READBACK_MISMATCH")
        self.assertTrue(error.field)
        self.assertTrue(error.hint)

    def test_protected_csv_and_empty_selected_layer(self):
        result = verify_export(self.manifest)
        self.assertTrue(result["ok"])
        encoded = (self.bundle / "placements.csv").read_text(encoding="utf-8")
        for value in ("'=lower", "'+upper", "'@column"):
            self.assertIn(value, encoded)
        pair = result["column_spacing"]["columns"][0]["pairs"][0]
        self.assertIsNone(pair["same_x_clearance_um"])
        self.assertEqual(pair["reason"], "empty_layer_geometry")

    def test_required_fields_for_current_and_future_versions(self):
        for version in ("0.2.1", "0.2.2", "1.0.0"):
            for field in ("strategy", "mask_title", "styles", "column_spacing"):
                with self.subTest(version=version, omitted=field):
                    self.restore_bundle()
                    record = deepcopy(self.record)
                    record["engine_version"] = version
                    record["preview_sha256"] = digest(dict(engine_version=version, plan=self.plan))
                    if field == "column_spacing":
                        record["readback"].pop(field)
                        expected = "readback differs"
                    else:
                        record.pop(field)
                        expected = "missing fields"
                    self.reseal(record)
                    self.assert_readback(expected)
            self.restore_bundle()
            record = deepcopy(self.record)
            record["engine_version"] = version
            self.reseal(record, self.plan)
            self.assertTrue(verify_export(self.manifest)["ok"])

    def test_missing_null_wrong_reason_layer_and_beyond_tolerance(self):
        for change in ("missing nullable", "wrong reason", "null reason", "wrong layer", "large pitch drift"):
            with self.subTest(change=change):
                record = deepcopy(self.record)
                spacing = record["readback"]["column_spacing"]
                pair = spacing["columns"][0]["pairs"][0]
                if change == "missing nullable":
                    pair.pop("same_x_clearance_um")
                elif change == "wrong reason":
                    pair["reason"] = "no_layers_selected"
                elif change == "null reason":
                    pair["reason"] = None
                elif change == "wrong layer":
                    spacing["layers"] = [[1, 3]]
                else:
                    pair["center_pitch_um"] += .01
                self.reseal(record)
                self.assert_readback("readback differs")

    def test_unique_wrapper_and_source_records(self):
        record = deepcopy(self.record)
        record["placements"][1]["cell"] = record["placements"][0]["cell"]
        self.reseal(record, placements=True)
        self.assert_readback("one-to-one")

        self.restore_bundle()
        record = deepcopy(self.record)
        record["inputs"].append(deepcopy(record["inputs"][0]))
        self.reseal(record)
        self.assert_readback("input and placement identities")

    def test_wrong_gds_transform_after_resealed_hash(self):
        wafer = self.bundle / "wafer.gds"
        layout = db.Layout()
        layout.read(str(wafer))
        wrapper = layout.cell(self.record["placements"][0]["cell"])
        next(wrapper.each_inst()).transform(db.Trans(1, 0))
        save_layout(layout, wafer)
        self.reseal(deepcopy(self.record))
        self.assert_readback("Device transform changed")

    def collision_plan(self):
        plan = deepcopy(self.plan)
        plan["chips"][1]["id"] = "'=lower"
        plan["groups"][0]["members"][1]["chip_id"] = "'=lower"
        return plan

    def test_production_export_rejects_csv_collision_and_preserves_delivery(self):
        prior = dict(self.ws.deliveries)
        request = self.payload | {"plan": self.collision_plan()}
        with self.ws.locked():
            preview = self.ws.action("preview", request)
            with self.assertRaisesRegex(ValidationError, "distinct id values ambiguous") as caught:
                self.ws.action("export", request | {"preview_sha256": preview["preview_sha256"]})
        error = caught.exception
        self.assertEqual((error.code, error.field), ("READBACK_MISMATCH", "placements.csv"))
        self.assertIn("Rename", error.hint)
        self.assertEqual(self.ws.deliveries, prior)
        self.assertEqual(list(self.ws.exports.iterdir()), [self.bundle])
        self.assertEqual({name: (self.bundle / name).read_bytes() for name in ARTIFACTS}, self.original)

    def test_verify_rejects_independently_authored_resealed_csv_collision(self):
        plan = self.collision_plan()
        record = deepcopy(self.record)
        record["placements"][1]["id"] = plan["chips"][1]["id"]
        record["groups"] = plan["groups"]
        wafer = self.bundle / "wafer.gds"
        layout = db.Layout()
        layout.read(str(wafer))
        layout.top_cell().set_property(GROUP_WITNESS, digest(plan["groups"]))
        save_layout(layout, wafer)
        table = StringIO(newline="")
        writer = csv.DictWriter(table, fieldnames=CSV_FIELDS, extrasaction="ignore")
        writer.writeheader()
        for row in record["placements"]:
            writer.writerow(row | {"id": "'=lower", "col_id": "'@column"})
        (self.bundle / "placements.csv").write_bytes(table.getvalue().encode("utf-8"))
        self.reseal(record, plan)
        with self.assertRaisesRegex(ValidationError, "distinct id values ambiguous") as caught:
            verify_export(self.manifest)
        self.assertEqual((caught.exception.code, caught.exception.field), ("READBACK_MISMATCH", "placements.csv"))

    def test_optional_contract_fields_preserve_presence_and_null(self):
        for field in ("groups", "column_spacing_layers", "write_title_to_gds"):
            for remove in (False, True):
                with self.subTest(field=field, missing=remove):
                    record = deepcopy(self.record)
                    if remove:
                        record.pop(field, None)
                    else:
                        record[field] = None
                    self.reseal(record)
                    if field == "write_title_to_gds" and remove:
                        self.assertTrue(verify_export(self.manifest)["ok"])
                    else:
                        self.assert_readback(f"manifest {field} differs")
        record = deepcopy(self.record)
        record["readback"]["column_spacing"] = None
        self.reseal(record)
        self.assert_readback("readback differs")

    def test_plan_keeps_group_same_column_and_unique_ids(self):
        for change in ("split group", "duplicate id"):
            with self.subTest(change=change):
                self.restore_bundle()
                record, plan = deepcopy(self.record), deepcopy(self.plan)
                if change == "split group":
                    plan["chips"][1]["col_id"] = None
                    record["placements"][1]["col_id"] = None
                else:
                    plan["chips"][1]["id"] = plan["chips"][0]["id"]
                    record["placements"][1]["id"] = record["placements"][0]["id"]
                self.reseal(record, plan, placements=True)
                self.assert_readback("malformed")
