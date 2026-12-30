"""Engine regressions use independently generated GDS fixtures."""

from copy import deepcopy
from hashlib import sha256
from pathlib import Path
from tempfile import TemporaryDirectory
import json
import os
import unittest

import klayout.db as db

from wafer_studio.artifacts import verify_export
from wafer_studio.model import ConflictError, ValidationError
from wafer_studio.platforms import profiles
from wafer_studio.workspace import Workspace


def fixture(path, *, roots=1, dbu=0.001, width=1000001, height=500000):
    layout = db.Layout()
    layout.dbu = dbu
    core = layout.create_cell("CORE_TEST")
    top = layout.create_cell("TEST_DIE")
    core.shapes(layout.layer(1, 3)).insert(db.Box(211, -120, 211 + width, -120 + height))
    core.shapes(layout.layer(12, 2)).insert(db.Text("fixture", db.Trans(0, False, 400, 800)))
    core.shapes(layout.layer(900, 0)).insert(db.Path([db.Point(800, 300), db.Point(3500, 380)], 24))
    top.insert(db.CellInstArray(core.cell_index(), db.Trans(0, False, 35, -41)))
    if roots > 1:
        extra = layout.create_cell("SECOND_TOP")
        extra.shapes(layout.layer(5, 0)).insert(db.Box(0, 0, 100, 100))
    options = db.SaveLayoutOptions()
    options.gds2_write_timestamps = False
    path.parent.mkdir(parents=True, exist_ok=True)
    layout.write(str(path), options)
    return path.read_bytes()


def chip(row, *, xy=(0, 0), rot=0, identifier="die-1"):
    return dict(id=identifier, raw_source=row["raw_source"], source_sha256=row["source_sha256"],
                x=xy[0], y=xy[1], rot=rot, col_id=None)


class CoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory(prefix="core given space 测试 ", dir=os.environ.get("WAFER_STUDIO_TEST_ROOT"))
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.ws = Workspace(self.root / "workspace", self.root)

    def act(self, action, plan, **options):
        return self.ws.action(action, dict(plan=plan, base_sha256=self.ws.init()["base_sha256"], **options))

    def sources(self):
        one = self.ws.inputs / "group A" / "part.gds"
        contents = fixture(one)
        self.ws.import_files([("group B/part.gds", contents)])
        return self.ws.init()

    def test_compact_photonics_examples_and_balanced_columns(self):
        self.ws = Workspace(self.root / "silicon", Path(__file__).resolve().parents[2])
        self.ws.demo_inputs(silicon=True)
        self.ws.demo_inputs(silicon=True)
        data = self.ws.init()
        self.assertEqual(sorted((d["w"], d["h"]) for d in data["catalog"]),
                         [(400, 150), (600, 180), (800, 240), (900, 420), (1200, 540), (1500, 640)])
        plan = data["plan"]
        plan["strategy"] = "wide_center"
        plan["wafer"].update(diameter_mm=150, flat_length_mm=75, field_width_mm=22, field_height_mm=33)
        result = self.act("arrange", plan, mode="balanced")
        self.assertFalse(result["issues"])
        self.assertGreaterEqual(result["stats"]["utilization"], 0.71)
        placed = result["plan"]
        self.assertEqual({c["raw_source"] for c in placed["chips"]}, {d["raw_source"] for d in data["catalog"]})
        self.assertEqual({round(b["x1"]-b["x0"]) for b in placed["col_boxes"]},
                         {400, 600, 800, 900, 1200, 1500})
        self.assertFalse(self.act("check", placed)["issues"])
        self.ws.demo_inputs()
        self.assertEqual(len(self.ws.init()["catalog"]), 20)
        existing = self.ws.inputs / "SiPh" / "dual-ring.gds"
        original = fixture(existing)
        with self.assertRaises(ConflictError):
            self.ws.demo_inputs(silicon=True)
        self.assertEqual(existing.read_bytes(), original)

    def test_exposure_fields_and_flat_reject_outside(self):
        from wafer_studio.model import validate_wafer
        from wafer_studio.geometry import outside_zone

        state = self.sources()
        w = dict(diameter_mm=100, edge_exclusion_mm=3, gap_um=100)
        self.assertEqual(validate_wafer(dict(w, flat_length_mm=0, field_width_mm=0, field_height_mm=0)), w)
        flat = dict(w, flat_length_mm=60)
        field = dict(flat, field_width_mm=22, field_height_mm=33)
        for extra in [dict(flat_length_mm=100), dict(flat_length_mm=-1), dict(flat_length_mm=True),
                      dict(field_width_mm=22), dict(field_width_mm=-22, field_height_mm=33),
                      dict(field_width_mm=22, field_height_mm=75), dict(field_width_mm=90, field_height_mm=33)]:
            with self.assertRaises(ValidationError):
                validate_wafer({**flat, **extra})
        self.assertFalse(outside_zone((-200, -37000, 200, 10), flat))
        self.assertTrue(outside_zone((-200, -37000.001, 200, 10), flat))
        self.assertFalse(outside_zone((-11000, -16500, 11000, 16500), field))
        self.assertTrue(outside_zone((-11000, -16500, 11000.001, 16500), field))
        for wafer, xy in [(flat, (0, -38000)), (field, (12000, 0)), (field, (0, 17000))]:
            plan = dict(state["plan"], wafer=wafer, chips=[chip(state["catalog"][0], xy=xy)])
            self.assertIn("OUTSIDE", {i["code"] for i in self.act("check", plan)["issues"]})
            with self.assertRaises(ValidationError):
                self.act("preview", plan)
        for wafer in (flat, field):
            plan = dict(state["plan"], wafer=wafer)
            arr = self.act("arrange", plan, mode="once")
            self.assertFalse(arr["issues"])
            draft = self.act("save", arr["plan"])
            self.assertEqual(draft["plan"]["wafer"], self.ws.init()["plan"]["wafer"])
            self.assertEqual(wafer, draft["plan"]["wafer"])

    def test_unfilled_readback_measures_the_file_once_and_rechecks_export(self):
        from unittest.mock import patch
        from wafer_studio import fill
        from wafer_studio.fill import engine
        from scripts.audit.check_export import check_export
        base = self.sources()["plan"]
        plan = self.act("arrange", base, mode="once")["plan"]
        plan["fill"]["measure_layers"] = [[1, 3], [900, 0]]
        with patch.object(engine, "_measure_coverage", wraps=engine._measure_coverage) as measure:
            pv = self.act("preview", plan)
            self.assertEqual(measure.call_count, 1)
            self.assertTrue(pv["readback"]["coverage_checked"])
            self.assertEqual([row["layer"] for row in pv["coverage"]["by_layer"]], [[1, 3], [900, 0]])
            delivery = self.act("export", plan, preview_sha256=pv["preview_sha256"])
            self.assertEqual(measure.call_count, 3)  # export and independent verify
        folder = self.ws.exports / delivery["artifacts"][0]["url"].split("/")[-2]
        manifest = folder / "manifest.json"
        meta = json.loads(manifest.read_bytes())
        self.assertEqual(meta["coverage"], pv["coverage"])
        # Compare to the regular fill module on another copy of the exact GDS.
        duplicate = self.root / "no-fill.gds"
        result = fill.process(folder / "wafer.gds", duplicate, plan=plan, context=meta["context"])
        self.assertEqual(result["coverage"], pv["coverage"])
        self.assertEqual(duplicate.read_bytes(), (folder / "wafer.gds").read_bytes())
        self.assertTrue(check_export(manifest, self.ws.inputs, require_all=True)["ok"])

    def test_unfilled_readback_rejects_changed_bytes_or_missing_coverage(self):
        from unittest.mock import patch
        from wafer_studio import artifacts, fill
        plan = self.act("arrange", self.sources()["plan"], mode="once")["plan"]
        inspect = artifacts.inspect_gds

        def append_after_read(path, *args, **kwargs):
            result = inspect(path, *args, **kwargs)
            with path.open("ab") as stream:
                stream.write(b"changed")
            return result

        with patch.object(artifacts, "inspect_gds", side_effect=append_after_read):
            with self.assertRaises(ValidationError) as error:
                self.act("preview", plan)
            self.assertEqual(error.exception.code, "READBACK_MISMATCH")
        with patch.object(fill, "inspect_gds", return_value={"coverage": None}):
            with self.assertRaises(ValidationError) as error:
                self.act("preview", plan)
            self.assertEqual(error.exception.code, "READBACK_MISMATCH")
        self.assertFalse(self.ws.previews)
        self.assertFalse(list(self.ws.exports.iterdir()))

    def test_flat_and_rectangle_boundaries_fill_and_readback(self):
        from scripts.audit.check_export import check_export
        from wafer_studio.model import usable_area
        base = self.sources()["plan"]
        flat = dict(diameter_mm=10, flat_length_mm=6, edge_exclusion_mm=0.5, gap_um=50)
        for wafer in (flat, dict(flat, field_width_mm=4, field_height_mm=6)):
            plan = dict(base, wafer=wafer, fill=dict(enabled=True, pattern="diagonal", pitch_um=280))
            for mode in ("once", "fill", "balanced"):
                arranged = self.act("arrange", plan, mode=mode)
                self.assertFalse(arranged["issues"])
                self.assertGreater(arranged["stats"]["placed"], 1)
            plan = arranged["plan"]
            pv = self.act("preview", plan)
            changed = deepcopy(plan)
            changed["wafer"]["flat_length_mm"] = 5
            with self.assertRaises(ConflictError):
                self.act("export", changed, preview_sha256=pv["preview_sha256"])
            delivery = self.act("export", plan, preview_sha256=pv["preview_sha256"])
            folder = self.ws.exports / delivery["artifacts"][0]["url"].split("/")[-2]
            manifest = folder / "manifest.json"
            meta = json.loads(manifest.read_bytes())
            self.assertTrue(verify_export(manifest)["ok"])
            self.assertTrue(check_export(manifest, self.ws.inputs, require_all=True)["ok"])
            self.assertEqual(meta["coverage"]["safe_um2"], usable_area(wafer))
            self.assertGreater(meta["coverage"]["fill_um2"], 0)
            layout = db.Layout()
            layout.read(str(folder / "wafer.gds"))
            top = layout.top_cell()
            def outline(name):
                layer = layout.find_layer(*meta["auxiliary_layers"][name])
                return list(next(top.shapes(layer).each()).path.each_point())
            self.assertEqual(min(p.y for p in outline("physical")), -4000000)
            fill = top.bbox_per_layer(layout.find_layer(*meta["fill_layer"]))
            if "field_width_mm" in wafer:
                self.assertEqual(usable_area(wafer), 24_000_000)
                self.assertEqual(len(outline("safe")), 5)
                self.assertGreaterEqual(fill.bottom, -3000000)
                self.assertLessEqual(fill.top, 3000000)
                self.assertGreaterEqual(fill.left, -2000000)
                self.assertLessEqual(fill.right, 2000000)
            else:
                self.assertEqual(min(p.y for p in outline("safe")), -3500000)
                self.assertGreaterEqual(fill.bottom, -3500000)

            # Re-bind the changed file digest to force both readers to inspect the outline itself.
            from scripts.audit.check_export import AuditError
            from wafer_studio.model import digest, file_hash
            layer = layout.find_layer(*meta["auxiliary_layers"]["safe"])
            top.shapes(layer).clear()
            top.shapes(layer).insert(db.Path([db.Point(0, 0), db.Point(1, 1), db.Point(0, 0)], 1))
            layout.write(str(folder / "wafer.gds"))
            meta["artifacts"]["wafer.gds"] = file_hash(folder / "wafer.gds")
            meta.pop("manifest_sha256")
            meta["manifest_sha256"] = digest(meta)
            manifest.write_text(json.dumps(meta), encoding="utf-8")
            with self.assertRaisesRegex(ValidationError, "outline"):
                verify_export(manifest)
            with self.assertRaisesRegex(AuditError, "boundary"):
                check_export(manifest, self.ws.inputs, require_all=True)

    def test_validation_and_output(self):
        state = self.sources()
        self.assertEqual(len(state["catalog"]), 2)
        self.assertEqual(state["catalog"][0]["source_sha256"], state["catalog"][1]["source_sha256"])
        self.assertEqual(state["catalog"][0]["layers"], [[1, 3], [12, 2], [900, 0]])
        plan = state["plan"]
        plan["wafer"]["diameter_mm"] = 3
        plan["wafer"]["edge_exclusion_mm"] = 0
        for strategy in ("family_center", "wide_center"):
            plan["strategy"] = strategy
            response = self.act("arrange", plan, mode="once")
            self.assertEqual(response["stats"]["unplaced"], 0)
            self.assertEqual(response["issues"], [])
            self.assertEqual({c["raw_source"] for c in response["plan"]["chips"]},
                             {"group A/part.gds", "group B/part.gds"})
        plan = response["plan"]
        self.assertAlmostEqual(response["stats"]["remaining_area_um2"] + response["stats"]["used_area_um2"],
                               response["stats"]["safe_area_um2"])
        plan["styles"] = [dict(raw_source=state["catalog"][1]["raw_source"],
                               source_sha256=state["catalog"][1]["source_sha256"],
                               color="#c09abc", tags=["prototype", "prototype"])]
        plan["chips"][0]["color"] = "#001234"
        plan["chips"][0]["tags"] = ["旋转"]
        plan["chips"][0]["rot"] = 2
        saved = self.act("save", plan)
        self.assertEqual(saved["plan"]["styles"][0]["color"], "#C09ABC")
        self.assertEqual(saved["plan"]["styles"][0]["tags"], ["prototype"])
        self.assertEqual(saved["plan"], Workspace(self.ws.root, self.root).init()["plan"])
        with self.assertRaises(ConflictError):
            self.ws.action("save", dict(plan=plan, base_sha256=state["base_sha256"]))

        preview = self.act("preview", saved["plan"])
        changed = deepcopy(saved["plan"])
        changed["styles"][0]["tags"].append("updated")
        with self.assertRaisesRegex(ConflictError, "stale"):
            self.act("export", changed, preview_sha256=preview["preview_sha256"])
        changed = deepcopy(saved["plan"])
        changed["wafer"]["edge_exclusion_mm"] = 0.01
        with self.assertRaisesRegex(ConflictError, "stale"):
            self.act("export", changed, preview_sha256=preview["preview_sha256"])

        delivery = self.act("export", saved["plan"], preview_sha256=preview["preview_sha256"])
        export = self.ws.exports / delivery["artifacts"][-1]["url"].split("/")[-2]
        manifest_path = export / "manifest.json"
        self.assertEqual(verify_export(manifest_path)["instances"], 2)
        manifest = json.loads(manifest_path.read_bytes())
        self.assertNotIn([900, 0], manifest["auxiliary_layers"].values())
        self.assertEqual(json.loads((export / "layout.wafer.json").read_bytes()), saved["plan"])

        # Independently compare the original and each inverse transformed
        # reference. Skip auxiliary layers by traversing the wrapper only.
        result = db.Layout()
        result.read(str(export / "wafer.gds"))
        for row in manifest["placements"]:
            original = db.Layout()
            original.read(str(self.ws.inputs / row["raw_source"]))
            wrapped = result.cell(row["cell"])
            instance = next(wrapped.each_inst())
            self.assertEqual(instance.trans.rot, row["rot"])
            self.assertFalse(instance.trans.is_mirror())
            for pair in ((1, 3), (900, 0)):
                source_region = db.Region(original.top_cell().begin_shapes_rec(original.find_layer(*pair)))
                merged = db.Region(wrapped.begin_shapes_rec(result.find_layer(*pair))).transformed(
                    instance.trans.inverted()
                )
                self.assertTrue((source_region ^ merged).is_empty())
            self.assertEqual(len(list(instance.cell.each_inst())), 1)
            iterator = wrapped.begin_shapes_rec(result.find_layer(12, 2))
            self.assertEqual(iterator.shape().text.string, "fixture")

        (export / "placements.csv").write_bytes(b"changed")
        with self.assertRaisesRegex(ValidationError, "hash differs"):
            verify_export(manifest_path)

    def test_negative_inputs_and_revision(self):
        state = self.sources()
        original = self.ws.inputs / state["catalog"][0]["raw_source"]
        bad = self.root / "bad.gds"
        fixture(bad, roots=2)
        with self.assertRaisesRegex(ValidationError, "exactly one"):
            self.ws.import_files([("bad.gds", bad.read_bytes())])
        with self.assertRaisesRegex(ValidationError, "GDSII"):
            self.ws.import_files([("bad.gds", b"not gds")])
        for raw in ("../escape.gds", "C:/escape.gds", "dir\\escape.gds", "NUL.gds"):
            with self.assertRaises(ValidationError):
                self.ws.import_files([(raw, original.read_bytes())])
        with self.assertRaises(ConflictError):
            self.ws.import_files([(state["catalog"][0]["raw_source"], original.read_bytes())])
        plan = state["plan"]
        self.assertEqual(self.act("check", plan)["stats"]["used_area_um2"], 0)
        plan["chips"] = [chip(state["catalog"][0])]
        preview = self.act("preview", plan)
        original.write_bytes(fixture(bad, width=1100000))
        result = self.act("check", preview["plan"])
        self.assertIn("SOURCE_CHANGED", {p["code"] for p in result["issues"]})
        self.assertIsNone(result["stats"]["used_area_um2"])
        with self.assertRaises(ValidationError) as failure:
            self.act("export", preview["plan"], preview_sha256=preview["preview_sha256"])
        self.assertEqual(failure.exception.code, "SOURCE_CHANGED")
        for settings in ({"diameter_mm": False}, {"gap_um": -1}, {"gap_um": float("inf")},
                         {"edge_exclusion_mm": 50}, {"diameter_mm": 0}):
            invalid = deepcopy(plan)
            invalid["wafer"].update(settings)
            with self.assertRaises(ValidationError):
                self.act("check", invalid)

    def test_platform_streets_access_and_keepouts(self):
        data = fixture(self.ws.inputs / "channel.gds", width=1000000)
        state = self.ws.init()
        device = state["catalog"][0]
        plan = state["plan"]
        plan["wafer"]["gap_um"] = 0
        plan["platform"] = dict(id="custom", allowed_rots=[0, 1], street_x_um=160, street_y_um=60,
                                optical_um=200, keepouts=[],
                                devices=[dict(raw_source=device["raw_source"],
                                              source_sha256=sha256(data).hexdigest(),
                                              access=[dict(kind="optical", side="W", span_um=[-30, 30])])])
        plan["chips"] = [chip(device, rot=1), chip(device, xy=(1160, 0), identifier="die-2")]
        self.assertEqual(self.act("check", plan)["stats"]["platform_violations"], 0)
        plan["chips"][0]["rot"] = 0
        plan["platform"]["optical_um"] = 0
        self.assertEqual(self.act("check", plan)["stats"]["platform_violations"], 0)
        plan["chips"][1]["x"] -= 0.001
        self.assertIn("STREET_CLEARANCE", {i["code"] for i in self.act("check", plan)["issues"]})
        plan["chips"][0]["rot"] = 1
        plan["platform"]["optical_um"] = 200
        plan["chips"][1]["x"], plan["chips"][1]["y"] = 0, -850
        self.assertIn("ACCESS_BLOCKED", {i["code"] for i in self.act("check", plan)["issues"]})
        plan["chips"][0]["rot"] = 2
        self.assertIn("ROTATION_FORBIDDEN", {i["code"] for i in self.act("check", plan)["issues"]})
        plan["chips"] = [chip(device)]
        plan["platform"]["keepouts"] = [dict(id="blocked", box=[-20, -30, 20, 30])]
        self.assertIn("KEEPOUT", {i["code"] for i in self.act("check", plan)["issues"]})
        result = self.act("arrange", plan, mode="once")
        self.assertEqual(result["stats"]["platform_violations"], 0)
        self.assertEqual(result["stats"]["placed"], 1)
        self.assertEqual({p["id"] for p in profiles()}, {"generic", "sin", "sio2", "soi", "inp", "ln", "hybrid"})

    def test_preserves_fine_source_grid(self):
        fixture(self.ws.inputs / "fine.gds", dbu=0.0005)
        state = self.ws.init()
        state["plan"]["chips"] = [chip(state["catalog"][0], rot=3)]
        response = self.act("preview", state["plan"])
        result = self.act("export", response["plan"], preview_sha256=response["preview_sha256"])
        directory = self.ws.exports / result["artifacts"][-1]["url"].split("/")[-2]
        self.assertEqual(verify_export(directory / "manifest.json")["dbu_um"], 0.0005)
