"""Check the preview payload against independent GDS readback and safety limits."""

from collections import Counter
import hashlib
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import klayout.db as db

from wafer_studio import sources

EXAMPLES = Path(__file__).resolve().parents[2] / "examples"
A0_EXAMPLES = Path(os.environ.get("HELIOS_CONTOUR_A0_EXAMPLES", EXAMPLES))
A0_RING = "070f29eb34cf8e329ba545e77c0c187eece69ad3c5dd3a84a7361aedb1ddea46"
Y_RING = "dc76692d35dec110b0800d911f40642f5556a6d7b0f8e6d85183218c9c40b02b"


def compose(outer, inner):
    a, b, c, d, e, f = outer
    g, h, i, j, k, l = inner
    return (a*g+c*h, b*g+d*h, a*i+c*j, b*i+d*j, a*k+c*l+e, b*k+d*l+f)


def detail_shapes(detail):
    """Expand small fixtures independently, using the documented client coordinates."""
    def expand(cell_index, outer):
        cell = detail["cells"][cell_index]
        a, b, c, d, e, f = outer
        for layer, datatype, polygons in cell["layers"]:
            for polygon in polygons:
                yield (layer, datatype), [
                    [[a*x+c*y+e, b*x+d*y+f] for x, y in ring] for ring in polygon
                ]
        for child, matrix, repeat in cell["instances"]:
            na, nb, ax, ay, bx, by = repeat
            a, b, c, d, e, f = matrix
            for i in range(na):
                for j in range(nb):
                    placement = (a, b, c, d, e + i*ax + j*bx, f + i*ay + j*by)
                    yield from expand(child, compose(outer, placement))

    x, y = detail["origin"]
    yield from expand(detail["root"], (1, 0, 0, 1, x, y))


def readback_shapes(source):
    bbox = source.cell.dbbox()
    x0 = (bbox.left + bbox.right) / 2
    y0 = (bbox.bottom + bbox.top) / 2
    for layer in source.layout.layer_indexes():
        info = source.layout.get_info(layer)
        iterator = source.cell.begin_shapes_rec(layer)
        while not iterator.at_end():
            polygon = iterator.shape().dpolygon
            if polygon is not None and polygon.num_points_hull():
                polygon = polygon.transformed(iterator.dtrans())
                rings = [polygon.each_point_hull()]
                rings.extend(polygon.each_point_hole(i) for i in range(polygon.holes()))
                coordinates = []
                for ring in rings:
                    points = [[pt.x - x0, pt.y - y0] for pt in ring]
                    coordinates.append(points + points[:1])
                yield (info.layer, info.datatype), coordinates
            iterator.next()


def signature(rings):
    def edges(ring):
        coordinates = [tuple(round(component, 8) for component in point) for point in ring]
        return tuple(sorted(tuple(sorted(pair)) for pair in zip(coordinates, coordinates[1:])))
    return tuple(sorted(edges(ring) for ring in rings))


def payload_points(legacy, detail):
    return sum(map(len, legacy)) + sum(
        len(ring) for cell in detail["cells"] for _, _, polygons in cell["layers"]
        for polygon in polygons for ring in polygon
    )


def polygon_bounds(rings):
    x, y = zip(*rings[0])
    return min(x), min(y), max(x), max(y)


def inside_fill(rings, x, y):
    """A ray crossing test for the per-polygon even-odd fill rule."""
    crossings = sum(
        x < x0 + (x1 - x0) * (y - y0) / (y1 - y0)
        for ring in rings for (x0, y0), (x1, y1) in zip(ring, ring[1:])
        if (y0 > y) != (y1 > y)
    )
    return bool(crossings % 2)


def painted(polygons, x, y):
    return any(inside_fill(rings, x, y) for (xmin, ymin, xmax, ymax), rings in polygons
               if xmin <= x <= xmax and ymin <= y <= ymax)


class ContourCoverage(unittest.TestCase):
    def check_payload(self, source):
        legacy, preview = sources.contour_preview(source)
        self.assertEqual(preview["version"], 1)
        self.assertEqual(preview["detail_status"], "exact")
        detail = preview["detail"]
        encoded = list(detail_shapes(detail))
        self.assertTrue(all(ring[0] == ring[-1] for _, rings in encoded for ring in rings))
        self.assertEqual(detail["expanded_points"],
                         sum(len(ring) for _, rings in encoded for ring in rings))
        self.assertLessEqual(payload_points(legacy, detail), sources.MAX_CONTOUR_POINTS)
        self.assertEqual(Counter((layer, signature(rings)) for layer, rings in encoded),
                         Counter((layer, signature(rings)) for layer, rings in readback_shapes(source)))
        self.assertEqual({tuple(layer[:2]) for layer in preview["overview"]["layers"]},
                         {layer for layer, _ in encoded})
        return legacy, preview

    def test_public_gds_matches_independent_readback(self):
        paths = sorted(A0_EXAMPLES.rglob("*.gds"))
        self.assertGreaterEqual(len(paths), 32)
        for path in paths:
            with self.subTest(path=path.relative_to(A0_EXAMPLES)):
                self.check_payload(sources.read_path(path))

    def test_a0_ring_bank_has_all_rows_markers_and_teeth(self):
        path = A0_EXAMPLES / "mpw/gds/MPW/ring-bank.gds"
        source = sources.read_path(path)
        legacy, preview = sources.contour_preview(source)
        detail = preview["detail"]
        root = detail["cells"][detail["root"]]
        self.assertEqual(preview["legacy"], "overview")
        self.assertEqual(detail["expanded_cells"], 13)
        self.assertEqual(len(detail["cells"]), 2)
        self.assertEqual(len(root["instances"]), 12)
        self.assertEqual(len({item[1][5] for item in root["instances"]}), 12)
        self.assertEqual(len(legacy), 16)
        self.assertEqual(Counter(layer for layer, _ in detail_shapes(detail)),
                         {(1, 0): 12 * 52, (2, 0): 12 * 160, (10, 0): 4})
        if os.environ.get("HELIOS_CONTOUR_A0_EXAMPLES") or source.sha256 == A0_RING:
            self.assertEqual(source.sha256, A0_RING)
            self.assertEqual(detail["expanded_points"], 73_420)
            self.assertEqual(payload_points(legacy, detail) - sum(map(len, legacy)), 6_144)

    def test_default_awg_has_35_units_and_access_layers(self):
        source = sources.read_path(A0_EXAMPLES / "gds/SOI/awg-schematic.gds")
        _, preview = sources.contour_preview(source)
        detail = preview["detail"]
        root = detail["cells"][detail["root"]]
        self.assertEqual(detail["expanded_cells"], 36)
        self.assertEqual(len(root["instances"]), 1)
        _, _, (na, nb, *_) = root["instances"][0]
        self.assertEqual(na * nb, 35)
        layer_counts = Counter(layer for layer, _ in detail_shapes(detail))
        self.assertTrue({(1, 0), (30, 0), (40, 0)} <= layer_counts.keys())

    def test_real_y_loops_keep_holes_and_corner_marks(self):
        examples = Path(os.environ.get("HELIOS_CONTOUR_Y_EXAMPLES", EXAMPLES))
        mpw_ring = examples / "mpw/gds/MPW/ring-bank.gds"
        if ("HELIOS_CONTOUR_Y_EXAMPLES" not in os.environ
                and hashlib.sha256(mpw_ring.read_bytes()).hexdigest() != Y_RING):
            self.skipTest("Y GDS are available through HELIOS_CONTOUR_Y_EXAMPLES")
        for group, folder, ring_rows, dual_rows in (
                ("mpw", "MPW", 12, 6), ("silicon", "SiPh", 1, 1)):
            for name, loops, rows in (("ring-bank", 32, ring_rows), ("dual-ring", 2, dual_rows)):
                path = examples / group / "gds" / folder / (name + ".gds")
                with self.subTest(path=path):
                    source = sources.read_path(path)
                    _, preview = self.check_payload(source)
                    detail = preview["detail"]
                    optical = [(polygon_bounds(rings), rings)
                               for layer, rings in detail_shapes(detail) if layer == (1, 0)]
                    markers = [rings for layer, rings in detail_shapes(detail) if layer == (10, 0)]
                    self.assertEqual(len(markers), 4)
                    self.assertEqual(len({(rings[0][0][0] > 0, rings[0][0][1] > 0)
                                          for rings in markers}), 4)
                    self.assertEqual(detail["expanded_cells"], rows + 1 if group == "mpw" else 1)

                    # KLayout's per-primitive region resolves GDS keyholes into true holes.
                    layer = source.layout.find_layer(1, 0)
                    iterator = source.cell.begin_shapes_rec(layer)
                    holes = 0
                    while not iterator.at_end():
                        polygon = iterator.shape().polygon
                        merged = list(db.Region(polygon).merged().each())
                        for region in merged:
                            if not region.holes():
                                continue
                            self.assertEqual(region.holes(), 1)
                            hull = region.bbox()
                            hole = db.Box()
                            for point in region.each_point_hole(0):
                                hole += db.Box(point, point)
                            center = hole.center()
                            wall_y = (hole.top + hull.top) / 2
                            # Native iterator coordinates use integer DBU for this sample.
                            transform = iterator.trans()
                            wall = iterator.dtrans() * db.DPoint(
                                center.x * source.layout.dbu, wall_y * source.layout.dbu)
                            center = transform * center
                            ox, oy = detail["origin"]
                            cx, cy = center.x * source.layout.dbu + ox, center.y * source.layout.dbu + oy
                            wx, wy = wall.x + ox, wall.y + oy
                            self.assertFalse(painted(optical, cx, cy))
                            self.assertTrue(painted(optical, wx, wy))
                            holes += 1
                        iterator.next()
                    self.assertEqual(holes, loops * rows)

    def test_mirror_scale_nested_array_and_explicit_hole(self):
        layout = db.Layout()
        layout.dbu = 0.005
        core, envelope = layout.layer(1, 2), layout.layer(10, 9)
        leaf = layout.create_cell("SHAPES")
        polygon = db.Polygon(db.Box(0, 0, 200, 100))
        polygon.insert_hole(db.Box(40, 20, 160, 80))
        leaf.shapes(core).insert(polygon)
        leaf.shapes(envelope).insert(db.Path([db.Point(-9, 3), db.Point(-4, 7)], 2))
        middle = layout.create_cell("ARRAY")
        middle.insert(db.CellInstArray(leaf.cell_index(), db.ICplxTrans(1.2, 37, True, 51, -73),
                                       db.Vector(391, 92), db.Vector(-32, 311), 2, 3))
        top = layout.create_cell("TOP")
        top.insert(db.CellInstArray(middle.cell_index(), db.ICplxTrans(0.7, 90, False, 113, 393)))
        source = sources.Source(layout, top, "")
        legacy, preview = self.check_payload(source)
        self.assertEqual(preview["detail"]["expanded_cells"], 8)
        self.assertEqual(len(legacy), 12)
        core_polygons = [rings for layer, rings in detail_shapes(preview["detail"]) if layer == (1, 2)]
        self.assertEqual(len(core_polygons), 6)
        for rings in core_polygons:
            self.assertEqual(len(rings), 2)
            hole = rings[1][:-1]
            self.assertFalse(inside_fill(rings, *(sum(axis) / len(axis) for axis in zip(*hole))))

    def test_large_array_stays_compact_and_dense_leaf_is_explicit(self):
        layout = db.Layout()
        core, mark = layout.layer(1, 0), layout.layer(10, 0)
        leaf = layout.create_cell("DOT")
        leaf.shapes(core).insert(db.Box(0, 0, 50, 50))
        top = layout.create_cell("TOP")
        top.shapes(mark).insert(db.Box(-100, -100, 0, 0))
        top.insert(db.CellInstArray(leaf.cell_index(), db.Trans(),
                                    db.Vector(100, 0), db.Vector(0, 100), 10_000, 10_000))
        source = sources.Source(layout, top, "")
        legacy, preview = sources.contour_preview(source)
        self.assertEqual(preview["legacy"], "overview")
        self.assertEqual(preview["detail"]["expanded_cells"], sources.EXPANDED_COUNT_LIMIT)
        self.assertEqual(preview["detail"]["expanded_points"], sources.EXPANDED_COUNT_LIMIT)
        self.assertEqual(payload_points(legacy, preview["detail"]), 15)
        self.assertEqual({tuple(layer[:2]) for layer in preview["overview"]["layers"]}, {(1, 0), (10, 0)})

        for number in range(8_000):
            top.shapes(core).insert(db.Box(number, 10, number + 2, 20))
        legacy, preview = sources.contour_preview(source)
        self.assertEqual(preview["detail_status"], "limit")
        self.assertIsNone(preview["detail"])
        self.assertEqual(len(legacy), 1)
        self.assertEqual(len(preview["overview"]["layers"]), 2)
        self.assertEqual(legacy[0][0], preview["overview"]["bbox"][:2])
        self.assertEqual(legacy[0][2], preview["overview"]["bbox"][2:])

    def test_structural_limits_do_not_return_partial_data(self):
        source = sources.read_path(A0_EXAMPLES / "gds/Hybrid/reused-test-sites.gds")
        for limit, value in (("MAX_CONTOUR_REFERENCES", 1), ("MAX_CONTOUR_CELLS", 1),
                             ("MAX_CONTOUR_DEPTH", 2), ("MAX_LAYER_VISITS", 1)):
            with self.subTest(limit=limit), patch.object(sources, limit, value):
                legacy, preview = sources.contour_preview(source)
                self.assertEqual(preview["legacy"], "overview")
                self.assertEqual(preview["detail_status"], "limit")
                self.assertIsNone(preview["detail"])
                self.assertEqual(len(legacy), 1)
                self.assertGreater(len(preview["overview"]["layers"]), 1)
        with patch.object(sources, "MAX_LAYER_BOXES", 1):
            _, preview = sources.contour_preview(source)
            self.assertIsNone(preview["overview"]["layers"])
            self.assertEqual(preview["detail_status"], "exact")

    def test_scan_retains_compatibility_and_cache_identity(self):
        first = (A0_EXAMPLES / "gds/SiN/test-die.gds").read_bytes()
        second = (A0_EXAMPLES / "gds/SOI/test-die.gds").read_bytes()
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            for name, data in (("a", first), ("b", first), ("c", second)):
                (root / name).mkdir()
                (root / name / "test-die.gds").write_bytes(data)
            cache = {}
            rows, issues = sources.scan(root, cache)
            self.assertFalse(issues)
            self.assertEqual(len(cache), 2)
            a, b, c = rows
            self.assertEqual([row["raw_source"] for row in rows],
                             ["a/test-die.gds", "b/test-die.gds", "c/test-die.gds"])
            self.assertIs(a["preview"], b["preview"])
            self.assertNotEqual(a["source_sha256"], c["source_sha256"])
            self.assertEqual(a["name"], c["name"])
            self.assertIsInstance(a["contours"], list)
            self.assertEqual(a["contours"], sources.contours(sources.read_source(first)))
            self.assertEqual(sorted(a["layers"]), a["layers"])
            self.assertEqual(json.loads(json.dumps(a)), a)
            with patch.object(sources, "contour_preview", wraps=sources.contour_preview) as build:
                (root / "a" / "test-die.gds").write_bytes(second)
                next_rows, issues = sources.scan(root, cache)
                build.assert_not_called()
            self.assertFalse(issues)
            self.assertIs(next_rows[0]["preview"], c["preview"])

