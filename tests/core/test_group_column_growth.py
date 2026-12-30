"""Exercise automatic column growth through the backend group operations."""

from copy import deepcopy
from http.client import HTTPConnection
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Thread
import unittest

import klayout.db as db

from wafer_studio.groups import group_action
from wafer_studio.model import ValidationError
from wafer_studio.server import Server
from wafer_studio.workspace import Workspace


def column(identifier, left, right, *, bottom=-150, top=450):
    return dict(id=identifier, name=identifier, x0=left, x1=right, y0=bottom, y1=top)


class GroupColumnTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(prefix="group-column-")
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.ws = Workspace(root / "work", root)
        layout = db.Layout()
        layout.dbu = .001
        # Odd DBU widths and heights allow half-grid requested centers.
        layout.create_cell("DIE").shapes(layout.layer(1, 0)).insert(db.Box(0, 0, 200001, 100001))
        source = root / "source.gds"
        layout.write(str(source))
        self.ws.import_files([("fixture.gds", source.read_bytes())])
        initial = self.ws.init()
        self.blank = initial["plan"]
        self.base = initial["base_sha256"]
        self.catalog = initial["catalog"]
        self.binding = {key: self.catalog[0][key] for key in ("raw_source", "source_sha256")}

    def chip(self, id_, x, y, col, rot=0):
        return dict(self.binding, id=id_, x=x, y=y, rot=rot, col_id=col)

    def group(self, id_, a, b, dx, dy, rot=0):
        return dict(id=id_, name=id_, x_um=a["x"], y_um=a["y"], rot=rot, members=[
            dict(self.binding, chip_id=a["id"], dx_um=0, dy_um=0, rot=(a["rot"] - rot) % 4),
            dict(self.binding, chip_id=b["id"], dx_um=dx, dy_um=dy, rot=(b["rot"] - rot) % 4),
        ])

    def check(self, plan):
        return self.ws.action("check", {"plan": plan, "base_sha256": self.base})

    def assert_clear(self, plan):
        issues = self.check(plan)["issues"]
        self.assertEqual(issues, [])

    def run_group(self, plan, **payload):
        return group_action(plan, payload, self.catalog)["plan"]

    def bilateral(self, rotated=False, gap=100):
        if rotated:
            a = self.chip("a", 0, 0, "B", 1)
            b = self.chip("b", 0, 301, "B", 1)
            middle = column("B", -51, 51)
            left_x, right_x, rotations = -251.001, 251.001, 0
        else:
            a = self.chip("a", 0, 0, "B")
            b = self.chip("b", 301, 0, "B")
            middle = column("B", -101, 402)
            left_x, right_x, rotations = -321.001, 610.002, 0
        left_edge = left_x + self.catalog[0]["w"] / 2 + .001
        right_edge = right_x - self.catalog[0]["w"] / 2 - .001
        left = self.chip("left", left_x, 0, "A", rotations)
        right = self.chip("right", right_x, 0, "C", rotations)
        cap = self.chip("cap", right_x, 301, "C", rotations)
        return dict(self.blank, wafer=dict(self.blank["wafer"], gap_um=gap),
                    chips=[a, b, left, right, cap],
                    groups=[self.group("active", a, b, 301, 0, 1 if rotated else 0),
                            self.group("neighbor", right, cap, 0, 301)],
                    col_boxes=[column("A", -800, left_edge), middle, column("C", right_edge, 1200)])

    def test_edit_and_rotate_keep_the_wafer_gap_on_both_sides_and_move_neighbor_group_rigidly(self):
        for rotated in (False, True):
            with self.subTest(rotated=rotated):
                before = self.bilateral(rotated)
                self.assert_clear(before)
                if rotated:
                    out = self.run_group(before, action="rotate", group_id="active", rot=0)
                else:
                    out = self.run_group(before, action="edit", group_id="active",
                                         members=[dict(chip_id="a", dx_um=-300), dict(chip_id="b", dx_um=600)])
                result = self.check(out)
                self.assertEqual(result["issues"], [], (out["col_boxes"], result["issues"]))
                self.assertEqual(out["groups"][0]["x_um"], 0)
                left, _, right = out["col_boxes"]
                self.assertAlmostEqual(left["x1"] - left["x0"], before["col_boxes"][0]["x1"] - before["col_boxes"][0]["x0"])
                self.assertAlmostEqual(right["x1"] - right["x0"], before["col_boxes"][2]["x1"] - before["col_boxes"][2]["x0"])
                self.assertEqual(out["groups"][1]["members"], before["groups"][1]["members"])
                self.assertEqual([row["col_id"] for row in out["chips"]], ["B", "B", "A", "C", "C"])
                self.assertAlmostEqual(out["chips"][3]["x"], out["chips"][4]["x"])
                self.assertAlmostEqual(out["groups"][1]["x_um"] - before["groups"][1]["x_um"],
                                       right["x0"] - before["col_boxes"][2]["x0"])

    def test_moving_into_a_column_does_not_shift_the_group_with_its_former_column(self):
        a = self.chip("a", 650, 0, "C")
        b = self.chip("b", 951, 0, "C")
        neighbor = self.chip("neighbor", 951, 301, "C")
        before = dict(self.blank, wafer=dict(self.blank["wafer"], gap_um=100), chips=[a, b, neighbor],
                      groups=[self.group("active", a, b, 301, 0)],
                      col_boxes=[column("B", -100, 200), column("C", 549, 1100)])
        self.assert_clear(before)
        out = self.run_group(before, action="move", group_id="active", col_id="B", x_um=200)
        self.assertEqual([out["groups"][0]["x_um"], out["chips"][0]["x"], out["chips"][1]["x"]],
                         [200, 200, 501], out["col_boxes"])
        self.assertEqual([row["col_id"] for row in out["chips"]], ["B", "B", "C"])
        self.assertGreater(out["chips"][2]["x"], before["chips"][2]["x"])
        self.assert_clear(out)

    def test_merge_keeps_the_free_group_anchor_frame_geometry_and_draft(self):
        before = self.bilateral()
        before["groups"] = [before["groups"][1]]
        with Server(self.ws) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            conn = HTTPConnection("127.0.0.1", server.server_port, timeout=3)
            try:
                conn.request("POST", "/api/group", json.dumps(dict(plan=before, action="merge_horizontal",
                             chip_ids=["b", "a"])), {"Content-Type": "application/json", "Origin": server.origin,
                                                    "X-Wafer-Token": server.token})
                reply = conn.getresponse()
                result = json.loads(reply.read())
                self.assertEqual(reply.status, 200, result)
            finally:
                conn.close()
                server.shutdown()
                thread.join(3)
        out = result["plan"]
        self.assertEqual(out["col_boxes"], before["col_boxes"])
        self.assertEqual(out["chips"][2:], before["chips"][2:])
        self.assertEqual([row["col_id"] for row in out["chips"][:2]], [None, None])
        self.assertEqual(out["groups"][-1]["x_um"], before["chips"][0]["x"])
        self.assertEqual(self.ws.init()["base_sha256"], self.base)
        self.assert_clear(out)

    def test_inset_unrelated_y_and_zero_gap_need_only_the_original_frame_translation(self):
        for scenario in ("inset", "different_y", "zero_gap"):
            with self.subTest(scenario=scenario):
                before = self.bilateral(gap=0 if scenario == "zero_gap" else 100)
                if scenario == "inset":
                    for row in before["chips"][3:]:
                        row["x"] += 125
                    before["groups"][1]["x_um"] += 125
                if scenario == "different_y":
                    for row in before["chips"][3:]:
                        row["y"] += 250
                    before["col_boxes"][2]["y1"] += 250
                    before["groups"][1]["y_um"] += 250
                self.assert_clear(before)
                out = self.run_group(before, action="edit", group_id="active", members=[dict(chip_id="b", dx_um=600)])
                self.assertEqual(out["col_boxes"][0], before["col_boxes"][0])
                self.assertAlmostEqual(out["col_boxes"][2]["x0"], out["col_boxes"][1]["x1"])
                self.assert_clear(out)

    def test_spacing_propagates_past_an_empty_frame_to_a_second_neighbor(self):
        before = self.bilateral()
        width = self.catalog[0]["w"]
        near = before["chips"][3]
        before["col_boxes"][2]["x1"] = near["x"] + width / 2 + .001
        far_left = near["x"] + width / 2 + 100.005
        before["col_boxes"].extend([column("Empty", 450, 455), column("D", far_left, 1500)])
        before["chips"].append(self.chip("far", far_left + width / 2 + .001, 0, "D"))
        self.assert_clear(before)
        out = self.run_group(before, action="edit", group_id="active", members=[dict(chip_id="b", dx_um=600)])
        columns = {record["id"]: record for record in out["col_boxes"]}
        self.assertAlmostEqual(columns["Empty"]["x0"], columns["B"]["x1"])
        increase_near = out["chips"][3]["x"] - before["chips"][3]["x"]
        increase_far = out["chips"][-1]["x"] - before["chips"][-1]["x"]
        self.assertAlmostEqual(increase_far, increase_near, delta=.01)
        self.assert_clear(out)

    def test_diagonal_clearance_does_not_force_a_full_horizontal_gap(self):
        before = self.bilateral()
        for row in before["chips"][3:]:
            row["y"] += 180
        before["groups"][1]["y_um"] += 180
        before["col_boxes"][2]["y1"] += 180
        self.assert_clear(before)
        out = self.run_group(before, action="edit", group_id="active", members=[dict(chip_id="b", dx_um=600)])
        self.assert_clear(out)
        actual_x = out["chips"][3]["x"] - out["chips"][1]["x"] - self.catalog[0]["w"]
        self.assertAlmostEqual(actual_x, 60, delta=.01)
        preview = self.ws.action("preview", {"plan": out, "base_sha256": self.base})
        self.assertTrue(preview["preview_sha256"])

    def test_no_growth_preserves_manual_widths_and_unrelated_issues(self):
        before = self.bilateral()
        before["col_boxes"][1]["x1"] += 25
        before["chips"].append(self.chip("out", 100000, 0, None))
        before["chips"].append(self.chip("overlap", 0, 0, None))
        original = deepcopy(before)
        out = self.run_group(before, action="edit", group_id="active", name="Renamed")
        self.assertEqual(before, original)
        self.assertEqual(out["col_boxes"], original["col_boxes"])
        self.assertEqual(out["chips"], original["chips"])
        self.assertEqual({row["code"] for row in self.check(out)["issues"]}, {"OVERLAP", "OUTSIDE"})


    def test_group_api_rejects_the_two_public_free_die_conflicts_without_committing(self):
        raw = "SiN/ring-bank.gds"
        example = Path(__file__).resolve().parents[2] / "examples/gds" / raw
        self.ws.import_files([(raw, example.read_bytes())])
        self.catalog = self.ws.init()["catalog"]
        device = next(item for item in self.catalog if item["raw_source"] == raw)
        self.binding = {key: device[key] for key in ("raw_source", "source_sha256")}
        chips = [self.chip("C001", 0, 0, "B"), self.chip("C002", 5895, 0, "B"),
                 self.chip("C003", 11790, 0, "C"), self.chip("C004", 17595, 0, None)]
        plan = dict(self.blank, wafer=dict(self.blank["wafer"], gap_um=100), chips=chips,
                    groups=[self.group("G1", *chips[:2], 5895, 0)],
                    col_boxes=[column("B", -2857.5, 8752.5, bottom=-5000, top=5000),
                               column("C", 8940.5, 14639.5, bottom=-5000, top=5000)])
        saved = self.ws.action("save", {"plan": plan, "base_sha256": self.base})
        base = saved["base_sha256"]
        plan = saved["plan"]
        disk = self.ws.plan_path.read_bytes()
        preview = self.ws.action("preview", {"plan": plan, "base_sha256": base})["preview_sha256"]
        original = deepcopy(plan)
        with Server(self.ws) as server:
            thread = Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                for offset, code in ((6035, "GAP"), (6155, "OVERLAP")):
                    with self.subTest(offset=offset):
                        conn = HTTPConnection("127.0.0.1", server.server_port, timeout=3)
                        try:
                            payload = dict(plan=plan, action="edit", group_id="G1",
                                           members=[dict(chip_id="C002", dx_um=offset)])
                            conn.request("POST", "/api/group", json.dumps(payload), {
                                "Content-Type": "application/json", "Origin": server.origin,
                                "X-Wafer-Token": server.token,
                            })
                            reply = conn.getresponse()
                            detail = json.loads(reply.read())
                            if reply.status == 200:
                                bad = self.ws.action("check", {"plan": detail["plan"], "base_sha256": base})
                                self.fail(f"Group API accepted {offset}: {bad['stats']}")
                            self.assertEqual(reply.status, 422, detail)
                            self.assertEqual(detail["code"], "COLUMN_GROWTH_CONFLICT")
                            issue = detail["issues"][0]
                            self.assertEqual((issue["code"], set(issue["ids"])), (code, {"C003", "C004"}))
                            self.assertEqual(self.ws.plan_path.read_bytes(), disk)
                            self.assertEqual(self.ws.init()["base_sha256"], base)
                        finally:
                            conn.close()
            finally:
                server.shutdown()
                thread.join(3)
        self.assertEqual(plan, original)
        self.assertEqual(self.ws.action("preview", {"plan": plan, "base_sha256": base})["preview_sha256"], preview)

    def test_rotate_and_form_existing_column_reject_automatic_obstruction(self):
        rotated = self.bilateral(rotated=True)
        rotated["chips"].append(self.chip("free", 600, 0, None))
        self.assert_clear(rotated)
        free_group = self.bilateral()
        free_group["col_boxes"][1]["x1"] = 300
        free_group["col_boxes"][2]["x0"] = 350
        for chip in free_group["chips"][:2]:
            chip["col_id"] = None
        free_group["chips"].append(self.chip("free", 920, 0, None))
        self.assert_clear(free_group)
        for plan, action in [(rotated, dict(action="rotate", rot=0)),
                             (free_group, dict(action="form_col", col_id="B"))]:
            with self.subTest(action=action):
                original = deepcopy(plan)
                with self.assertRaises(ValidationError) as raised:
                    self.run_group(plan, group_id="active", **action)
                self.assertEqual(raised.exception.code, "COLUMN_GROWTH_CONFLICT")
                self.assertIn("free", raised.exception.issues[0]["ids"])
                self.assertEqual(plan, original)

    def test_unrelated_existing_overlap_and_explicit_offset_stay_diagnosable(self):
        before = self.bilateral()
        before["chips"].extend([self.chip("manual1", -2000, 0, None), self.chip("manual2", -2000, 0, None)])
        # The right frame already covers b's edited envelope. Only the left
        # side grows. The explicit edit toward the right remains diagnosable.
        before["col_boxes"][1]["x1"] = 475
        out = self.run_group(before, action="edit", group_id="active",
                             members=[dict(chip_id="a", dx_um=-300), dict(chip_id="b", dx_um=365)])
        issues = {frozenset(issue["ids"]): issue["code"] for issue in self.check(out)["issues"]}
        self.assertEqual(issues[frozenset(("manual1", "manual2"))], "OVERLAP")
        self.assertEqual(issues[frozenset(("b", "right"))], "GAP")
        self.assertEqual(out["chips"][-2:], before["chips"][-2:])
        split = self.run_group(out, action="split", group_id="active")
        self.assertEqual(out["chips"], split["chips"])
        self.assertEqual(self.check(split)["issues"], self.check(out)["issues"])
