"""Synthetic geometry for the independent full-edge clearance audit."""

from __future__ import annotations

import math
import sys
import tempfile
import unittest
from fractions import Fraction
from pathlib import Path

import klayout.db as kdb

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts" / "audit"))
from check_export import (  # noqa: E402
    FillClearanceError, get_region, independently_measure_coverage, verify_fill,
)
from edge_clearance import clearance_ticks, first_violation, point_distance_squared  # noqa: E402


def polygon(*points):
    return kdb.Polygon([kdb.Point(x, y) for x, y in points])


class EdgeClearance(unittest.TestCase):
    def test_strict_under_equal_and_over(self):
        avoid = kdb.Region(kdb.Box(0, -20, 90, 0))
        for gap in (19, 20, 21):
            with self.subTest(gap=gap):
                fill = kdb.Region(kdb.Box(10, gap, 40, gap + 5))
                result = first_violation(fill, avoid, 20)
                if gap < 20:
                    self.assertEqual(result["distance_squared_dbu2"], [gap**2, 1])
                else:
                    self.assertIsNone(result)

    def test_noninteger_requests_round_up_without_epsilon(self):
        self.assertEqual(clearance_ticks(0.3, 0.1), 3)
        self.assertEqual(clearance_ticks(0.020000000000000004, 0.001), 21)
        self.assertEqual(clearance_ticks(1e-16, 0.001), 1)
        self.assertEqual(clearance_ticks(0, 0.001), 0)
        avoid = kdb.Region(kdb.Box(-10, -10, 10, 0))
        self.assertIsNotNone(first_violation(kdb.Region(kdb.Box(-5, 20, 5, 25)), avoid,
                                             clearance_ticks(0.020001, 0.001)))
        self.assertIsNone(first_violation(kdb.Region(kdb.Box(-5, 21, 5, 25)), avoid,
                                         clearance_ticks(0.020001, 0.001)))

    def test_sub_dbu_deficit_is_exact(self):
        span, clearance = 2_000_003, 42_001
        avoid = kdb.Region(polygon((0, 0), (span, 1), (span, -12), (0, -12)))
        fill = kdb.Region(polygon((3, clearance), (18, clearance + 5), (3, clearance + 7)))
        result = first_violation(fill, avoid, clearance)
        self.assertEqual(result["kind"], "distance")
        exact = Fraction(*result["distance_squared_dbu2"])
        self.assertEqual(exact, Fraction((span * clearance - 3) ** 2, span**2 + 1))
        self.assertLess(exact, clearance**2)
        self.assertGreater(exact, (clearance - 1)**2)

    def test_cross_block_long_edges_and_diagonal_equality(self):
        # A 3-4-5 diagonal through both axes, much longer than a typical tile.
        start, end = (-800_000, -600_000), (960_000, 720_000)
        avoid = kdb.Region(polygon(start, end, (end[0], end[1] - 120), (start[0], start[1] - 120)))
        for clearance, inset in ((500, 0), (500, 1), (499, 0)):
            with self.subTest(clearance=clearance, inset=inset):
                x, y = 280_000 - 300 + inset, 210_000 + 400
                fill = kdb.Region(polygon((x, y), (x - 30, y + 40), (x + 40, y + 65)))
                result = first_violation(fill, avoid, clearance)
                if inset:
                    self.assertEqual(set(result["source_edge_dbu"]), {start, end})
                    self.assertEqual(Fraction(*result["distance_squared_dbu2"]), Fraction(2497**2, 25))
                else:
                    self.assertIsNone(result)

    def test_acute_tip_and_degenerate_endpoint(self):
        avoid = kdb.Region(polygon((0, 0), (-30, 2), (-30, -2)))
        for gap in (9, 10, 11):
            fill = kdb.Region(polygon((gap, 0), (gap + 25, 2), (gap + 25, -2)))
            result = first_violation(fill, avoid, 10)
            self.assertEqual(result is None, gap >= 10)
        self.assertEqual(point_distance_squared((3, 4), ((0, 0), (0, 0))), (25, 1))
        self.assertEqual(point_distance_squared((10, 0), ((0, 0), (3, 0))), (49, 1))

    def test_holes_contact_and_containment(self):
        shape = kdb.Polygon(kdb.Box(0, 0, 100, 100))
        shape.insert_hole(kdb.Box(20, 20, 80, 80))
        avoid = kdb.Region(shape)
        in_hole = kdb.Region(kdb.Box(30, 30, 70, 70))
        self.assertIsNone(first_violation(in_hole, avoid, 10))
        self.assertEqual(first_violation(in_hole, avoid, 11)["distance_squared_dbu2"], [100, 1])
        self.assertEqual(first_violation(kdb.Region(kdb.Box(3, 3, 10, 10)), avoid, 0)["kind"], "overlap")
        contact = kdb.Region(kdb.Box(100, 30, 105, 60))
        self.assertIsNone(first_violation(contact, avoid, 0))
        self.assertEqual(first_violation(contact, avoid, 1)["distance_squared_dbu2"], [0, 1])

    def test_exact_crossing_even_if_boolean_rounds_away_sliver(self):
        avoid = kdb.Region(kdb.Box(0, -20, 20, 0))
        fill = kdb.Region(polygon((1, -1), (20, 19), (19, 20)))
        self.assertTrue((fill & avoid).is_empty())
        result = first_violation(fill, avoid, 0)
        self.assertEqual(result["kind"], "overlap")
        self.assertIn("source_edge_dbu", result)

    def test_rotated_path_and_nested_transform_after_gds_readback(self):
        layout = kdb.Layout()
        layout.dbu = 0.001
        top = layout.create_cell("TOP")
        group = layout.create_cell("GROUP")
        core = layout.create_cell("PATH")
        layer = layout.layer(1, 0)
        core.shapes(layer).insert(kdb.Path([kdb.Point(0, 0), kdb.Point(1000, 0)], 50))
        group.insert(kdb.CellInstArray(core.cell_index(), kdb.ICplxTrans(
            1, math.degrees(math.atan2(3, 4)), False, 500, 700)))
        top.insert(kdb.CellInstArray(group.cell_index(), kdb.Trans(1110, -1600)))
        with tempfile.TemporaryDirectory(prefix="edge-path-") as scratch:
            gds = Path(scratch) / "path.gds"
            layout.write(str(gds))
            actual = kdb.Layout()
            actual.read(str(gds))
        avoid = get_region(actual, actual.top_cell(), (1, 0))
        equal = kdb.Region(polygon((1986, -568), (1980, -560), (1988, -555)))
        self.assertIsNone(first_violation(equal, avoid, 15))
        moved = equal.transformed(kdb.Trans(1, 0))
        result = first_violation(moved, avoid, 15)
        self.assertEqual(Fraction(*result["distance_squared_dbu2"]), Fraction(72**2, 25))

    def test_avoid_layers_are_independent_from_measure_layers(self):
        layout = kdb.Layout()
        layout.dbu = 0.001
        top = layout.create_cell("FILL")
        top.shapes(layout.layer(1, 0)).insert(kdb.Box(-1000, 9000, 1000, 11000))
        top.shapes(layout.layer(2, 0)).insert(kdb.Box(-1000, -500, 1000, 500))
        top.shapes(layout.layer(902, 0)).insert(kdb.Box(-20000, -1000, 20000, 1000))
        boundary = [kdb.Point(round(100000 * math.cos(math.tau * i / 2048)),
                              round(100000 * math.sin(math.tau * i / 2048))) for i in range(2049)]
        top.shapes(layout.layer(901, 0)).insert(kdb.Path(boundary, 1))
        fill = {"enabled": True, "pattern": "horizontal", "width_um": 2, "pitch_um": 30,
                "clearance_um": 8, "avoid_layers": [[1, 0]], "measure_layers": [[2, 0]]}
        manifest = {"inputs": [{"layers": [[1, 0], [2, 0]]}], "fill_layer": [902, 0],
                    "auxiliary_layers": {"safe": [901, 0]}, "fill": fill,
                    "context": {"safe_radius_um": 100, "protected_boxes": []}}
        manifest["coverage"] = independently_measure_coverage(layout, top, manifest)
        report = verify_fill(layout, top, {"fill": fill}, manifest, None)
        self.assertEqual(report["avoid_layers"], [[1, 0]])
        self.assertEqual(report["clearance_minimum_dbu"], 8000)
        self.assertGreater(report["coverage"]["overlap_um2"], 0)

        fill["avoid_layers"] = None
        with self.assertRaises(FillClearanceError) as error:
            verify_fill(layout, top, {"fill": fill}, manifest, None)
        self.assertEqual(error.exception.details["source_layer"], [2, 0])
        self.assertEqual(error.exception.details["kind"], "overlap")
