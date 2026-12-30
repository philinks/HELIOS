"""Disk readback regressions, with one deliberate local fault per fixture."""

from __future__ import annotations

import copy
import hashlib
import json
import math
from pathlib import Path
import shutil
import sys
import tempfile
import unittest

import klayout.db as db


ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts" / "audit"))
from check_device_geometry import (  # noqa: E402
    Result, audit_array, audit_device, audit_file, audit_flat_preview, audit_mmi_joints,
    audit_hierarchy_preview, distance_interval, expected_flat_preview, read_gds, region, topology,
)
from check_examples import audit_other_libraries, check_access_shapes  # noqa: E402


def layout_with_top():
    layout = db.Layout()
    layout.dbu = 0.001
    return layout, layout.create_cell("TEACHING_TEST")


def guide(top, points, width=1.0):
    scaled = [db.Point(round(x * 1000), round(y * 1000)) for x, y in points]
    return top.shapes(top.layout().layer(1, 0)).insert(db.Path(scaled, round(width * 1000)))


def box(top, coordinates, layer=(1, 0)):
    return top.shapes(top.layout().layer(*layer)).insert(
        db.Box(*(round(v * 1000) for v in coordinates)))


def fixture_face(x, y, is_port=False):
    data = {"polyline_um": [[x, -40], [x, 180]], "embed_um": [1.999, 2.001],
            "width_um": 1, "axis": [1, 0]}
    if is_port:
        data["terminals_um"] = [[x - 60 if x < 0 else x + 60, y]]
    return data


def fixture_array(change=None):
    layout, top = layout_with_top()
    box(top, (-40, -40, 0, 180))
    box(top, (500, -40, 540, 180))
    contract = {"left": {"array": fixture_face(0, 0), "port": fixture_face(-40, -15, True)},
                "right": {"array": fixture_face(500, 0), "port": fixture_face(540, -15, True)},
                "delta_um": 4, "gap_um": 0.01, "max_chord_um": 300}
    if change == "side":
        # Connect through the bottom of the left FPR, still with area/enclosure.
        guide(top, [(-100, -69), (-22, -69), (-20, -68.8), (-20, -38)])
    else:
        guide(top, [(-100, -15 if change != "port" else -14), (-38, -15)])
    guide(top, [(538, -15), (600, -15)])
    for i in range(3):
        if change == "arm" and i == 1:
            continue
        extra = 4 * (i + 1) + (0.5 if change == "delta" and i == 1 else 0)
        elevation = math.sqrt((160 + extra / 2)**2 - 160**2)
        y = 50 * i
        if change == "short" and i == 1:
            y = 0.8
        guide(top, [(-2, y), (50, y), (210, y + elevation), (290, y + elevation),
                    (450, y), (502, y)])
    return layout, top, contract


class DeviceGeometry(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="helios-geometry-")
        self.addCleanup(self.tmp.cleanup)
        self.directory = Path(self.tmp.name)

    def reread(self, layout):
        path = self.directory / "fixture.gds"
        layout.write(str(path))
        return read_gds(path)

    def has_code(self, result, code):
        self.assertIn(code, {finding.code for finding in result.findings}, result.findings)
        print(f"{result.source}: {code}", flush=True)

    def check_array(self, change):
        layout, _, contract = fixture_array(change)
        read_layout, top = self.reread(layout)
        result = Result(f"fixture-array-{change or 'good'}")
        audit_array(top, (3, 1, 1), contract, result)
        return result, topology(region(top, (1, 0))), contract

    def test_good_array_uses_clipped_lengths(self):
        result, measured, _ = self.check_array(None)
        self.assertEqual(result.findings, [])
        self.assertEqual(measured, (1, 2))
        for i, row in enumerate(result.metrics["arms_in_face_order"], 1):
            self.assertAlmostEqual(row["length_um"], 500 + i * 4, delta=0.001)
            self.assertEqual(row["left"]["point_um"][0], 0)
            self.assertEqual(row["right"]["point_um"][0], 500)
        self.assertEqual([entry["side"] for entry in result.metrics["ports"]], [0, 1])

    def test_array_targeted_damage(self):
        for change, code in (("arm", "ARM_COUNT"), ("side", "FPR_WRONG_FACE"),
                             ("delta", "ARM_DELTA"), ("short", "PATH_SHORT_OR_GAP"),
                             ("port", "PORT_MOVED")):
            with self.subTest(change=change):
                result, measured, _ = self.check_array(change)
                self.has_code(result, code)
                if change in {"side", "delta", "port"}:
                    self.assertEqual(measured, (1, 2), "mutation should preserve global topology")

    def test_displaced_arc_vertex_cannot_pass(self):
        key = "gds/SOI/awg-schematic.gds"
        path = ROOT / "examples" / key
        layout, top = read_gds(path)
        unit = next(top.each_inst()).cell
        layer = layout.find_layer(1, 0)
        shape = next(s for s in unit.shapes(layer).each() if s.is_polygon())
        points = list(shape.polygon.each_point_hull())
        i = len(points)//2+1
        points[i] = points[i]+db.Vector(20, 0)
        shape.polygon = db.Polygon(points)
        dest = self.directory / key
        dest.parent.mkdir(parents=True)
        layout.write(str(dest))
        result = audit_file(self.directory, key)
        self.has_code(result, "FPR_CIRCLE")

    def test_geometry_without_design_target_cannot_pass(self):
        layout, _, _ = fixture_array()
        read_layout, top = self.reread(layout)
        result = Result("fixture-without-contract")
        audit_array(top, (3, 1, 1), None, result)
        self.has_code(result, "AWG_CONTRACT")

    def test_pair_separation_brackets_diagonal_corner_clearance(self):
        first = db.Region(db.Box(0, 0, 100, 100))
        second = db.Region(db.Box(103, 104, 200, 200))
        self.assertEqual(distance_interval(first, second), (0.005, 0.006))
        touching = db.Region(db.Box(100, 100, 200, 200))
        self.assertEqual(distance_interval(first, touching), (0.0, 0.0))

    def test_ring_closed_positive_and_open_or_intersecting_negatives(self):
        for change in (None, "open", "bus", "seam"):
            with self.subTest(change=change):
                layout, top = layout_with_top()
                layer = layout.layer(1, 0)
                radius = 30
                points = [(radius * math.cos(math.tau * i / 160),
                           radius * math.sin(math.tau * i / 160)) for i in range(161)]
                if change == "seam":
                    guide(top, points, 1)
                elif change == "open":
                    guide(top, points[4:], 1)
                else:
                    outer = db.Region(db.Polygon([db.Point(round(30500 * x / radius),
                                   round(30500 * y / radius)) for x, y in points[:-1]]))
                    inner = db.Region(db.Polygon([db.Point(round(29500 * x / radius),
                                   round(29500 * y / radius)) for x, y in points[:-1]]))
                    top.shapes(layer).insert(outer - inner)
                guide(top, [(-80, -34 if change != "bus" else -22),
                            (80, -34 if change != "bus" else -22)])
                guide(top, [(-80, 34), (80, 34)])
                read_layout, top = self.reread(layout)
                result = Result("showcase/Ring.gds")
                audit_device(top, result, (3, 1))
                if change is None:
                    self.assertEqual(result.findings, [])
                else:
                    expected = {"open": "RING_OPEN", "bus": "RING_BUS_CONTACT", "seam": "RING_SEAM"}
                    self.has_code(result, expected[change])
                    if change == "seam":
                        self.assertEqual(result.metrics["components_holes"], (3, 1))

    def test_mmi_cap_defect_keeps_connected_component(self):
        for angled in (False, True):
            with self.subTest(angled=angled):
                layout, top = layout_with_top()
                box(top, (-2, -3, 2, 3))
                guide(top, [(2, 0), (12, 1 if angled else 0)], 0.5)
                read_layout, top = self.reread(layout)
                result = Result("fixture-cap")
                self.assertEqual(topology(region(top, (1, 0))), (1, 0))
                audit_mmi_joints(top, result, 1)
                if angled:
                    self.has_code(result, "MMI_CAP")
                else:
                    self.assertEqual(result.findings, [])

    def test_y_branch_local_neck_preserves_topology(self):
        layout, top = layout_with_top()
        guide(top, [(0, 0), (100, 0)], 3)
        guide(top, [(100, 0), (112, 0)], 1)
        guide(top, [(112, 0), (250, 0)], 3)
        guide(top, [(250, 0), (320, 0), (500, 30), (600, 30)], 3)
        guide(top, [(250, 0), (320, 0), (500, -30), (600, -30)], 3)
        read_layout, top = self.reread(layout)
        result = Result("showcase/Y-branch.gds")
        audit_device(top, result, (1, 0))
        self.assertEqual(result.metrics["components_holes"], (1, 0))
        self.has_code(result, "BRANCH_NECK")

    def test_mpw_row_offset_and_wrong_tooth_layer(self):
        source = ROOT / "examples"
        key = "mpw/gds/MPW/folded-delay.gds"
        native = self.directory / "silicon/gds/SiPh/folded-delay.gds"
        native.parent.mkdir(parents=True)
        shutil.copyfile(source / "silicon/gds/SiPh/folded-delay.gds", native)
        target = self.directory / key
        target.parent.mkdir(parents=True)
        for change, code in ((None, None), ("row", "MPW_ROWS"),
                             ("layer", "MPW_TOOTH"), ("lead", "MPW_PORT_MOVED")):
            with self.subTest(change=change):
                layout, top = read_gds(source / key)
                inst = next(top.each_inst())
                layer = layout.layer(2, 0)
                if change == "row":
                    inst.transform(db.Trans(0, 100))
                elif change == "layer":
                    shape = next(inst.cell.shapes(layer).each())
                    inst.cell.shapes(layout.layer(3, 0)).insert(shape.polygon)
                    shape.delete()
                elif change == "lead":
                    core = layout.find_layer(1, 0)
                    lead = next(shape for shape in inst.cell.shapes(core).each()
                                if shape.is_path() and shape.path.num_points() == 2)
                    lead.transform(db.Trans(0, 15))
                layout.write(str(target))
                result = audit_file(self.directory, key)
                if code:
                    self.has_code(result, code)
                    if change == "layer":
                        self.has_code(result, "MPW_LAYERS")
                else:
                    self.assertEqual(result.findings, [])

    def test_silicon_port_shift_with_same_width_and_port_count(self):
        key = "silicon/gds/SiPh/folded-delay.gds"
        layout, top = read_gds(ROOT / "examples" / key)
        layer = layout.find_layer(1, 0)
        next(top.shapes(layer).each()).transform(db.Trans(0, 15))
        path = self.directory / key
        path.parent.mkdir(parents=True)
        layout.write(str(path))
        result = audit_file(self.directory, key)
        self.has_code(result, "SIPH_PORT_MOVED")
        self.assertEqual({finding.code for finding in result.findings}, {"SIPH_PORT_MOVED"})

    def test_fake_catalog_sha_diagnosed_even_when_gds_unchanged(self):
        source = ROOT / "examples"
        for group in ("gds", "silicon", "mpw", "showcase"):
            shutil.copytree(source / group, self.directory / group)
        path = self.directory / "silicon/catalog.json"
        catalog = json.loads(path.read_text(encoding="utf-8"))
        row = catalog["devices"][0]
        gds_path = self.directory / "silicon/gds" / row["raw_source"]
        self.assertEqual(row["source_sha256"], hashlib.sha256(gds_path.read_bytes()).hexdigest())
        row["source_sha256"] = "a" * 64
        path.write_text(json.dumps(catalog), encoding="utf-8")
        errors = audit_other_libraries(self.directory)
        self.assertEqual(errors, [f"SHA-256 mismatch: silicon/{row['raw_source']}"])
        print(errors[0], flush=True)

    def test_access_offset_preserving_bbox_fails(self):
        layout, top = layout_with_top()
        box(top, (-25, -25, 25, 25))
        port = box(top, (-25, -2, -21, 2), (30, 0))
        row = {"access": [{"kind": "optical", "side": "W", "span_um": [-2, 2]}]}
        errors = []
        check_access_shapes("fixture", row, top, layout, errors)
        self.assertEqual(errors, [])
        port.transform(db.Trans(0, 100))
        check_access_shapes("fixture", row, top, layout, errors)
        self.assertIn("ACCESS_GEOMETRY", errors[0])

    def test_preview_hierarchy_missing_row_detected(self):
        sys.path.insert(0, str(ROOT))
        from wafer_studio.sources import contour_preview, read_path
        path = ROOT / "examples/mpw/gds/MPW/ring-bank.gds"
        layout, top = read_gds(path)
        _, preview = contour_preview(read_path(path))
        complete = Result("expanded-preview")
        audit_hierarchy_preview(top, preview, complete)
        self.assertEqual(complete.findings, [])
        detail = preview["detail"]
        instances = detail["cells"][detail["root"]]["instances"]
        instances.pop()
        truncated = Result("missing-last-row")
        audit_hierarchy_preview(top, preview, truncated)
        self.has_code(truncated, "PREVIEW_HIERARCHY")

    def test_preview_prefix_and_missing_last_layer(self):
        layout, top = layout_with_top()
        child = layout.create_cell("ROW")
        box(child, (-1, -1, 1, 1))
        box(child, (2, 0, 3, 1), (2, 0))
        for y in (0, 15000, 30000):
            top.insert(db.CellInstArray(child.cell_index(), db.Trans(20000, y)))
        box(top, (-10, -10, -6, -6), (10, 0))
        read_layout, top = self.reread(layout)
        actual = [[[x / 1000, y / 1000] for x, y in line]
                  for _, line in expected_flat_preview(top)]
        complete = Result("fixture-complete-preview")
        audit_flat_preview(top, actual, complete)
        self.assertEqual(complete.findings, [])
        truncated = Result("fixture-truncated-preview")
        audit_flat_preview(top, actual[:-2], truncated)
        self.has_code(truncated, "PREVIEW_COVERAGE")
        self.assertIn("2/0: 1", truncated.findings[0].detail)
        self.assertIn("10/0: 1", truncated.findings[0].detail)


if __name__ == "__main__":
    unittest.main(verbosity=2)
