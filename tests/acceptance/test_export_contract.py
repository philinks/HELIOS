"""Independent audit of real synthetic deliveries and targeted inconsistencies."""

from __future__ import annotations

import csv
import shutil
import sys
import tempfile
import unittest
from copy import deepcopy
from pathlib import Path

import klayout.db as kdb

ROOT = Path(__file__).resolve().parents[2]
sys.path[:0] = [str(ROOT / "scripts" / "audit"), str(ROOT)]

from check_export import AuditError, check_export, file_hash, read_json
from check_export_audit import rebind_fixture
from wafer_studio.workspace import Workspace


class ExportContractTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory(prefix="audit-contract-")
        cls.addClassCleanup(temp.cleanup)
        cls.root = Path(temp.name)
        cls.ws = Workspace(cls.root / "work", ROOT)
        cls.inputs = cls.ws.inputs

        layout = kdb.Layout()
        layout.dbu = .001
        source = layout.create_cell("SYNTHETIC_DIE")
        source.shapes(layout.layer(10, 0)).insert(kdb.Box(-200000, -100000, 200000, 100000))
        source.shapes(layout.layer(11, 2)).insert(kdb.Box(-30000, -40000, 80000, 10000))
        source_path = cls.root / "die.gds"
        cls.write_gds(layout, source_path)
        source_paths = ["@North/Die.gds", "=South/Die.gds"]
        cls.ws.import_files([(name, source_path.read_bytes()) for name in source_paths])
        state = cls.ws.init()
        cls.base = state["base_sha256"]
        cls.column = "-column"
        chips = [
            {"id": chip_id, "raw_source": raw, "source_sha256": file_hash(source_path),
             "x": 0, "y": y, "rot": 1, "col_id": cls.column}
            for chip_id, raw, y in zip(("lower", "upper"), source_paths, (-400, 400))
        ]
        members = [
            {**{key: chip[key] for key in ("raw_source", "source_sha256")},
             "chip_id": chip["id"], "dx_um": chip["y"], "dy_um": 0, "rot": 0}
            for chip in chips
        ]
        cls.plan = state["plan"] | {
            "chips": chips,
            "col_boxes": [{"id": cls.column, "name": "Contract column",
                           "x0": -101, "x1": 101, "y0": -601, "y1": 601}],
            "groups": [{"id": "group", "name": "Contract group", "x_um": 0, "y_um": 0,
                        "rot": 1, "members": members}],
            "column_spacing_layers": [[10, 0]],
            "mask_title": "Synthetic contract wafer",
            "write_title_to_gds": True,
        }
        cls.bundle = cls.export(cls.plan)

    @classmethod
    def export(cls, plan):
        request = {"plan": plan, "base_sha256": cls.base}
        preview = cls.ws.action("preview", request)
        delivery = cls.ws.action("export", request | {"preview_sha256": preview["preview_sha256"]})
        url = next(row["url"] for row in delivery["artifacts"] if row["name"] == "manifest.json")
        return cls.ws.exports / url.split("/")[-2]

    @staticmethod
    def write_gds(layout, path):
        options = kdb.SaveLayoutOptions()
        options.gds2_write_cell_properties = True
        options.gds2_write_timestamps = False
        options.gds2_max_vertex_count = 8190
        layout.write(str(path), options)

    def copy_bundle(self, bundle=None):
        temp = tempfile.TemporaryDirectory(dir=self.root)
        self.addCleanup(temp.cleanup)
        export = shutil.copytree(bundle or self.bundle, Path(temp.name) / "export")
        return export, read_json(export / "layout.wafer.json"), read_json(export / "manifest.json")

    def verify(self, export, *, inputs=None, require_all=False):
        return check_export(export / "manifest.json", inputs or self.inputs, require_all=require_all)

    @staticmethod
    def csv_rows(export):
        with (export / "placements.csv").open(newline="", encoding="utf-8") as stream:
            reader = csv.DictReader(stream)
            return reader.fieldnames, list(reader)

    @staticmethod
    def write_csv(export, manifest, columns, rows):
        path = export / "placements.csv"
        with path.open("w", newline="", encoding="utf-8") as stream:
            writer = csv.DictWriter(stream, fieldnames=columns)
            writer.writeheader()
            writer.writerows(rows)
        manifest["artifacts"][path.name] = file_hash(path)

    @staticmethod
    def spacing_pair(manifest):
        return manifest["readback"]["column_spacing"]["columns"][0]["pairs"][0]

    def test_current_and_next_patch_use_the_same_contract(self):
        actual = self.verify(self.bundle, require_all=True)
        columns = actual["column_spacing"]["columns"]
        self.assertEqual((actual["placements"], actual["sources"], actual["unplaced"]), (2, 2, 0))
        self.assertEqual(actual["geometry_xor"], "empty per source instance and layer")
        self.assertEqual(columns[0]["pairs"][0]["same_x_clearance_um"], 400)
        export, plan, manifest = self.copy_bundle()
        manifest["engine_version"] = "0.2.2"
        rebind_fixture(export, plan, manifest)
        self.assertEqual(self.verify(export, require_all=True)["column_spacing"], actual["column_spacing"])

    def test_no_extension_plan_exports_and_legacy_shape_is_recognized(self):
        plan = deepcopy(self.plan)
        for key in ("groups", "column_spacing_layers", "write_title_to_gds"):
            del plan[key]
        export, plan, manifest = self.copy_bundle(self.export(plan))
        pair = self.verify(export, require_all=True)["column_spacing"]["columns"][0]["pairs"][0]
        self.assertIsNone(pair["same_x_clearance_um"])
        self.assertEqual(pair["reason"], "no_layers_selected")

        # Model the pre-extension manifest around the same real GDS and CSV.
        manifest["engine_version"] = "0.1.0"
        del manifest["readback"]["column_spacing"]
        for key in ("strategy", "styles", "mask_title"):
            del manifest[key]
        rebind_fixture(export, plan, manifest)
        self.assertNotIn("column_spacing", self.verify(export, require_all=True))

    def test_columns_without_any_selected_geometry_are_reported(self):
        for layers, reason, clearance in (([], "no_layers_selected", None),
                                          ([[61, 4]], "empty_layer_geometry", None),
                                          ([[10, 0], [61, 4]], None, 400)):
            with self.subTest(layers=layers):
                export = self.export(self.plan | {"column_spacing_layers": layers})
                pair = self.verify(export)["column_spacing"]["columns"][0]["pairs"][0]
                self.assertEqual((pair["reason"], pair["same_x_clearance_um"]), (reason, clearance))
                if layers == [[61, 4]]:
                    copy, plan, manifest = self.copy_bundle(export)
                    self.spacing_pair(manifest)["reason"] = "no_layers_selected"
                    rebind_fixture(copy, plan, manifest)
                    with self.assertRaisesRegex(AuditError, "Column spacing reason"):
                        self.verify(copy)

    def test_complete_input_root_counts_same_hash_paths_separately_on_partial_export(self):
        plan = deepcopy(self.plan)
        del plan["groups"]
        omitted = plan["chips"].pop()
        export = self.export(plan)
        result = self.verify(export)
        self.assertEqual((result["placements"], result["sources"], result["unplaced"]), (1, 1, 1))
        self.assertEqual(result["unplaced_sources"], [
            {key: omitted[key] for key in ("raw_source", "source_sha256")}
        ])
        with self.assertRaisesRegex(AuditError, "Full coverage required"):
            self.verify(export, require_all=True)

    def test_protected_csv_matches_only_the_serialized_fields(self):
        plan = deepcopy(self.plan)
        for chip, member, chip_id in zip(plan["chips"], plan["groups"][0]["members"], ("+lower", "@upper")):
            chip["id"] = member["chip_id"] = chip_id
        protected = self.export(plan)
        _, rows = self.csv_rows(protected)
        self.assertEqual([rows[0][key] for key in ("id", "raw_source", "col_id")],
                         ["'+lower", "'@North/Die.gds", "'-column"])
        self.assertEqual([rows[1][key] for key in ("id", "raw_source", "col_id")],
                         ["'@upper", "'=South/Die.gds", "'-column"])
        self.assertTrue(self.verify(protected)["ok"])
        for field, message in (("id", "Unknown or repeated CSV chip ID"),
                               ("raw_source", "CSV raw_source differs"),
                               ("col_id", "CSV col_id differs"),
                               ("cell", "CSV cell differs"),
                               ("source_sha256", "CSV source_sha256 differs"),
                               ("rot", "CSV rotation differs"), ("x", "CSV x differs"),
                               ("y", "CSV y differs")):
            with self.subTest(field=field):
                export, plan, manifest = self.copy_bundle(protected)
                columns, rows = self.csv_rows(export)
                rows[0][field] = (rows[0][field][1:] if field in ("id", "raw_source", "col_id")
                                  else rows[1][field] if field in ("cell", "y")
                                  else {"rot": "2", "x": "17", "source_sha256": "0" * 64}[field])
                self.write_csv(export, manifest, columns, rows)
                rebind_fixture(export, plan, manifest)
                with self.assertRaisesRegex(AuditError, message):
                    self.verify(export)

        export, plan, manifest = self.copy_bundle(protected)
        columns, rows = self.csv_rows(export)
        rows[1]["id"] = rows[0]["id"]
        self.write_csv(export, manifest, columns, rows)
        rebind_fixture(export, plan, manifest)
        with self.assertRaisesRegex(AuditError, "Unknown or repeated CSV chip ID"):
            self.verify(export)

    def test_csv_protection_collision_between_distinct_chip_ids_is_rejected(self):
        export, plan, manifest = self.copy_bundle()
        columns, rows = self.csv_rows(export)
        members = plan["groups"][0]["members"]
        for index, chip_id in enumerate(("+lower", "'+lower")):
            plan["chips"][index]["id"] = manifest["placements"][index]["id"] = chip_id
            members[index]["chip_id"] = chip_id
            rows[index]["id"] = "'+lower"
        manifest["groups"] = plan["groups"]
        self.write_csv(export, manifest, columns, rows)
        rebind_fixture(export, plan, manifest)
        with self.assertRaisesRegex(AuditError, "Ambiguous CSV chip ID"):
            self.verify(export)

    def test_csv_header_and_row_must_contain_all_placement_fields(self):
        for missing, message in (("header", "CSV header does not match"),
                                 ("row", "CSV row has missing or extra fields")):
            with self.subTest(missing=missing):
                export, plan, manifest = self.copy_bundle()
                path = export / "placements.csv"
                with path.open(encoding="utf-8", newline="") as stream:
                    rows = list(csv.reader(stream))
                rows[0 if missing == "header" else 1].pop()
                with path.open("w", encoding="utf-8", newline="") as stream:
                    csv.writer(stream).writerows(rows)
                manifest["artifacts"][path.name] = file_hash(path)
                rebind_fixture(export, plan, manifest)
                with self.assertRaisesRegex(AuditError, message):
                    self.verify(export)

    def test_missing_manifest_mirrors_and_spacing_are_rejected_across_patch_versions(self):
        cases = {
            "strategy": "Plan strategy differs", "styles": "Plan styles differ",
            "mask_title": "Plan mask_title differs", "groups": "Manifest groups differs",
            "write_title_to_gds": "Manifest write_title_to_gds differs",
            "column_spacing_layers": "Manifest column_spacing_layers differs",
            "column_spacing": "missing readback.column_spacing",
        }
        for version in ("0.2.0", "0.2.1", "0.2.2"):
            for field, message in cases.items():
                with self.subTest(version=version, field=field):
                    export, plan, manifest = self.copy_bundle()
                    manifest["engine_version"] = version
                    target = manifest["readback"] if field == "column_spacing" else manifest
                    del target[field]
                    rebind_fixture(export, plan, manifest)
                    with self.assertRaisesRegex(AuditError, message):
                        self.verify(export)

    def test_plan_manifest_mirror_values_have_to_agree(self):
        chip = self.plan["chips"][0]
        style = {"raw_source": chip["raw_source"], "source_sha256": chip["source_sha256"],
                 "tags": ["changed"]}
        for field, value in (("strategy", "wide_center"), ("mask_title", "Different title"),
                             ("styles", [style]), ("column_spacing_layers", [[11, 2]])):
            with self.subTest(field=field):
                export, plan, manifest = self.copy_bundle()
                plan[field] = value
                rebind_fixture(export, plan, manifest)
                with self.assertRaisesRegex(AuditError, rf"(?i){field} differ"):
                    self.verify(export)

        export, plan, manifest = self.copy_bundle()
        plan["strategy"] = manifest["strategy"] = None
        rebind_fixture(export, plan, manifest)
        with self.assertRaisesRegex(AuditError, "Plan strategy differs"):
            self.verify(export)

    def test_relabel_as_legacy_cannot_drop_required_current_witnesses(self):
        for remove_mirrors in (False, True):
            with self.subTest(remove_mirrors=remove_mirrors):
                export, plan, manifest = self.copy_bundle()
                manifest["engine_version"] = "0.1.0"
                del manifest["readback"]["column_spacing"]
                if remove_mirrors:
                    for key in ("groups", "column_spacing_layers", "write_title_to_gds"):
                        del plan[key]
                        del manifest[key]
                rebind_fixture(export, plan, manifest)
                with self.assertRaisesRegex(AuditError, "Legacy export contains extension fields"):
                    self.verify(export)

    def test_absent_legacy_json_extensions_do_not_override_the_gds_group_witness(self):
        plan = deepcopy(self.plan)
        del plan["write_title_to_gds"]
        export, plan, manifest = self.copy_bundle(self.export(plan))
        manifest["engine_version"] = "0.1.0"
        for key in ("groups", "column_spacing_layers"):
            del plan[key]
            del manifest[key]
        del manifest["readback"]["column_spacing"]
        rebind_fixture(export, plan, manifest)
        with self.assertRaisesRegex(AuditError, "Unexpected GDS layout group witness"):
            self.verify(export)

    def test_spacing_missing_null_wrong_layer_reason_and_values(self):
        cases = (
            ("report", "column_spacing", None, "spacing readback schema"),
            ("report", "layers", [[11, 2]], "spacing readback schema"),
            ("column", "reason", ..., "Column spacing identity or empty reason"),
            ("pair", "reason", ..., "Column spacing reason"),
            ("pair", "reason", "empty_layer_geometry", "Column spacing reason"),
            ("pair", "lower_chip_id", "upper", "Column spacing lower_chip_id"),
            ("pair", "upper_chip_id", None, "Column spacing upper_chip_id"),
            ("pair", "same_x_clearance_um", ..., "Column spacing same_x_clearance_um"),
            ("pair", "same_x_clearance_um", None, "Column spacing same_x_clearance_um"),
            ("pair", "same_x_clearance_um", "400", "Column spacing same_x_clearance_um"),
            ("pair", "same_x_clearance_um", 400.002, "Column spacing same_x_clearance_um"),
            ("pair", "bbox_gap_um", 400.002, "Column spacing bbox_gap_um"),
            ("pair", "center_pitch_um", 800.002, "Column spacing center_pitch_um"),
        )
        for level, field, value, message in cases:
            with self.subTest(level=level, field=field, value=value):
                export, plan, manifest = self.copy_bundle()
                report = manifest["readback"]["column_spacing"]
                objects = {"report": report, "column": report["columns"][0],
                           "pair": self.spacing_pair(manifest)}
                target = manifest["readback"] if field == "column_spacing" else objects[level]
                if value is ...:
                    del target[field]
                else:
                    target[field] = value
                rebind_fixture(export, plan, manifest)
                with self.assertRaisesRegex(AuditError, message):
                    self.verify(export)

    def test_group_bindings_members_poses_and_witness_are_independently_checked(self):
        for name, field, value, message in (
            ("source path", "raw_source", "@North/Die.gds", "Group member raw_source differs"),
            ("source digest", "source_sha256", "f" * 64, "Group member source_sha256 differs"),
            ("duplicate member", "chip_id", "lower", "Group member is missing, repeated, or unknown"),
            ("unknown member", "chip_id", "unknown", "Group member is missing, repeated, or unknown"),
            ("position", "dx_um", 401, "Group transform differs"),
            ("rotation", "rot", 2, "Group transform differs"),
            ("group name", "name", "Changed group", "GDS layout group witness differs"),
        ):
            with self.subTest(name=name):
                export, plan, manifest = self.copy_bundle()
                group = plan["groups"][0]
                target = group if name == "group name" else group["members"][1]
                target[field] = value
                manifest["groups"] = plan["groups"]
                rebind_fixture(export, plan, manifest)
                with self.assertRaisesRegex(AuditError, message):
                    self.verify(export)

    def test_group_members_must_share_column_even_when_csv_and_witness_agree(self):
        export, plan, manifest = self.copy_bundle()
        plan["chips"][1]["col_id"] = manifest["placements"][1]["col_id"] = None
        columns, rows = self.csv_rows(export)
        rows[1]["col_id"] = ""
        self.write_csv(export, manifest, columns, rows)
        rebind_fixture(export, plan, manifest)
        with self.assertRaisesRegex(AuditError, "Group members must share a column"):
            self.verify(export)

    def test_duplicate_placement_id_and_wrapper_claims_are_rejected(self):
        for field, message in (("id", "Plan and manifest chip counts or IDs differ"),
                               ("cell", "Placement cells must match GDS wrappers one-to-one")):
            with self.subTest(field=field):
                export, plan, manifest = self.copy_bundle()
                manifest["placements"][1][field] = manifest["placements"][0][field]
                columns, rows = self.csv_rows(export)
                rows[1][field] = rows[0][field]
                self.write_csv(export, manifest, columns, rows)
                rebind_fixture(export, plan, manifest)
                with self.assertRaisesRegex(AuditError, message):
                    self.verify(export)

    def test_changed_gds_fails_the_targeted_readback_after_rehashing(self):
        for case, message in (
            ("wrapper pose", "Placement wrapper is missing or moved"),
            ("wrapper array", "Placement wrapper is missing or moved"),
            ("core pose", "GDS rotation or offset differs"),
            ("core geometry", "Source geometry, labels or hierarchy changed"),
            ("property 127", "GDS layout group witness differs"),
            ("title text", "Optional GDS title text or uniqueness differs"),
            ("title position", "Optional GDS title world coordinate differs"),
            ("title alignment", "Optional GDS title alignment or transform differs"),
        ):
            with self.subTest(case=case):
                export, plan, manifest = self.copy_bundle()
                gds = export / "wafer.gds"
                layout = kdb.Layout()
                layout.read(str(gds))
                top = layout.top_cell()
                wrapper = next(top.each_inst())
                core = next(wrapper.cell.each_inst())
                if case == "wrapper pose":
                    wrapper.transform(kdb.Trans(1, 0))
                elif case == "wrapper array":
                    wrapper.a = kdb.Vector(1000, 0)
                    wrapper.na = 2
                    wrapper.nb = 1
                elif case == "core pose":
                    core.transform(kdb.Trans(100, 0))
                elif case == "core geometry":
                    core.cell.shapes(layout.find_layer(11, 2)).insert(kdb.Box(0, 0, 500, 500))
                elif case == "property 127":
                    top.delete_property(127)
                else:
                    title = next(top.shapes(layout.find_layer(*manifest["auxiliary_layers"]["title"])).each())
                    text = title.text
                    if case == "title text":
                        text.string = "Changed"
                    elif case == "title position":
                        text.trans = kdb.Trans(1, text.trans.disp.y)
                    else:
                        text.halign = kdb.Text.HAlignLeft
                    title.text = text
                self.write_gds(layout, gds)
                manifest["artifacts"][gds.name] = file_hash(gds)
                rebind_fixture(export, plan, manifest)
                with self.assertRaisesRegex(AuditError, message):
                    self.verify(export)

    def test_title_readback_metadata_and_disabled_auxiliary_are_checked(self):
        for case, message in (
            ("missing", "Title readback content or layer differs"),
            ("wrong position", "Title readback coordinate differs"),
            ("disabled", "Unexpected title auxiliary layer"),
        ):
            with self.subTest(case=case):
                export, plan, manifest = self.copy_bundle()
                if case == "wrong position":
                    manifest["readback"]["title"]["y_um"] += .002
                else:
                    del manifest["readback"]["title"]
                    if case == "disabled":
                        del plan["write_title_to_gds"]
                        del manifest["write_title_to_gds"]
                rebind_fixture(export, plan, manifest)
                with self.assertRaisesRegex(AuditError, message):
                    self.verify(export)

    def test_changed_and_missing_originals_fail_against_the_same_export(self):
        temp = tempfile.TemporaryDirectory(dir=self.root)
        self.addCleanup(temp.cleanup)
        inputs = shutil.copytree(self.inputs, Path(temp.name) / "inputs")
        original = inputs / self.plan["chips"][0]["raw_source"]
        for mode in ("changed", "missing"):
            with self.subTest(mode=mode):
                if mode == "changed":
                    layout = kdb.Layout()
                    layout.read(str(original))
                    layout.top_cell().shapes(layout.find_layer(10, 0)).insert(kdb.Box(0, 0, 500, 500))
                    self.write_gds(layout, original)
                else:
                    original.unlink()
                with self.assertRaisesRegex(AuditError, "Placed source is missing, invalid or has a different SHA-256"):
                    self.verify(self.bundle, inputs=inputs)


if __name__ == "__main__":
    unittest.main()
