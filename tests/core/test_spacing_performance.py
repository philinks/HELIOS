"""Verify the exact separated-region path against a small exhaustive oracle."""

from fractions import Fraction
from random import Random
import unittest
from unittest.mock import patch

import klayout.db as db

from wafer_studio.readback import same_x


def box(*coords):
    return db.Region(db.Box(*coords))


def trapezoid(x, y, width, rise, height):
    return db.Region(db.Polygon([db.Point(x, y), db.Point(x + width, y + rise),
                                db.Point(x + width, y + rise + height), db.Point(x, y + height)]))


def edges(region):
    for polygon in region.each_merged():
        for e in polygon.each_edge():
            a, b = (e.p1.x, e.p1.y), (e.p2.x, e.p2.y)
            if a[0] != b[0]:
                yield sorted((a, b))


def exhaustive(lower, upper):
    def y_at(segment, x):
        (x0, y0), (x1, y1) = segment
        return y0 + Fraction((x - x0) * (y1 - y0), x1 - x0)

    best = None
    upper_edges = list(edges(upper))
    for a in edges(lower):
        for b in upper_edges:
            left, right = max(a[0][0], b[0][0]), min(a[1][0], b[1][0])
            if left < right:
                gap = min(abs(y_at(b, x) - y_at(a, x)) for x in (left, right))
                if best is None or gap < best:
                    best = gap
    return (None, "no_common_x") if best is None else (float(best), None)


class SeparatedSpacingTests(unittest.TestCase):
    def test_sloped_edge_with_fractional_endpoint(self):
        lower = trapezoid(0, 0, 3, 2, 2)
        upper = box(0, 10, 2, 11)
        self.assertEqual(same_x(lower, upper), (float(Fraction(20, 3)), None))
        self.assertEqual(same_x(upper, lower), same_x(lower, upper))

    def test_one_sided_limits_with_island_projections(self):
        # Closest Y values at x=1 belong to islands on opposite sides of
        # that vertex. A zero-width match must never lower the result.
        lower = box(0, 7, 1, 8) + box(2, 1, 3, 2)
        upper = box(1, 9, 3, 10)
        self.assertEqual(same_x(lower, upper), (7.0, None))
        self.assertEqual(same_x(lower, box(1, 9, 2, 10)), (None, "no_common_x"))
        self.assertEqual(same_x(lower, db.Region()), (None, "empty_layer_geometry"))

    def test_union_holes_and_slopes_match_exhaustive(self):
        rng = Random(233)
        for instance in range(100):
            regions = []
            for offset in (0, 300):
                region = box(-12, offset, -4, offset + 12) - box(-10, offset + 2, -6, offset + 10)
                for _ in range(5):
                    region += trapezoid(rng.randrange(-20, 20), offset + rng.randrange(-20, 20),
                                        rng.randrange(1, 15), rng.randrange(-8, 8), rng.randrange(1, 10))
                regions.append(region)
            with self.subTest(instance=instance):
                self.assertEqual(same_x(*regions), exhaustive(*regions))

    def test_overlapping_y_bounds_use_general_case(self):
        lower = box(0, 10, 2, 11) + box(10, 0, 12, 1)
        upper = box(0, 13, 2, 14) + box(10, 4, 12, 5)
        with patch("wafer_studio.readback.separated_clearance") as fast_path:
            self.assertEqual(same_x(lower, upper), (2.0, None))
            self.assertEqual(same_x(lower, box(1, 10, 3, 12)), (0, None))
            self.assertEqual(same_x(lower, box(1, 11, 3, 12)), (0, None))
            fast_path.assert_not_called()

    def test_many_shared_x_edges_use_bounded_envelope_work(self):
        from wafer_studio import spacing

        lower, upper = db.Region(), db.Region()
        for row in range(320):
            lower += trapezoid(0, row * 9, 500, 4, 2)
            upper += trapezoid(1, 3000 + row * 9, 500, 4, 2)
        with patch.object(spacing, "outer_edge", wraps=spacing.outer_edge) as compare:
            self.assertEqual(same_x(lower, upper), (float(Fraction(15874, 125)), None))
            self.assertLess(compare.call_count, 4000)
