"""Exact same-X gap regressions against an unpruned small-case oracle."""

from __future__ import annotations

import random
import sys
import unittest
from fractions import Fraction
from pathlib import Path
from unittest.mock import patch

import klayout.db as kdb

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts" / "audit"))
import check_export as audit


def region(*points):
    return kdb.Region(kdb.Polygon([kdb.Point(x, y) for x, y in points]))


def boundaries(shape):
    for polygon in shape.each_merged():
        for edge in polygon.each_edge():
            if edge.p1.x != edge.p2.x:
                yield min(edge.p1.x, edge.p2.x), max(edge.p1.x, edge.p2.x), edge


def height(edge, x):
    ax, ay, bx, by = edge
    return Fraction(ay) + Fraction((by - ay) * (x - ax), bx - ax)


def exhaustive(lower, upper):
    # Enumerate all eligible pairs with rational interpolation. The oracle
    # deliberately has no tree, lower bound, node ordering or early pruning.
    if lower.is_empty() or upper.is_empty():
        return None, "empty_layer_geometry"
    left_box, right_box = lower.bbox(), upper.bbox()
    if min(left_box.right, right_box.right) <= max(left_box.left, right_box.left):
        return None, "no_common_x"
    if not (lower & upper).is_empty():
        return Fraction(0), None
    distances = []
    for left, right, lo_edge in boundaries(lower):
        lo = lo_edge.p1.x, lo_edge.p1.y, lo_edge.p2.x, lo_edge.p2.y
        for start, stop, hi_edge in boundaries(upper):
            a, b = max(left, start), min(right, stop)
            if a >= b:
                continue
            hi = hi_edge.p1.x, hi_edge.p1.y, hi_edge.p2.x, hi_edge.p2.y
            d0, d1 = height(lo, a) - height(hi, a), height(lo, b) - height(hi, b)
            distances.append(Fraction(0) if d0 * d1 <= 0 else min(abs(d0), abs(d1)))
    return (min(distances), None) if distances else (None, "no_common_x")


class IndependentSpacingTests(unittest.TestCase):
    def assert_matches(self, lower, upper, expected):
        gap, reason, witness = audit._region_same_x_measurement(lower, upper)
        self.assertEqual((gap, reason), expected)
        self.assertEqual((gap, reason), exhaustive(lower, upper))
        if gap is not None and gap > 0:
            self.assertIsNotNone(witness)
        if witness is not None:
            lo, hi, x = witness.lower_edge, witness.upper_edge, witness.x
            left, right = max(lo[0], hi[0]), min(lo[2], hi[2])
            self.assertLess(left, right)
            self.assertLessEqual(left, x)
            self.assertLessEqual(x, right)
            self.assertEqual(abs(height(lo, x) - height(hi, x)), gap)
            for edge, shape in ((lo, lower), (hi, upper)):
                self.assertIn(edge, [
                    tuple(c for point in sorted(((e.p1.x, e.p1.y), (e.p2.x, e.p2.y))) for c in point)
                    for _, _, e in boundaries(shape)
                ])
        return witness

    def test_skew_gap_at_one_sided_endpoint_and_swapped_operands(self):
        lower = region((0, 0), (9, 0), (9, 4), (0, 1))
        upper = region((2, 8), (8, 10), (8, 15), (2, 13))
        witness = self.assert_matches(lower, upper, (Fraction(19, 3), None))
        self.assertEqual(witness.x, 2)
        self.assertEqual(height(witness.lower_edge, witness.x), Fraction(5, 3))
        self.assert_matches(upper, lower, (Fraction(19, 3), None))
        # Shift a real polygon, leaving the sloped upper and lower geometry in place.
        shifted = upper.transformed(kdb.Trans(1, -2))
        self.assert_matches(lower, shifted, (Fraction(4), None))

    def test_hole_and_islands_with_overlapping_global_boxes(self):
        frame = kdb.Region(kdb.Box(0, 0, 20, 20)) - kdb.Region(kdb.Box(4, 4, 16, 16))
        inner = kdb.Region(kdb.Box(8, 6, 12, 13))
        self.assert_matches(frame, inner, (Fraction(2), None))
        islands = kdb.Region(kdb.Box(0, 0, 2, 2)) + kdb.Region(kdb.Box(8, 0, 10, 2))
        inside_bbox = kdb.Region(kdb.Box(3, 4, 7, 8))
        self.assert_matches(islands, inside_bbox, (None, "no_common_x"))

    def test_touch_overlap_and_no_common_x_have_distinct_semantics(self):
        lower = kdb.Region(kdb.Box(0, 0, 8, 3))
        for upper, answer in (
            (kdb.Region(), (None, "empty_layer_geometry")),
            (kdb.Region(kdb.Box(8, 0, 12, 3)), (None, "no_common_x")),
            (kdb.Region(kdb.Box(7, 3, 12, 6)), (Fraction(0), None)),
            (kdb.Region(kdb.Box(7, 2, 12, 6)), (Fraction(0), None)),
            (kdb.Region(kdb.Box(1, 1, 2, 2)), (Fraction(0), None)),
            (region((2, 6), (6, 3), (6, 10), (2, 11)), (Fraction(0), None)),
        ):
            with self.subTest(case=answer, box=upper.bbox()):
                self.assert_matches(lower, upper, answer)

    def test_exact_against_unpruned_seeded_islands_and_skews(self):
        rng = random.Random(74201)
        for case in range(140):
            shapes = []
            for base in (0, rng.randrange(-5, 60)):
                combined = kdb.Region()
                for _ in range(rng.randrange(1, 12)):
                    x, y = rng.randrange(-30, 30), base + rng.randrange(-20, 20)
                    w, rise = rng.randrange(1, 12), rng.randrange(-5, 6)
                    combined += region((x, y), (x + w, y + rise),
                                       (x + w, y + rise + 2), (x, y + 2))
                shapes.append(combined)
            with self.subTest(case=case):
                self.assert_matches(*shapes, exhaustive(*shapes))

    def test_spatial_pruning_on_dense_repeated_x_extents(self):
        lower, upper = kdb.Region(), kdb.Region()
        for index in range(600):
            lower.insert(kdb.Box(0, 3 * index, 100, 3 * index + 1))
            upper.insert(kdb.Box(1, 3000 + 3 * index, 101, 3001 + 3 * index))
        with patch.object(audit, "_height_numerator", wraps=audit._height_numerator) as visited:
            self.assertEqual(audit._region_same_x_gap(lower, upper), (1202., None))
        self.assertLess(visited.call_count, 1000)


if __name__ == "__main__":
    unittest.main()
