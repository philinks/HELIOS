"""Comprehensive geometry, readback, tile-boundary, and negative tests for wafer_studio.fill."""

from copy import deepcopy
from fractions import Fraction
import json
import math
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest import mock

import klayout.db as db

from wafer_studio.artifacts import verify_export
import wafer_studio.fill as fill_mod
from wafer_studio.fill import FillError, inspect_gds, process
import wafer_studio.fill.clearance as fill_clearance
import wafer_studio.fill.engine as fill_engine
import wafer_studio.fill.validate as fill_validate
from wafer_studio.model import ConflictError, ValidationError, blank_plan, validate_plan
from wafer_studio.workspace import Workspace

REPO_ROOT = Path(__file__).resolve().parents[2]


def _save_gds(layout: db.Layout, path: Path) -> None:
    options = db.SaveLayoutOptions()
    options.gds2_libname = "WAFER_STUDIO"
    options.gds2_write_timestamps = False
    options.gds2_write_cell_properties = True
    options.gds2_max_vertex_count = 8190
    path.parent.mkdir(parents=True, exist_ok=True)
    layout.write(str(path), options)


def _ring_polygon(cx: int, cy: int, r_outer: int, r_inner: int, n: int = 64) -> db.Polygon:
    outer = [db.Point(cx + round(r_outer * math.cos(2 * math.pi * i / n)),
                      cy + round(r_outer * math.sin(2 * math.pi * i / n))) for i in range(n)]
    inner = [db.Point(cx + round(r_inner * math.cos(-2 * math.pi * i / n)),
                      cy + round(r_inner * math.sin(-2 * math.pi * i / n))) for i in range(n)]
    poly = db.Polygon(outer)
    poly.insert_hole(inner)
    return poly


def _make_synthetic_wafer(path: Path, *, dbu: float = 0.001, safe_radius_um: float = 1500.0,
                          add_shapes: bool = True) -> dict:
    """Build a synthetic hierarchical wafer GDS with curved polygons, paths, overlaps, and texts."""
    layout = db.Layout()
    layout.dbu = dbu
    top = layout.create_cell("WAFER_STUDIO")
    scale = round(1.0 / dbu)

    if add_shapes:
        die = layout.create_cell("DIE_SYNTH")
        # Layer (1, 0): hollow curved ring (interior open for real-primitive fill!) + overlapping boxes
        ly1 = layout.layer(1, 0)
        die.shapes(ly1).insert(_ring_polygon(0, 0, round(400 * scale), round(220 * scale), n=64))
        die.shapes(ly1).insert(db.Box(round(500 * scale), round(-100 * scale),
                                      round(700 * scale), round(100 * scale)))
        die.shapes(ly1).insert(db.Box(round(600 * scale), round(-100 * scale),
                                      round(800 * scale), round(100 * scale)))

        # Layer (2, 0): overlaps (1, 0) + width-bearing curved/rounded path + zero-width path
        ly2 = layout.layer(2, 0)
        die.shapes(ly2).insert(db.Box(round(700 * scale), round(-100 * scale),
                                      round(900 * scale), round(100 * scale)))
        die.shapes(ly2).insert(db.Path(
            [db.Point(round(-700 * scale), round(-400 * scale)),
             db.Point(round(-500 * scale), round(-200 * scale)),
             db.Point(round(-300 * scale), round(-250 * scale))],
            round(40 * scale), round(20 * scale), round(20 * scale), True,
        ))
        # Zero-width path must contribute 0 area and never crash sizing.
        die.shapes(ly2).insert(db.Path(
            [db.Point(round(-600 * scale), round(300 * scale)),
             db.Point(round(-300 * scale), round(300 * scale))],
            0,
        ))
        # Text mixed on layer (2, 0)
        die.shapes(ly2).insert(db.Text("MIXED_LABEL", db.Trans(0, False, round(-500 * scale), round(400 * scale))))

        # Layer (12, 2): TEXT-only layer (must count for layer conflict, 0 area)
        ly_txt = layout.layer(12, 2)
        die.shapes(ly_txt).insert(db.Text("TEXT_ONLY", db.Trans(0, False, 0, 0)))

        wrapper = layout.create_cell("PLACED_000001")
        wrapper.insert(db.CellInstArray(die.cell_index(), db.Trans(0, False, 0, 0)))
        top.insert(db.CellInstArray(wrapper.cell_index(), db.Trans()))

    # Auxiliary wafer outline layers (900/0, 901/0) matching gds.py convention
    for idx, radius_um in enumerate((safe_radius_um + 100.0, safe_radius_um)):
        rr = radius_um / dbu
        pts = [db.Point(round(rr * math.cos(2 * math.pi * i / 1024)),
                        round(rr * math.sin(2 * math.pi * i / 1024))) for i in range(1024)]
        top.shapes(layout.layer(900 + idx, 0)).insert(db.Path(pts + pts[:1], 1))

    _save_gds(layout, path)
    return {
        "top_cell": "WAFER_STUDIO",
        "dbu_um": dbu,
        "safe_radius_um": safe_radius_um,
        "aux_layers": [[900, 0], [901, 0]],
        "protected_boxes": [[-900.0, 450.0, -500.0, 750.0]],
    }


def _plan_with_fill(**fill_overrides) -> dict:
    plan = validate_plan(blank_plan())
    plan["fill"].update(fill_overrides)
    return plan


def _independent_region(layout: db.Layout, top_name: str, layer_pair: tuple[int, int]) -> db.Region:
    idx = layout.find_layer(*layer_pair)
    if idx is None:
        return db.Region()
    it = layout.cell(top_name).begin_shapes_rec(idx)
    it.shape_flags = db.Shapes.SPolygons | db.Shapes.SBoxes | db.Shapes.SPaths
    return db.Region(it).merged()


class FillTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory(prefix="fill_test_", dir=os.environ.get("WAFER_STUDIO_TEST_ROOT"))
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)

    def test_disabled_preserves_bytes_and_computes_exact_deduplicated_coverage(self):
        src = self.root / "src.gds"
        dst = self.root / "dst.gds"
        ctx = _make_synthetic_wafer(src, safe_radius_um=1500.0)
        plan = _plan_with_fill(enabled=False)

        result = process(src, dst, plan=plan, context=ctx)
        self.assertEqual(src.read_bytes(), dst.read_bytes())
        self.assertIsNone(result["fill_layer"])
        self.assertEqual(result["fill_preview"], [])
        self.assertFalse(result["fill_preview_truncated"])

        cov = result["coverage"]
        self.assertAlmostEqual(cov["safe_um2"], math.pi * 1500.0 ** 2, places=6)
        self.assertEqual(cov["fill_um2"], 0.0)
        self.assertEqual(cov["overlap_um2"], 0.0)
        self.assertEqual(cov["union_um2"], cov["original_um2"])
        self.assertEqual(cov["fill_ratio"], 0.0)
        self.assertEqual(cov["fill_share"], 0.0)

        # Verify independent per-layer and cross-layer union deduplication!
        layout = db.Layout()
        layout.read(str(dst))
        r1 = _independent_region(layout, "WAFER_STUDIO", (1, 0))
        r2 = _independent_region(layout, "WAFER_STUDIO", (2, 0))
        by_layer = {tuple(row["layer"]): row["area_um2"] for row in cov["by_layer"]}
        self.assertEqual(set(by_layer.keys()), {(1, 0), (2, 0), (12, 2)})
        self.assertEqual(by_layer[(12, 2)], 0.0)  # TEXT-only layer has 0 area
        self.assertAlmostEqual(by_layer[(1, 0)], r1.area() * 1e-6, places=6)
        self.assertAlmostEqual(by_layer[(2, 0)], r2.area() * 1e-6, places=6)
        # Cross-layer union MUST be strictly less than sum(by_layer) because (1,0) & (2,0) overlap.
        self.assertLess(cov["original_um2"], by_layer[(1, 0)] + by_layer[(2, 0)] - 1.0)
        self.assertAlmostEqual(cov["original_um2"], (r1 | r2).area() * 1e-6, places=6)

        # Readback inspect_gds must match identically (repeat 3 times to verify determinism).
        for _ in range(3):
            rb = inspect_gds(dst, plan=plan, context=ctx, fill_layer=None)
            self.assertEqual(rb["coverage"], cov)
            self.assertIsNone(rb["fill_layer"])

    def test_empty_wafer_zero_denominators_and_full_keepout(self):
        src = self.root / "empty.gds"
        dst = self.root / "empty_out.gds"
        ctx = _make_synthetic_wafer(src, safe_radius_um=1000.0, add_shapes=False)
        ctx["protected_boxes"] = []

        # Disabled on empty wafer: union_um2 == 0 -> fill_share is None
        res_off = process(src, dst, plan=_plan_with_fill(enabled=False), context=ctx)
        self.assertEqual(res_off["coverage"]["original_um2"], 0.0)
        self.assertEqual(res_off["coverage"]["union_um2"], 0.0)
        self.assertIsNone(res_off["coverage"]["fill_share"])
        self.assertEqual(res_off["coverage"]["by_layer"], [])

        # Enabled on empty wafer: fill_share == 1.0
        res_on = process(src, dst, plan=_plan_with_fill(enabled=True, pattern="horizontal", width_um=10, pitch_um=100),
                         context=ctx)
        self.assertGreater(res_on["coverage"]["fill_um2"], 0.0)
        self.assertEqual(res_on["coverage"]["fill_share"], 1.0)
        self.assertEqual(res_on["fill_layer"], [902, 0])

        # Enabled with keepout covering entire safe circle -> raises actionable FILL_INVALID (never silent empty!)
        ctx_blocked = deepcopy(ctx)
        ctx_blocked["protected_boxes"] = [[-1200.0, -1200.0, 1200.0, 1200.0]]
        with self.assertRaises(FillError) as err:
            process(src, dst, plan=_plan_with_fill(enabled=True, pattern="vertical", width_um=10, pitch_um=100),
                    context=ctx_blocked)
        self.assertEqual(err.exception.code, "FILL_INVALID")

    def test_all_four_patterns_geometry_clearance_safe_circle_and_hollow_interior(self):
        src = self.root / "synth.gds"
        ctx = _make_synthetic_wafer(src, safe_radius_um=1500.0)
        clearance_um = 15.0
        clearance_dbu = round(clearance_um / ctx["dbu_um"])

        for pattern in ("horizontal", "vertical", "diagonal", "staggered"):
            with self.subTest(pattern=pattern):
                dst = self.root / f"out_{pattern}.gds"
                plan = _plan_with_fill(
                    enabled=True,
                    pattern=pattern,
                    width_um=10.0,
                    pitch_um=80.0,
                    clearance_um=clearance_um,
                    dash_um=160.0,
                    duty=0.5,
                )
                result = process(src, dst, plan=plan, context=ctx)
                fill_layer = tuple(result["fill_layer"])
                self.assertEqual(fill_layer, (902, 0))
                cov = result["coverage"]
                self.assertGreater(cov["fill_um2"], 0.0)
                self.assertEqual(cov["overlap_um2"], 0.0)
                self.assertAlmostEqual(cov["union_um2"], cov["original_um2"] + cov["fill_um2"], places=6)
                self.assertGreater(len(result["fill_preview"]), 0)

                # Readback verification
                rb = inspect_gds(dst, plan=plan, context=ctx, fill_layer=result["fill_layer"])
                self.assertEqual(rb["coverage"], cov)

                # Independent geometry audit on dst
                orig_layout = db.Layout()
                orig_layout.read(str(src))
                out_layout = db.Layout()
                out_layout.read(str(dst))
                top = out_layout.cell("WAFER_STUDIO")

                # 1. Original layers unchanged (0 XOR) and hierarchy preserved
                for pair in ((1, 0), (2, 0)):
                    orig_r = _independent_region(orig_layout, "WAFER_STUDIO", pair)
                    out_r = _independent_region(out_layout, "WAFER_STUDIO", pair)
                    self.assertTrue((orig_r ^ out_r).is_empty(), f"Layer {pair} changed for {pattern}")
                self.assertEqual(len(list(top.each_inst())), 1)

                # 2. Every vertex of every fill polygon strictly inside safe_radius_um
                fill_r = _independent_region(out_layout, "WAFER_STUDIO", fill_layer)
                self.assertFalse(fill_r.is_empty())
                for poly in fill_r.each():
                    for pt in poly.each_point_hull():
                        self.assertLessEqual(math.hypot(pt.x * ctx["dbu_um"], pt.y * ctx["dbu_um"]),
                                             ctx["safe_radius_um"] + 1e-12)

                # 3. Euclidean separation >= clearance_um from curved ring & width-bearing path
                avoid_r = (_independent_region(out_layout, "WAFER_STUDIO", (1, 0))
                           | _independent_region(out_layout, "WAFER_STUDIO", (2, 0)))
                self.assertTrue((fill_r & avoid_r).is_empty())
                sep = fill_r.separation_check(avoid_r, clearance_dbu, False, db.Region.Euclidian)
                self.assertTrue(sep.is_empty(), f"Clearance violation for {pattern}: {sep.count()}")

                # 4. Protected box clearance check
                pbox = ctx["protected_boxes"][0]
                p_reg = db.Region(db.Box(
                    round((pbox[0] - clearance_um) / ctx["dbu_um"]),
                    round((pbox[1] - clearance_um) / ctx["dbu_um"]),
                    round((pbox[2] + clearance_um) / ctx["dbu_um"]),
                    round((pbox[3] + clearance_um) / ctx["dbu_um"]),
                ))
                self.assertTrue((fill_r & p_reg).is_empty(), f"Protected box violation for {pattern}")

                # 5. Fill MUST be present inside the hollow interior of the ring (r_inner=220 um),
                #    proving real-primitive expansion rather than die bbox!
                interior_probe = db.Region(db.Box(-150_000, -150_000, 150_000, 150_000))
                self.assertFalse((fill_r & interior_probe).is_empty(),
                                 f"Expected fill inside hollow ring interior for {pattern}")

                # 6. Pattern-specific orientation / phase checks at wafer origin (0, 0)
                if pattern == "horizontal":
                    # Row k=0 centered at y=0 (spans -5000..+5000) inside hollow ring
                    probe_y0 = db.Region(db.Box(-50_000, -5_000, 50_000, 5_000))
                    self.assertEqual((fill_r & probe_y0).area(), 100_000 * 10_000)
                elif pattern == "vertical":
                    probe_x0 = db.Region(db.Box(-5_000, -50_000, 5_000, 50_000))
                    self.assertEqual((fill_r & probe_x0).area(), 10_000 * 100_000)
                elif pattern == "staggered":
                    # Row k=0 has dash centered at x=0 (-40..+40 um); row k=1 (y=80 um) has gap at x=0!
                    row0_center = db.Region(db.Box(-20_000, -5_000, 20_000, 5_000))
                    row1_center = db.Region(db.Box(-20_000, 75_000, 20_000, 85_000))
                    row1_shifted = db.Region(db.Box(60_000, 75_000, 100_000, 85_000))
                    self.assertEqual((fill_r & row0_center).area(), 40_000 * 10_000)
                    self.assertTrue((fill_r & row1_center).is_empty())
                    self.assertEqual((fill_r & row1_shifted).area(), 40_000 * 10_000)
                elif pattern == "diagonal":
                    # Line k=0 passes through (0, 0) along y == x (+45 deg): points (40,40) inside, (-40,40) outside
                    on_diag = db.Region(db.Box(38_000, 38_000, 42_000, 42_000))
                    off_diag = db.Region(db.Box(-42_000, 38_000, -38_000, 42_000))
                    self.assertFalse((fill_r & on_diag).is_empty())
                    self.assertTrue((fill_r & off_diag).is_empty())

    def test_tile_boundary_invariance_zero_seams_all_patterns(self):
        src = self.root / "tile_src.gds"
        ctx = _make_synthetic_wafer(src, safe_radius_um=1500.0)
        for pattern in ("horizontal", "vertical", "diagonal", "staggered"):
            with self.subTest(pattern=pattern):
                dst_single = self.root / f"single_{pattern}.gds"
                dst_tiled = self.root / f"tiled_{pattern}.gds"
                plan = _plan_with_fill(
                    enabled=True,
                    pattern=pattern,
                    width_um=8.0,
                    pitch_um=60.0,
                    clearance_um=12.0,
                    dash_um=120.0,
                    duty=0.6,
                )
                with mock.patch.object(fill_engine, "DEFAULT_TILE_SIZE_UM", 20_000.0):
                    res_single = process(src, dst_single, plan=plan, context=ctx)
                # Force many tile boundaries across shapes, paths, ring, and protected box
                with mock.patch.object(fill_engine, "DEFAULT_TILE_SIZE_UM", 450.0):
                    res_tiled = process(src, dst_tiled, plan=plan, context=ctx)

                # At the same tile grid, process() and inspect_gds() must agree bit-for-bit.
                with mock.patch.object(fill_engine, "DEFAULT_TILE_SIZE_UM", 450.0):
                    rb_tiled = inspect_gds(dst_tiled, plan=plan, context=ctx, fill_layer=res_tiled["fill_layer"])
                self.assertEqual(res_tiled["coverage"], rb_tiled["coverage"])

                # Across dense 450 um vs single-tile 20,000 um cuts of curved rings & 4096-gon safe circle,
                # integer snapping of non-Manhattan intersections at tile boundaries is <= 0.5 DBU per cut:
                # verify no seams, tiny sub-DBU area delta (< 0.05 um^2), and full clearance validity.
                for key in ("original_um2", "fill_um2", "union_um2"):
                    self.assertAlmostEqual(res_single["coverage"][key], res_tiled["coverage"][key], delta=0.05)
                self.assertEqual(res_tiled["coverage"]["overlap_um2"], 0.0)
                l1 = db.Layout()
                l1.read(str(dst_single))
                l2 = db.Layout()
                l2.read(str(dst_tiled))
                fl = tuple(res_single["fill_layer"])
                r1 = _independent_region(l1, "WAFER_STUDIO", fl)
                r2 = _independent_region(l2, "WAFER_STUDIO", fl)
                self.assertLess((r1 ^ r2).area() * 1e-6, 0.05, f"Tiled vs untiled seam error for {pattern}")

    def test_measure_and_avoid_layer_selection_and_overlap_accounting(self):
        src = self.root / "layers_src.gds"
        ctx = _make_synthetic_wafer(src, safe_radius_um=1500.0)

        # Avoid only (2, 0), measure only (1, 0) -> fill overlaps (1, 0), so overlap_um2 > 0!
        dst1 = self.root / "layers_subset.gds"
        plan1 = _plan_with_fill(
            enabled=True,
            pattern="horizontal",
            width_um=10.0,
            pitch_um=50.0,
            clearance_um=5.0,
            measure_layers=[[1, 0], [900, 0]],  # Aux layer 900/0 must be silently excluded
            avoid_layers=[[2, 0], [901, 0]],    # Aux layer 901/0 must be excluded
        )
        res1 = process(src, dst1, plan=plan1, context=ctx)
        cov1 = res1["coverage"]
        self.assertEqual([row["layer"] for row in cov1["by_layer"]], [[1, 0]])
        self.assertGreater(cov1["overlap_um2"], 0.0)
        self.assertAlmostEqual(cov1["union_um2"], cov1["original_um2"] + cov1["fill_um2"] - cov1["overlap_um2"],
                               places=6)
        self.assertEqual(inspect_gds(dst1, plan=plan1, context=ctx, fill_layer=res1["fill_layer"])["coverage"], cov1)

        # Avoid empty [] -> fill overlaps original shapes, yet STILL respects protected_boxes!
        dst2 = self.root / "layers_avoid_empty.gds"
        plan2 = _plan_with_fill(
            enabled=True,
            pattern="horizontal",
            width_um=10.0,
            pitch_um=50.0,
            clearance_um=10.0,
            measure_layers=[],
            avoid_layers=[],
        )
        res2 = process(src, dst2, plan=plan2, context=ctx)
        self.assertEqual(res2["coverage"]["original_um2"], 0.0)
        self.assertEqual(res2["coverage"]["by_layer"], [])
        self.assertEqual(res2["coverage"]["overlap_um2"], 0.0)
        self.assertEqual(res2["coverage"]["fill_share"], 1.0)
        # Protected box must STILL be free of fill even when avoid_layers == []!
        out2 = db.Layout()
        out2.read(str(dst2))
        fill_r2 = _independent_region(out2, "WAFER_STUDIO", tuple(res2["fill_layer"]))
        pbox = ctx["protected_boxes"][0]
        p_reg = db.Region(db.Box(
            round((pbox[0] - 10.0) / ctx["dbu_um"]), round((pbox[1] - 10.0) / ctx["dbu_um"]),
            round((pbox[2] + 10.0) / ctx["dbu_um"]), round((pbox[3] + 10.0) / ctx["dbu_um"]),
        ))
        self.assertTrue((fill_r2 & p_reg).is_empty())

        # Missing layer in measure_layers reports 0.0 area cleanly
        dst3 = self.root / "layers_missing.gds"
        plan3 = _plan_with_fill(enabled=False, measure_layers=[[77, 0]])
        res3 = process(src, dst3, plan=plan3, context=ctx)
        self.assertEqual(res3["coverage"]["by_layer"], [{"layer": [77, 0], "area_um2": 0.0, "ratio": 0.0}])

    def test_layer_conflicts_validation_slivers_and_budget_negatives(self):
        src = self.root / "neg.gds"
        dst = self.root / "neg_out.gds"
        ctx = _make_synthetic_wafer(src, safe_radius_um=1500.0)

        # Layer conflicts: polygon layer (1,0), TEXT-only layer (12,2), aux layer (900,0)
        for bad_layer in ([1, 0], [12, 2], [900, 0]):
            with self.assertRaises(FillError) as err:
                process(src, dst, plan=_plan_with_fill(enabled=True, layer=bad_layer), context=ctx)
            self.assertEqual(err.exception.code, "LAYER_CONFLICT")

        # Sub-DBU width and sub-DBU staggered dash
        with self.assertRaises(FillError) as err:
            process(src, dst, plan=_plan_with_fill(enabled=True, width_um=0.0002, pitch_um=1.0), context=ctx)
        self.assertEqual(err.exception.code, "FILL_INVALID")

        with self.assertRaises(FillError) as err:
            process(src, dst,
                    plan=_plan_with_fill(enabled=True, pattern="staggered", width_um=1.0, pitch_um=5.0,
                                         dash_um=0.001, duty=0.5),
                    context=ctx)
        self.assertEqual(err.exception.code, "FILL_INVALID")

        # Primitive budget exceeded: must fail explicitly, never silently skip
        huge_ctx = deepcopy(ctx)
        huge_ctx["safe_radius_um"] = 147_000.0
        with self.assertRaises(FillError) as err:
            process(src, dst,
                    plan=_plan_with_fill(enabled=True, pattern="staggered", width_um=0.5, pitch_um=2.0,
                                         dash_um=2.0, duty=0.5),
                    context=huge_ctx)
        self.assertEqual(err.exception.code, "FILL_INVALID")

        # Conservative sub-DBU clearance rounds UP (10.0002 um -> 10001 dbu = 10.001 um)
        res_frac = process(src, dst,
                           plan=_plan_with_fill(enabled=True, pattern="horizontal", width_um=10.0,
                                                pitch_um=80.0, clearance_um=10.0002),
                           context=ctx)
        out = db.Layout()
        out.read(str(dst))
        fill_r = _independent_region(out, "WAFER_STUDIO", tuple(res_frac["fill_layer"]))
        avoid_r = (_independent_region(out, "WAFER_STUDIO", (1, 0))
                   | _independent_region(out, "WAFER_STUDIO", (2, 0)))
        self.assertTrue(fill_r.separation_check(avoid_r, 10001, False, db.Region.Euclidian).is_empty())

        # Sliver filtering removes narrow horizontal slivers (< 0.25 * width) and tiny specks (< 0.25 * w^2)
        # Verify exact area threshold boundary: min_area - 1 dropped, min_area and larger kept.
        width_dbu = 10_000  # 10 um -> min_area = 25_000_000 dbu^2 (5000 x 5000)
        below = db.Region(db.Box(0, 0, 5000, 4999))      # area = 24_995_000 < 25_000_000
        exact = db.Region(db.Box(0, 0, 5000, 5000))      # area = 25_000_000 == min_area
        above = db.Region(db.Box(0, 0, 100_000, 10_000)) # area = 1_000_000_000 >> min_area
        self.assertEqual(fill_engine._filter_slivers(below, width_dbu).count(), 0)
        self.assertEqual(fill_engine._filter_slivers(exact, width_dbu).count(), 1)
        self.assertEqual(fill_engine._filter_slivers(above, width_dbu).count(), 1)

        sliver_src = self.root / "sliver.gds"
        sliver_dst = self.root / "sliver_out.gds"
        s_ctx = _make_synthetic_wafer(sliver_src, safe_radius_um=500.0, add_shapes=False)
        # Row k=0 spans y in [-10, +10] (width=20 um). Protected boxes leave only a 2 um tall sliver
        # (0.1 * width < 0.25 * width) along y in [-10, -8]; sliver filter removes it and raises FILL_INVALID.
        s_ctx["protected_boxes"] = [
            [-600.0, -8.0, 600.0, 600.0],
            [-600.0, -600.0, 600.0, -10.0],
        ]
        s_plan = _plan_with_fill(enabled=True, pattern="horizontal", width_um=20.0, pitch_um=100.0, clearance_um=0.0)
        with self.assertRaises(FillError) as err:
            process(sliver_src, sliver_dst, plan=s_plan, context=s_ctx)
        self.assertEqual(err.exception.code, "FILL_INVALID")

    def test_readback_tamper_detection(self):
        src = self.root / "tamper_src.gds"
        dst = self.root / "tamper_dst.gds"
        ctx = _make_synthetic_wafer(src, safe_radius_um=1500.0)
        plan = _plan_with_fill(enabled=True, pattern="horizontal", width_um=10.0, pitch_um=80.0, clearance_um=15.0)
        res = process(src, dst, plan=plan, context=ctx)
        fl = res["fill_layer"]

        # Tamper 1a: inject fill polygon outside safe circle bbox -> FILL_CLEARANCE
        bad_out = self.root / "tamper_outside.gds"
        layout = db.Layout()
        layout.read(str(dst))
        layout.cell("WAFER_STUDIO").shapes(layout.layer(*fl)).insert(db.Box(1_600_000, 0, 1_650_000, 10_000))
        _save_gds(layout, bad_out)
        with self.assertRaises(FillError) as err:
            inspect_gds(bad_out, plan=plan, context=ctx, fill_layer=fl)
        self.assertEqual(err.exception.code, "FILL_CLEARANCE")

        # Tamper 1b: inject fill polygon inside safe circle bbox [-R, R]^2 but outside the disk corner
        # where tile_safe is empty (forces small tiles so corner tile has empty tile_safe!)
        bad_corner = self.root / "tamper_corner.gds"
        layout = db.Layout()
        layout.read(str(dst))
        # (1300, 1300) um is inside [-1500, 1500]^2, yet hypot(1300, 1300) = 1838.5 > 1500!
        layout.cell("WAFER_STUDIO").shapes(layout.layer(*fl)).insert(db.Box(1_300_000, 1_300_000, 1_350_000, 1_350_000))
        _save_gds(layout, bad_corner)
        with mock.patch.object(fill_engine, "DEFAULT_TILE_SIZE_UM", 300.0):
            with self.assertRaises(FillError) as err:
                inspect_gds(bad_corner, plan=plan, context=ctx, fill_layer=fl)
        self.assertEqual(err.exception.code, "FILL_CLEARANCE")

        # Tamper 2: inject fill polygon inside protected box -> FILL_CLEARANCE
        bad_prot = self.root / "tamper_prot.gds"
        layout = db.Layout()
        layout.read(str(dst))
        layout.cell("WAFER_STUDIO").shapes(layout.layer(*fl)).insert(db.Box(-750_000, 550_000, -700_000, 600_000))
        _save_gds(layout, bad_prot)
        with self.assertRaises(FillError) as err:
            inspect_gds(bad_prot, plan=plan, context=ctx, fill_layer=fl)
        self.assertEqual(err.exception.code, "FILL_CLEARANCE")

        # Tamper 3: inject fill polygon within 5 um (< 15 um clearance) of ring outer edge -> FILL_CLEARANCE
        bad_clr = self.root / "tamper_clr.gds"
        layout = db.Layout()
        layout.read(str(dst))
        layout.cell("WAFER_STUDIO").shapes(layout.layer(*fl)).insert(db.Box(405_000, -10_000, 420_000, 10_000))
        _save_gds(layout, bad_clr)
        with self.assertRaises(FillError) as err:
            inspect_gds(bad_clr, plan=plan, context=ctx, fill_layer=fl)
        self.assertEqual(err.exception.code, "FILL_CLEARANCE")

        # Tamper 4: remove fill shapes -> readback rejects empty fill layer when fill is enabled
        bad_del = self.root / "tamper_del.gds"
        layout = db.Layout()
        layout.read(str(dst))
        layout.cell("WAFER_STUDIO").shapes(layout.layer(*fl)).clear()
        _save_gds(layout, bad_del)
        with self.assertRaises(FillError) as err:
            inspect_gds(bad_del, plan=plan, context=ctx, fill_layer=fl)
        self.assertEqual(err.exception.code, "FILL_INVALID")

    def test_preview_truncation_and_fine_dbu_support(self):
        src = self.root / "fine_src.gds"
        dst = self.root / "fine_dst.gds"
        ctx = _make_synthetic_wafer(src, dbu=0.0005, safe_radius_um=600.0)
        plan = _plan_with_fill(enabled=True, pattern="staggered", width_um=4.0, pitch_um=25.0,
                               clearance_um=5.0, dash_um=40.0, duty=0.5)
        with mock.patch.object(fill_engine, "MAX_PREVIEW_SEGMENTS", 25):
            res = process(src, dst, plan=plan, context=ctx)
        self.assertTrue(res["fill_preview_truncated"])
        self.assertEqual(len(res["fill_preview"]), 25)
        rb = inspect_gds(dst, plan=plan, context=ctx, fill_layer=res["fill_layer"])
        self.assertEqual(rb["coverage"], res["coverage"])

    def test_workspace_end_to_end_export_verify_and_stale_preview(self):
        ws = Workspace(self.root / "ws", REPO_ROOT)
        # Import two real public example GDS files (with protect_boxes & access metadata)
        soi_gds = REPO_ROOT / "examples" / "gds" / "SOI" / "waveguide-crossings.gds"
        sin_gds = REPO_ROOT / "examples" / "gds" / "SiN" / "ring-bank.gds"
        ws.import_files([
            ("SOI/waveguide-crossings.gds", soi_gds.read_bytes()),
            ("SiN/ring-bank.gds", sin_gds.read_bytes()),
        ])
        state = ws.init()
        plan = state["plan"]
        plan["wafer"] = {"diameter_mm": 25, "edge_exclusion_mm": 2, "gap_um": 100}
        plan["platform"]["id"] = "soi"
        plan["platform"]["street_x_um"] = 110
        plan["platform"]["street_y_um"] = 70
        plan["platform"]["allowed_rots"] = [0, 2]
        plan["platform"]["optical_um"] = 80
        plan["platform"]["probe_um"] = 120
        plan["platform"]["keepouts"] = [{"id": "K1", "box": [-600, -250, 600, 250]}]

        arranged = ws.action("arrange", dict(plan=plan, base_sha256=state["base_sha256"], mode="once"))
        self.assertEqual(arranged["stats"]["unplaced"], 0)
        plan = arranged["plan"]
        plan["fill"] = dict(
            enabled=True,
            pattern="diagonal",
            width_um=10,
            pitch_um=120,
            clearance_um=15,
            dash_um=200,
            duty=0.6,
            layer=None,
            measure_layers=None,
            avoid_layers=None,
        )
        saved = ws.action("save", dict(plan=plan, base_sha256=state["base_sha256"]))
        preview = ws.action("preview", dict(plan=saved["plan"], base_sha256=saved["base_sha256"]))
        self.assertEqual(preview["fill_layer"], [902, 0])
        self.assertGreater(preview["coverage"]["original_um2"], 0.0)
        self.assertGreater(preview["coverage"]["fill_um2"], 0.0)
        self.assertEqual(preview["coverage"]["overlap_um2"], 0.0)

        # Changing a fill parameter MUST invalidate preview_sha256
        mutated = deepcopy(saved["plan"])
        mutated["fill"]["pitch_um"] = 150
        with self.assertRaises(ConflictError) as conflict:
            ws.action("export", dict(plan=mutated, base_sha256=saved["base_sha256"],
                                     preview_sha256=preview["preview_sha256"]))
        self.assertEqual(getattr(conflict.exception, "code", None), "STALE_PREVIEW")

        # Export & standalone manifest verify_export (includes gds.inspect_gds + fill.inspect_gds)
        exported = ws.action("export", dict(plan=saved["plan"], base_sha256=saved["base_sha256"],
                                            preview_sha256=preview["preview_sha256"]))
        export_dir = ws.exports / exported["artifacts"][-1]["url"].split("/")[-2]
        manifest_path = export_dir / "manifest.json"
        verified = verify_export(manifest_path)
        self.assertTrue(verified["ok"])
        self.assertTrue(verified["coverage_checked"])
        self.assertEqual(exported["coverage"], preview["coverage"])

        # Independent check: no fill inside keepout K1 or any device protect_box/street/access
        manifest = json.loads(manifest_path.read_bytes())
        out_layout = db.Layout()
        out_layout.read(str(export_dir / "wafer.gds"))
        fill_r = _independent_region(out_layout, "WAFER_STUDIO", tuple(manifest["fill_layer"]))
        dbu = manifest["context"]["dbu_um"]
        clr = plan["fill"]["clearance_um"]
        for box in manifest["context"]["protected_boxes"]:
            p_reg = db.Region(db.Box(
                math.floor((box[0] - clr) / dbu + 1e-12),
                math.floor((box[1] - clr) / dbu + 1e-12),
                math.ceil((box[2] + clr) / dbu - 1e-12),
                math.ceil((box[3] + clr) / dbu - 1e-12),
            ))
            self.assertTrue((fill_r & p_reg).is_empty(), f"Fill intruded into protected box {box}")

    def test_per_primitive_acute_same_layer_and_cross_layer(self):
        """Per-primitive expansion regression: expand each original primitive independently before union.

        Two right triangles sharing a diagonal form a 100x100 um square with 45-degree acute
        corners. Pre-merging collapses those corners into 90 degrees, whereas per-primitive
        mode=2 expansion preserves each triangle's acute-corner protrusion.
        """
        p = db.Point
        tri_a = db.Polygon([p(0, 0), p(100_000, 0), p(100_000, 100_000)])
        tri_b = db.Polygon([p(0, 0), p(0, 100_000), p(100_000, 100_000)])
        size_d = 10_000 + fill_engine.POSITIVE_CLEARANCE_MARGIN_DBU  # 10003 DBU

        # Independent per-primitive reference vs pre-merged baseline
        ref_excl = db.Region()
        for poly in (tri_a, tri_b):
            ref_excl.insert(db.Region(poly).sized(size_d, size_d, 2))
        ref_excl.merge()
        pre_merged_excl = db.Region([tri_a, tri_b]).merged().sized(size_d, size_d, 2).merged()
        self.assertGreater((ref_excl ^ pre_merged_excl).area() * 1e-6, 100.0)

        window = db.Region(db.Box(-25_000, -25_000, 125_000, 125_000))
        ctx = {
            "top_cell": "TEST",
            "dbu_um": 0.001,
            "safe_radius_um": 500.0,
            "aux_layers": [],
            "protected_boxes": [],
        }

        for mode_name, layers_for_tris in (("same_layer", ((1, 0), (1, 0))),
                                           ("cross_layer", ((1, 0), (2, 0)))):
            src = self.root / f"triangles_{mode_name}.gds"
            layout = db.Layout()
            layout.dbu = 0.001
            top = layout.create_cell("TEST")
            top.shapes(layout.layer(*layers_for_tris[0])).insert(tri_a)
            top.shapes(layout.layer(*layers_for_tris[1])).insert(tri_b)
            _save_gds(layout, src)

            # Shared-edge acute triangles counterexample parameters (horizontal 2/5/10 um)
            dst = self.root / f"triangles_{mode_name}_out.gds"
            plan = _plan_with_fill(enabled=True, pattern="horizontal", width_um=2.0, pitch_um=5.0,
                                   clearance_um=10.0, layer=[8, 0])
            res = process(src, dst, plan=plan, context=ctx)
            rb = inspect_gds(dst, plan=plan, context=ctx, fill_layer=res["fill_layer"])
            self.assertEqual(rb["coverage"], res["coverage"])

            rd = db.Layout()
            rd.read(str(dst))
            actual_win = _independent_region(rd, "TEST", (8, 0)) & window
            bars = db.Region([db.Box(-50_000, y - 1_000, 150_000, y + 1_000) for y in range(-30_000, 140_000, 5_000)])
            ref_win = (bars & window) - ref_excl
            merged_win = (bars & window) - pre_merged_excl
            self.assertEqual((actual_win ^ ref_win).area(), 0, f"{mode_name} differed from per-primitive reference")
            self.assertGreater((actual_win ^ merged_win).area() * 1e-6, 40.0,
                               f"{mode_name} unexpectedly matched pre-merged exclusion")

            # Verify all four patterns on the acute pair (per-primitive match + Euclidean clearance)
            for pattern in ("horizontal", "vertical", "diagonal", "staggered"):
                with self.subTest(mode=mode_name, pattern=pattern):
                    pdst = self.root / f"triangles_{mode_name}_{pattern}.gds"
                    pplan = _plan_with_fill(enabled=True, pattern=pattern, width_um=4.0, pitch_um=20.0,
                                            clearance_um=10.0, dash_um=40.0, duty=0.5, layer=[8, 0])
                    pres = process(src, pdst, plan=pplan, context=ctx)
                    prb = inspect_gds(pdst, plan=pplan, context=ctx, fill_layer=pres["fill_layer"])
                    self.assertEqual(prb["coverage"], pres["coverage"])
                    self.assertGreater(pres["coverage"]["fill_um2"], 0.0)
                    self.assertEqual(pres["coverage"]["overlap_um2"], 0.0)

                    prd = db.Layout()
                    prd.read(str(pdst))
                    fill_r = _independent_region(prd, "TEST", (8, 0))
                    # Must have zero intrusion into the exact per-primitive exclusion envelope!
                    self.assertTrue((fill_r & ref_excl).is_empty(),
                                    f"Fill intruded into per-primitive exclusion for {mode_name}/{pattern}")
                    avoid_r = db.Region([tri_a, tri_b]).merged()
                    self.assertTrue(fill_r.separation_check(avoid_r, 10_000, False, db.Region.Euclidian).is_empty())

    def test_per_primitive_path_and_acute_crossing_tile_boundaries(self):
        """Non-Manhattan width-bearing paths and acute polygons crossing tile edges must not get fake corners."""
        p = db.Point
        src = self.root / "cross_tile_path.gds"
        layout = db.Layout()
        layout.dbu = 0.001
        top = layout.create_cell("TEST")
        ly1 = layout.layer(1, 0)
        ly2 = layout.layer(2, 0)

        # Diagonal width-bearing path crossing x=0, x=40, x=80, y=0, y=40, y=80 tile cuts
        path_a = db.Path([p(-95_000, -65_000), p(15_000, 35_000), p(110_000, 10_000)], 12_000, 6_000, 6_000, True)
        path_b = db.Path([p(-80_000, 90_000), p(90_000, -70_000)], 10_000)
        tri_1 = db.Polygon([p(20_000, 20_000), p(120_000, 20_000), p(120_000, 120_000)])
        tri_2 = db.Polygon([p(20_000, 20_000), p(20_000, 120_000), p(120_000, 120_000)])
        top.shapes(ly1).insert(path_a)
        top.shapes(ly1).insert(tri_1)
        top.shapes(ly2).insert(path_b)
        top.shapes(ly2).insert(tri_2)
        _save_gds(layout, src)

        ctx = {
            "top_cell": "TEST",
            "dbu_um": 0.001,
            "safe_radius_um": 320.0,
            "aux_layers": [],
            "protected_boxes": [],
        }
        size_d = 10_000 + fill_engine.POSITIVE_CLEARANCE_MARGIN_DBU
        ref_excl = db.Region()
        for poly in (path_a.polygon(), path_b.polygon(), tri_1, tri_2):
            ref_excl.insert(db.Region(poly).sized(size_d, size_d, 2))
        ref_excl.merge()

        for pattern in ("horizontal", "vertical", "diagonal", "staggered"):
            with self.subTest(pattern=pattern):
                dst_one = self.root / f"cross_tile_one_{pattern}.gds"
                dst_many = self.root / f"cross_tile_many_{pattern}.gds"
                plan = _plan_with_fill(enabled=True, pattern=pattern, width_um=4.0, pitch_um=18.0,
                                       clearance_um=10.0, dash_um=36.0, duty=0.55, layer=[8, 0])
                with mock.patch.object(fill_engine, "DEFAULT_TILE_SIZE_UM", 20_000.0):
                    r_one = process(src, dst_one, plan=plan, context=ctx)
                # Tile cuts every 45 um directly slice the paths and triangles into many tiles
                with mock.patch.object(fill_engine, "DEFAULT_TILE_SIZE_UM", 45.0):
                    r_many = process(src, dst_many, plan=plan, context=ctx)
                    rb_many = inspect_gds(dst_many, plan=plan, context=ctx, fill_layer=r_many["fill_layer"])

                self.assertEqual(rb_many["coverage"], r_many["coverage"])
                for key in ("original_um2", "fill_um2", "union_um2"):
                    self.assertAlmostEqual(r_one["coverage"][key], r_many["coverage"][key], delta=0.05)
                self.assertEqual(r_many["coverage"]["overlap_um2"], 0.0)
                l1 = db.Layout(); l1.read(str(dst_one))
                l2 = db.Layout(); l2.read(str(dst_many))
                f1 = _independent_region(l1, "TEST", (8, 0))
                f2 = _independent_region(l2, "TEST", (8, 0))
                # Sub-DBU snapping of diagonal/curved cuts at 45 um tile boundaries must stay < 0.05 um^2
                # with zero fake expanded corners and exact Euclidean clearance >= 10 um.
                self.assertLess((f1 ^ f2).area() * 1e-6, 0.05, f"Tile cutting altered fill for {pattern}")
                self.assertLess((f2 & ref_excl).area() * 1e-6, 0.02,
                                f"Fill intruded beyond sub-DBU rounding into per-primitive exclusion for {pattern}")
                self.assertIsNone(
                    fill_clearance.find_source_clearance_violation(
                        l2, l2.cell("TEST"), (8, 0), [(1, 0), (2, 0)], 10_000,
                        start_t=0.0, time_budget_s=1e12,
                    )
                )

    def test_per_primitive_complex_subcell_instance(self):
        """Subcell placed with non-90deg ICplxTrans (angle + magnification) expands each transformed primitive."""
        p = db.Point
        src = self.root / "complex_inst.gds"
        layout = db.Layout()
        layout.dbu = 0.001
        sub = layout.create_cell("SUB")
        ly1 = layout.layer(1, 0)
        tri_a = db.Polygon([p(0, 0), p(60_000, 0), p(60_000, 60_000)])
        tri_b = db.Polygon([p(0, 0), p(0, 60_000), p(60_000, 60_000)])
        sub.shapes(ly1).insert(tri_a)
        sub.shapes(ly1).insert(tri_b)
        top = layout.create_cell("TEST")
        tr = db.ICplxTrans(1.25, 37.0, False, db.Vector(-40_000, -20_000))
        top.insert(db.CellInstArray(sub.cell_index(), tr))
        _save_gds(layout, src)

        ctx = {"top_cell": "TEST", "dbu_um": 0.001, "safe_radius_um": 400.0, "aux_layers": [], "protected_boxes": []}
        plan = _plan_with_fill(enabled=True, pattern="horizontal", width_um=4.0, pitch_um=16.0,
                               clearance_um=10.0, layer=[8, 0])
        dst = self.root / "complex_inst_out.gds"
        res = process(src, dst, plan=plan, context=ctx)
        rb = inspect_gds(dst, plan=plan, context=ctx, fill_layer=res["fill_layer"])
        self.assertEqual(rb["coverage"], res["coverage"])

        # Independent transformed per-primitive exclusion reference
        size_d = 10_000 + fill_engine.POSITIVE_CLEARANCE_MARGIN_DBU
        ref_excl = db.Region()
        for poly in (tri_a, tri_b):
            ref_excl.insert(db.Region(poly.transformed(tr)).sized(size_d, size_d, 2))
        ref_excl.merge()
        rd = db.Layout(); rd.read(str(dst))
        fill_r = _independent_region(rd, "TEST", (8, 0))
        self.assertFalse(fill_r.is_empty())
        self.assertTrue((fill_r & ref_excl).is_empty())

    def test_decimal_clearance_ceiling_no_epsilon_under_rounding(self):
        """Decimal ceiling rounds any positive clearance up to >= 1 DBU without subtracting epsilon."""
        self.assertEqual(fill_validate.clearance_to_dbu(0, 0.001), 0)
        self.assertEqual(fill_validate.clearance_to_dbu(0.0, 0.001), 0)
        self.assertEqual(fill_validate.clearance_to_dbu(120, 0.001), 120_000)
        self.assertEqual(fill_validate.clearance_to_dbu(17.005, 0.001), 17_005)
        self.assertEqual(fill_validate.clearance_to_dbu(10.0001, 0.001), 10_001)
        # Tiny positive values must NEVER round down to 0 or lose precision to a float epsilon!
        self.assertEqual(fill_validate.clearance_to_dbu(1e-16, 0.001), 1)
        self.assertEqual(fill_validate.clearance_to_dbu(10.0000000000005, 0.001), 10_001)
        self.assertEqual(fill_validate.clearance_to_dbu(0.0005, 0.0005), 1)
        self.assertEqual(fill_validate.clearance_to_dbu(0.00051, 0.0005), 2)

    def test_exact_boundary_sub_dbu_slanted_containment_zero_and_holes(self):
        """Verify exact integer uncut-edge predicate on ==d, <d (by 1e-6 DBU), >d, d=0, holes, and containment."""
        p = db.Point

        # 1. Exact integer math on degenerate edge & sub-DBU shortfall on shallow slanted edge
        # Source edge (0,0)->(1000000,1), fill point (1,120000): dist = (1000000*120000-1)/sqrt(1000000^2+1) < 120000
        below, num, den = fill_clearance.segment_distance_below(
            1, 120_000, 1, 150_000, 0, 0, 1_000_000, 1, 120_000, 120_000 ** 2
        )
        self.assertTrue(below)
        self.assertLess(num, (120_000 ** 2) * den)
        # Degenerate zero-length segment
        deg_bad, _, _ = fill_clearance.segment_distance_below(0, 0, 0, 0, 99, 0, 99, 0, 100, 10_000)
        deg_ok, _, _ = fill_clearance.segment_distance_below(0, 0, 0, 0, 100, 0, 100, 0, 100, 10_000)
        self.assertTrue(deg_bad)
        self.assertFalse(deg_ok)

        # Helper to build a minimal GDS with source polygons on (1,0) and fill polygons on (8,0)
        def write_pair(name, src_polys, fill_polys, safe_r=2000.0):
            path = self.root / f"bound_{name}.gds"
            lay = db.Layout(); lay.dbu = 0.001
            top = lay.create_cell("TEST")
            l1 = lay.layer(1, 0); l8 = lay.layer(8, 0)
            for sp in src_polys:
                top.shapes(l1).insert(sp)
            for fp in fill_polys:
                top.shapes(l8).insert(fp)
            _save_gds(lay, path)
            ctx = {"top_cell": "TEST", "dbu_um": 0.001, "safe_radius_um": safe_r,
                   "aux_layers": [], "protected_boxes": []}
            return path, ctx

        # 2. Sub-DBU shortfall (119999.99999894 < 120000) MUST be rejected by inspect_gds (even though KLayout sep_check(d) misses it!)
        slanted_src = db.Polygon([p(0, 0), p(1_000_000, 1), p(1_000_000, -200_000), p(0, -200_000)])
        slanted_fill = db.Polygon([p(1, 120_000), p(1, 150_000), p(10_000, 150_000)])
        path_sub, ctx_sub = write_pair("sub_dbu", [slanted_src], [slanted_fill])
        raw_before = path_sub.read_bytes()
        plan_120 = _plan_with_fill(enabled=True, pattern="horizontal", width_um=5.0, pitch_um=20.0,
                                   clearance_um=120.0, layer=[8, 0])
        with self.assertRaises(FillError) as err:
            inspect_gds(path_sub, plan=plan_120, context=ctx_sub, fill_layer=[8, 0])
        self.assertEqual(err.exception.code, "FILL_CLEARANCE")
        self.assertEqual(path_sub.read_bytes(), raw_before)  # inspect_gds is strictly read-only

        # 3. Exact equality (dist == 120000) ALLOWED; +1 DBU (dist == 120001) ALLOWED; -1 DBU (119999) REJECTED
        rect_src = db.Box(0, -200_000, 500_000, 0)
        for label, y_bot, should_pass in (("eq_d", 120_000, True), ("gt_d", 120_001, True), ("lt_d", 119_999, False)):
            pth, c = write_pair(label, [rect_src], [db.Box(0, y_bot, 100_000, y_bot + 20_000)])
            if should_pass:
                rb = inspect_gds(pth, plan=plan_120, context=c, fill_layer=[8, 0])
                self.assertGreater(rb["coverage"]["fill_um2"], 0.0)
            else:
                with self.assertRaises(FillError) as e:
                    inspect_gds(pth, plan=plan_120, context=c, fill_layer=[8, 0])
                self.assertEqual(e.exception.code, "FILL_CLEARANCE")

        # 4. Zero clearance (d == 0): exact boundary touch ALLOWED, positive-area overlap & containment REJECTED
        plan_0 = _plan_with_fill(enabled=True, pattern="horizontal", width_um=5.0, pitch_um=20.0,
                                 clearance_um=0.0, layer=[8, 0])
        p_touch, c_touch = write_pair("d0_touch", [db.Box(0, 0, 100_000, 100_000)],
                                      [db.Box(100_000, 0, 200_000, 100_000)])
        self.assertGreater(inspect_gds(p_touch, plan=plan_0, context=c_touch, fill_layer=[8, 0])["coverage"]["fill_um2"], 0.0)

        p_ovl, c_ovl = write_pair("d0_ovl", [db.Box(0, 0, 100_000, 100_000)],
                                  [db.Box(99_999, 0, 200_000, 100_000)])
        with self.assertRaises(FillError) as e:
            inspect_gds(p_ovl, plan=plan_0, context=c_ovl, fill_layer=[8, 0])
        self.assertEqual(e.exception.code, "FILL_CLEARANCE")

        # 5. Containment (fill strictly inside source polygon with edges > d apart!) MUST be rejected
        p_cont, c_cont = write_pair("contained", [db.Box(-500_000, -500_000, 500_000, 500_000)],
                                    [db.Box(-50_000, -50_000, 50_000, 50_000)])
        with self.assertRaises(FillError) as e:
            inspect_gds(p_cont, plan=plan_120, context=c_cont, fill_layer=[8, 0])
        self.assertEqual(e.exception.code, "FILL_CLEARANCE")

        # 6. Hole clearance violation (fill inside ring hole, 119.999 um from inner hole edge < 120 um)
        ring = db.Polygon([p(-400_000, -400_000), p(400_000, -400_000), p(400_000, 400_000), p(-400_000, 400_000)])
        ring.insert_hole([p(-200_000, -200_000), p(-200_000, 200_000), p(200_000, 200_000), p(200_000, -200_000)])
        p_hole_bad, c_hb = write_pair("hole_bad", [ring], [db.Box(-80_001, -20_000, 20_000, 20_000)])
        with self.assertRaises(FillError) as e:
            inspect_gds(p_hole_bad, plan=plan_120, context=c_hb, fill_layer=[8, 0])
        self.assertEqual(e.exception.code, "FILL_CLEARANCE")
        p_hole_ok, c_ho = write_pair("hole_ok", [ring], [db.Box(-80_000, -20_000, 20_000, 20_000)])
        self.assertGreater(inspect_gds(p_hole_ok, plan=plan_120, context=c_ho, fill_layer=[8, 0])["coverage"]["fill_um2"], 0.0)

        # 7. Long cross-tile slanted edge (spanning multiple clearance tiles) rejected when < d, allowed when == d
        long_src = db.Polygon([p(-1_200_000, 0), p(1_200_000, 1), p(1_200_000, -50_000), p(-1_200_000, -50_000)])
        long_fill = db.Polygon([p(100_000, 120_000), p(100_000, 150_000), p(120_000, 150_000)])
        p_long, c_long = write_pair("long_cross_tile", [long_src], [long_fill])
        with self.assertRaises(FillError) as e:
            inspect_gds(p_long, plan=plan_120, context=c_long, fill_layer=[8, 0])
        self.assertEqual(e.exception.code, "FILL_CLEARANCE")

    def test_bounded_retry_success_and_exhaustion_clean_failure(self):
        """Verify +3->+6->+12 DBU retry converges cleanly from unfilled source and failure leaves no artifacts."""
        src = self.root / "retry_src.gds"
        ctx = _make_synthetic_wafer(src, safe_radius_um=1500.0)
        plan = _plan_with_fill(enabled=True, pattern="staggered", width_um=10.0, pitch_um=80.0,
                               clearance_um=15.0, dash_um=160.0, duty=0.5, layer=[8, 0])

        # Case A: First attempt (+3) simulates under-clearance; second attempt (+6) succeeds from fresh source!
        dst_ok = self.root / "retry_ok" / "wafer.gds"
        real_gen = fill_engine._generate_fill_into_layout
        seen_margins = []

        def fail_first_gen(layout, top, c, prm, safe_reg, fl, *, clearance_margin_dbu=3, **kwargs):
            seen_margins.append(clearance_margin_dbu)
            if len(seen_margins) == 1:
                # Inject a deliberate clearance-violating box near ring edge (r_outer=400 um, clearance=15 um)
                top.shapes(layout.layer(*fl)).insert(db.Box(405_000, -10_000, 420_000, 10_000))
                return 1
            return real_gen(layout, top, c, prm, safe_reg, fl, clearance_margin_dbu=clearance_margin_dbu, **kwargs)

        with mock.patch.object(fill_engine, "_generate_fill_into_layout", side_effect=fail_first_gen):
            res = process(src, dst_ok, plan=plan, context=ctx)

        self.assertEqual(seen_margins, [3, 6])
        self.assertTrue(dst_ok.is_file())
        # Zero leftover .tmp files in output directory
        self.assertEqual([p.name for p in dst_ok.parent.iterdir()], ["wafer.gds"])
        # Readback matches and original layers have zero XOR (retry did not overlay old fill or alter source)
        rb = inspect_gds(dst_ok, plan=plan, context=ctx, fill_layer=res["fill_layer"])
        self.assertEqual(rb["coverage"], res["coverage"])
        orig_l = db.Layout(); orig_l.read(str(src))
        out_l = db.Layout(); out_l.read(str(dst_ok))
        for pair in ((1, 0), (2, 0)):
            self.assertTrue((_independent_region(orig_l, "WAFER_STUDIO", pair)
                             ^ _independent_region(out_l, "WAFER_STUDIO", pair)).is_empty())

        # Case B: All 3 retries (+3, +6, +12) exhausted -> raises FILL_CLEARANCE with rich details & leaves NO files!
        dst_fail = self.root / "retry_fail" / "wafer.gds"
        exhausted_margins = []

        def always_under_gen(layout, top, c, prm, safe_reg, fl, *, clearance_margin_dbu=3, **kwargs):
            exhausted_margins.append(clearance_margin_dbu)
            top.shapes(layout.layer(*fl)).insert(db.Box(405_000, -10_000, 420_000, 10_000))
            return 1

        with mock.patch.object(fill_engine, "_generate_fill_into_layout", side_effect=always_under_gen):
            with self.assertRaises(FillError) as err:
                process(src, dst_fail, plan=plan, context=ctx)

        self.assertEqual(exhausted_margins, [3, 6, 12])
        self.assertEqual(err.exception.code, "FILL_CLEARANCE")
        self.assertEqual(err.exception.field, "fill.clearance_um")
        self.assertEqual(err.exception.details.get("margins_tried_dbu"), [3, 6, 12])
        self.assertEqual(err.exception.details.get("target_clearance_dbu"), 15_000)
        self.assertFalse(dst_fail.exists())
        self.assertEqual(list(dst_fail.parent.iterdir()), [])

    def test_file_safety_atomic_commit_preexisting_target_and_same_path(self):
        """Verify failures never corrupt/delete preexisting targets or source aliases, leaving zero temp files."""
        src = self.root / "safe_src.gds"
        ctx = _make_synthetic_wafer(src, safe_radius_um=1500.0)
        src_bytes = src.read_bytes()
        plan_on = _plan_with_fill(enabled=True, pattern="horizontal", width_um=10.0, pitch_um=80.0,
                                  clearance_um=15.0, layer=[8, 0])
        plan_off = _plan_with_fill(enabled=False)

        # 1. Same path & alias (relative '..' and Windows case-variant) rejected for both enabled and disabled
        aliases = [
            src,
            src.parent / "." / src.name,
            src.parent / src.parent.name / ".." / src.name if False else Path(str(src.parent) + "/../" + src.parent.name + "/" + src.name),
        ]
        if os.name == "nt":
            aliases.append(src.with_name(src.name.upper()))
        for alias in aliases:
            for label, pl in (("enabled", plan_on), ("disabled", plan_off)):
                with self.subTest(alias=str(alias), mode=label):
                    with self.assertRaises(FillError) as err:
                        process(src, alias, plan=pl, context=ctx)
                    self.assertEqual(err.exception.code, "FILL_INVALID")
                    self.assertEqual(src.read_bytes(), src_bytes)

        # 2. Retry exhaustion with PRE-EXISTING target: preserves pre-existing target bytes, zero .tmp leftovers
        pre_dir = self.root / "preexisting_retry"
        pre_dir.mkdir()
        pre_target = pre_dir / "wafer.gds"
        sentinel = b"PREEXISTING_TARGET_CONTENT_DO_NOT_TOUCH"
        pre_target.write_bytes(sentinel)

        def always_under_gen(layout, top, c, prm, safe_reg, fl, *, clearance_margin_dbu=3, **kwargs):
            top.shapes(layout.layer(*fl)).insert(db.Box(405_000, -10_000, 420_000, 10_000))
            return 1

        with mock.patch.object(fill_engine, "_generate_fill_into_layout", side_effect=always_under_gen):
            with self.assertRaises(FillError) as err:
                process(src, pre_target, plan=plan_on, context=ctx)
        self.assertEqual(err.exception.code, "FILL_CLEARANCE")
        self.assertEqual(pre_target.read_bytes(), sentinel)
        self.assertEqual([p.name for p in pre_dir.iterdir()], ["wafer.gds"])

        # 3. Late failure during _measure_coverage (enabled=True AND enabled=False): pre-existing target intact
        for label, pl in (("enabled_cov_fail", plan_on), ("disabled_cov_fail", plan_off)):
            late_dir = self.root / label
            late_dir.mkdir()
            late_target = late_dir / "wafer.gds"
            late_target.write_bytes(sentinel)
            with mock.patch.object(fill_engine, "_measure_coverage", side_effect=RuntimeError("boom coverage")):
                with self.assertRaisesRegex(RuntimeError, "boom coverage"):
                    process(src, late_target, plan=pl, context=ctx)
            self.assertEqual(late_target.read_bytes(), sentinel)
            self.assertEqual([p.name for p in late_dir.iterdir()], ["wafer.gds"])

        # 4. Late failure during extract_preview_segments (enabled=True): pre-existing target intact, zero .tmp
        prev_dir = self.root / "enabled_prev_fail"
        prev_dir.mkdir()
        prev_target = prev_dir / "wafer.gds"
        prev_target.write_bytes(sentinel)
        with mock.patch.object(fill_engine, "extract_preview_segments", side_effect=RuntimeError("boom preview")):
            with self.assertRaisesRegex(RuntimeError, "boom preview"):
                process(src, prev_target, plan=plan_on, context=ctx)
        self.assertEqual(prev_target.read_bytes(), sentinel)
        self.assertEqual([p.name for p in prev_dir.iterdir()], ["wafer.gds"])

        # 5. Normal success paths (disabled & enabled) atomically replace pre-existing target with zero .tmp leftovers
        ok_off_dir = self.root / "ok_off_replace"
        ok_off_dir.mkdir()
        ok_off_target = ok_off_dir / "wafer.gds"
        ok_off_target.write_bytes(sentinel)
        res_off = process(src, ok_off_target, plan=plan_off, context=ctx)
        self.assertEqual(ok_off_target.read_bytes(), src_bytes)
        self.assertEqual([p.name for p in ok_off_dir.iterdir()], ["wafer.gds"])
        self.assertEqual(inspect_gds(ok_off_target, plan=plan_off, context=ctx, fill_layer=None)["coverage"],
                         res_off["coverage"])

        ok_on_dir = self.root / "ok_on_replace"
        ok_on_dir.mkdir()
        ok_on_target = ok_on_dir / "wafer.gds"
        ok_on_target.write_bytes(sentinel)
        res_on = process(src, ok_on_target, plan=plan_on, context=ctx)
        self.assertNotEqual(ok_on_target.read_bytes(), sentinel)
        self.assertEqual([p.name for p in ok_on_dir.iterdir()], ["wafer.gds"])
        self.assertEqual(inspect_gds(ok_on_target, plan=plan_on, context=ctx, fill_layer=res_on["fill_layer"])["coverage"],
                         res_on["coverage"])
        self.assertEqual(src.read_bytes(), src_bytes)

    def test_zero_clearance_exact_edges_sectors_holes_collinear_and_cross_tile(self):
        """Verify d=0 uncut-edge, vertex-sector, collinear, hole, and cross-tile checks without false rejects."""
        p = db.Point
        plan_0 = _plan_with_fill(enabled=True, pattern="horizontal", width_um=2.0, pitch_um=5.0,
                                 clearance_um=0.0, layer=[8, 0])

        def write_case(name, src_polys, fill_polys, safe_r=3000.0, extra_layer_polys=None):
            path = self.root / f"d0_{name}.gds"
            lay = db.Layout()
            lay.dbu = 0.001
            top = lay.create_cell("TEST")
            l1 = lay.layer(1, 0)
            l8 = lay.layer(8, 0)
            for sp in src_polys:
                top.shapes(l1).insert(sp)
            for fp in fill_polys:
                top.shapes(l8).insert(fp)
            if extra_layer_polys:
                for pair, polys in extra_layer_polys.items():
                    lx = lay.layer(*pair)
                    for ep in polys:
                        top.shapes(lx).insert(ep)
            _save_gds(lay, path)
            ctx = {"top_cell": "TEST", "dbu_um": 0.001, "safe_radius_um": safe_r,
                   "aux_layers": [], "protected_boxes": []}
            return path, ctx

        # 1. Sub-DBU sliver crossing where KLayout boolean (fill & avoid) rounds to EMPTY
        #    and avoid edge (0,0)->(20,0) is horizontal (zero-height edge bbox!).
        avoid_box = db.Box(0, -20, 20, 0)
        sliver = db.Polygon([p(1, -1), p(20, 19), p(19, 20)])
        self.assertTrue((db.Region(avoid_box) & db.Region(sliver)).is_empty())
        p_sliv, c_sliv = write_case("sliver_crossing", [avoid_box], [sliver])
        raw_sliv = p_sliv.read_bytes()
        with self.assertRaises(FillError) as err:
            inspect_gds(p_sliv, plan=plan_0, context=c_sliv, fill_layer=[8, 0])
        self.assertEqual(err.exception.code, "FILL_CLEARANCE")
        self.assertEqual(p_sliv.read_bytes(), raw_sliv)  # read-only, never patches

        # 2. Legal d=0 external point contact, full & partial opposite-direction shared edges
        base_box = db.Box(0, 0, 100_000, 100_000)
        legal_cases = [
            ("corner_point", [base_box], [db.Box(100_000, 100_000, 150_000, 150_000)]),
            ("full_coedge", [base_box], [db.Box(100_000, 0, 150_000, 100_000)]),
            ("partial_coedge", [base_box], [db.Box(100_000, 20_000, 150_000, 80_000)]),
            ("vertex_on_open_edge_ext", [db.Box(0, -100_000, 100_000, 0)],
             [db.Polygon([p(50_000, 0), p(40_000, 20_000), p(60_000, 20_000)])]),
            ("near_collinear_ext", [db.Polygon([p(0, 0), p(1_000_000, 1), p(1_000_000, -10_000), p(0, -10_000)])],
             [db.Polygon([p(0, 0), p(0, 10_000), p(1_000_000, 10_000), p(1_000_000, 2)])]),
        ]
        for label, srcs, fills in legal_cases:
            with self.subTest(legal=label):
                pth, c = write_case(f"ok_{label}", srcs, fills)
                rb = inspect_gds(pth, plan=plan_0, context=c, fill_layer=[8, 0])
                self.assertGreater(rb["coverage"]["fill_um2"], 0.0)
                self.assertEqual(rb["coverage"]["overlap_um2"], 0.0)

        # 3. Vertex-through-vertex, reflex-vertex wrap, same-direction co-edge, coincident, near-collinear dip
        l_shape = db.Polygon([p(0, 0), p(0, 100_000), p(-100_000, 100_000),
                              p(-100_000, -100_000), p(100_000, -100_000), p(100_000, 0)])
        # Legal fill sitting cleanly in Quadrant I touching L-shape's reflex corner (0,0)
        p_l_ok, c_l_ok = write_case("l_ok", [l_shape], [db.Box(0, 0, 50_000, 50_000)])
        self.assertGreater(inspect_gds(p_l_ok, plan=plan_0, context=c_l_ok, fill_layer=[8, 0])["coverage"]["fill_um2"], 0.0)

        # Reflex fill wrapping around vertex (50_000, 0) of avoid Box(0,-100_000,100_000,0)
        reflex_fill = db.Polygon([
            p(50_000, 0), p(60_000, 20_000), p(120_000, 20_000), p(120_000, -20_000),
            p(-20_000, -20_000), p(-20_000, 20_000), p(40_000, 20_000),
        ])
        illegal_cases = [
            ("vertex_through_corner", [db.Box(0, -100, 100, 0)],
             [db.Polygon([p(99, -1), p(99, 10), p(101, 1)])]),
            ("l_reflex_intrude", [l_shape],
             [db.Polygon([p(0, 0), p(-1, 50_000), p(50_000, 50_000)])]),
            ("reflex_wrap", [db.Box(0, -100_000, 100_000, 0)], [reflex_fill]),
            ("coincident", [db.Box(0, 0, 50_000, 50_000)], [db.Box(0, 0, 50_000, 50_000)]),
            ("same_dir_coedge", [db.Polygon([p(0, 0), p(1_000_000, 1), p(1_000_000, -10_000), p(0, -10_000)])],
             [db.Polygon([p(0, 0), p(1_000_000, 1), p(1_000_000, 0)])]),
            ("near_collinear_cross", [db.Polygon([p(0, 0), p(1_000_000, 1), p(1_000_000, -10_000), p(0, -10_000)])],
             [db.Polygon([p(1, 1), p(999_999, 0), p(999_999, 5_000), p(1, 5_000)])]),
        ]
        for label, srcs, fills in illegal_cases:
            with self.subTest(illegal=label):
                pth, c = write_case(f"bad_{label}", srcs, fills)
                with self.assertRaises(FillError) as err:
                    inspect_gds(pth, plan=plan_0, context=c, fill_layer=[8, 0])
                self.assertEqual(err.exception.code, "FILL_CLEARANCE")

        # Direct integer predicate check for same-direction vs opposite-direction collinear edges
        # Box A (CW): (0,0)->(0,10)->(10,10)->(10,0), top edge (0,10)->(10,10), interior below (y < 10)
        # Box B above (CW): bottom edge (10,10)->(0,10), interior above (y > 10) -> legal opposite co-edge
        self.assertIsNone(fill_clearance.edges_intrude_zero(
            10, 20, 10, 10, 0, 10, 0, 20,
            0, 0, 0, 10, 10, 10, 10, 0,
        ))
        # Same-direction top edge (0,10)->(10,10) with interior also below -> illegal overlap!
        self.assertEqual(fill_clearance.edges_intrude_zero(
            0, 5, 0, 10, 10, 10, 10, 5,
            0, 0, 0, 10, 10, 10, 10, 0,
        ), "overlap")

        # 4. Holes after GDSII keyhole-slit roundtrip: legal external hole-edge contact vs sub-DBU crossing
        ring = db.Polygon(db.Box(0, 0, 200_000, 200_000))
        ring.insert_hole(db.Box(40_000, 40_000, 160_000, 160_000))
        # Legal fill touching hole corner & edge (including GDSII keyhole-slit bridge vertex!)
        p_h_ok, c_h_ok = write_case("hole_touch_ok", [ring], [db.Box(40_000, 40_000, 160_000, 160_000)])
        self.assertGreater(inspect_gds(p_h_ok, plan=plan_0, context=c_h_ok, fill_layer=[8, 0])["coverage"]["fill_um2"], 0.0)
        # Illegal sub-DBU sliver inside hole crossing hole edge y=160_000 into solid ring
        hole_sliver = db.Polygon([p(40_001, 160_001), p(40_020, 159_981), p(40_019, 159_980)])
        self.assertTrue((db.Region(ring) & db.Region(hole_sliver)).is_empty())
        p_h_bad, c_h_bad = write_case("hole_sliver_bad", [ring], [hole_sliver])
        with self.assertRaises(FillError) as err:
            inspect_gds(p_h_bad, plan=plan_0, context=c_h_bad, fill_layer=[8, 0])
        self.assertEqual(err.exception.code, "FILL_CLEARANCE")

        # 5. Cross-tile long uncut edges crossing in middle tile (tile_step is 2_000_000 DBU)
        #    Source slanted edge spans x in [-2_500_000, 2_500_000], crossing y=0 near x=0;
        #    fill horizontal edge crosses it at y=0 with sub-DBU sliver overlap across tile boundary.
        long_tri = db.Polygon([p(-2_500_000, -1), p(2_500_000, 1), p(2_500_000, -50_000)])
        cross_fill = db.Polygon([p(-1_000_000, 0), p(1_000_000, 0), p(1_000_000, 20_000), p(-1_000_000, 20_000)])
        p_xt, c_xt = write_case("cross_tile_d0", [long_tri], [cross_fill], safe_r=3500.0)
        with self.assertRaises(FillError) as err:
            inspect_gds(p_xt, plan=plan_0, context=c_xt, fill_layer=[8, 0])
        self.assertEqual(err.exception.code, "FILL_CLEARANCE")

        # 6. Layer selection independence at d=0: overlap on non-avoided layer (2,0) allowed, crossing on (1,0) rejected
        plan_sel = _plan_with_fill(enabled=True, pattern="horizontal", width_um=2.0, pitch_um=5.0,
                                   clearance_um=0.0, layer=[8, 0], avoid_layers=[[1, 0]], measure_layers=[[2, 0]])
        p_sel, c_sel = write_case(
            "layer_sel_d0",
            [db.Box(500_000, 500_000, 600_000, 600_000)],
            [db.Box(0, 0, 50_000, 50_000)],
            extra_layer_polys={(2, 0): [db.Box(0, 0, 50_000, 50_000)]},
        )
        rb_sel = inspect_gds(p_sel, plan=plan_sel, context=c_sel, fill_layer=[8, 0])
        self.assertGreater(rb_sel["coverage"]["overlap_um2"], 0.0)

    def test_zero_clearance_odd_triangle_e2e_retry_one_dbu_control_and_small_radius(self):
        """End-to-end odd-grid triangle at d=0 triggers bounded retry with exact rational zero overlap."""
        p = db.Point

        def _exact_area2(poly_pts):
            return sum(x * v - y * u for (x, y), (u, v) in zip(poly_pts, poly_pts[1:] + poly_pts[:1]))

        def _exact_cross(a, b, pt):
            return (b[0] - a[0]) * (pt[1] - a[1]) - (b[1] - a[1]) * (pt[0] - a[0])

        def _clip_convex_tri(poly_pts, tri_pts):
            sign = 1 if _exact_area2(tri_pts) > 0 else -1
            out = poly_pts
            for a, b in zip(tri_pts, tri_pts[1:] + tri_pts[:1]):
                nxt = []
                for q1, q2 in zip(out, out[1:] + out[:1]):
                    d1 = _exact_cross(a, b, q1) * sign
                    d2 = _exact_cross(a, b, q2) * sign
                    if d1 >= 0:
                        nxt.append(q1)
                    if d1 * d2 < 0:
                        t = d1 / (d1 - d2)
                        nxt.append((q1[0] + (q2[0] - q1[0]) * t, q1[1] + (q2[1] - q1[1]) * t))
                out = nxt
            return out

        # Synthesize odd-grid triangle (0,0)-(200003,0)-(0,130003) from scratch
        unit_gds = self.root / "odd_tri_unit.gds"
        lay = db.Layout()
        lay.dbu = 0.001
        ucell = lay.create_cell("UNIT")
        ucell.shapes(lay.layer(1, 0)).insert(db.Polygon([p(0, 0), p(200_003, 0), p(0, 130_003)]))
        _save_gds(lay, unit_gds)

        ws = Workspace(self.root / "odd_tri_ws", REPO_ROOT)
        with ws.locked():
            ws.import_files([("unit.gds", unit_gds.read_bytes())])
            st = ws.init()
            pl = deepcopy(st["plan"])
            pl["wafer"].update(diameter_mm=6.0, edge_exclusion_mm=1.0, gap_um=20.0)
            pl["fill"].update(enabled=True, pattern="horizontal", width_um=3.0, pitch_um=21.0, clearance_um=0.0)
            base = st["base_sha256"]
            arr = ws.action("arrange", {"plan": pl, "mode": "once", "base_sha256": base})
            req = {"plan": arr["plan"], "base_sha256": base}

            # 1. d = 0: attempt 1 uses margin=0, detects sub-DBU crossing, retries cleanly at +1 DBU
            real_gen = fill_engine._generate_fill_into_layout
            seen_d0_margins = []

            def spy_gen(*args, **kwargs):
                seen_d0_margins.append(kwargs.get("clearance_margin_dbu"))
                return real_gen(*args, **kwargs)

            with mock.patch.object(fill_engine, "_generate_fill_into_layout", side_effect=spy_gen):
                prev0 = ws.action("preview", req)
                exp0 = ws.action("export", {**req, "preview_sha256": prev0["preview_sha256"]})

            # Both preview and export must try 0 first and converge deterministically on +1 DBU
            self.assertEqual(seen_d0_margins, [0, 1, 0, 1])
            exp0_dir = ws.exports / exp0["artifacts"][0]["url"].split("/")[-2]
            m0_path = exp0_dir / "manifest.json"
            m0 = json.loads(m0_path.read_text(encoding="utf-8"))
            self.assertEqual(m0["fill"]["clearance_um"], 0.0)  # user target preserved
            self.assertEqual(prev0["coverage"], m0["coverage"])
            self.assertTrue(verify_export(m0_path)["ok"])

            # Exact rational half-plane clipping proves 0.0 overlap area across every fill polygon!
            out_lay = db.Layout()
            out_lay.read(str(exp0_dir / "wafer.gds"))
            out_top = out_lay.top_cell()
            tri_reg = _independent_region(out_lay, out_top.name, (1, 0))
            fill_reg = _independent_region(out_lay, out_top.name, tuple(m0["fill_layer"]))
            self.assertEqual(tri_reg.count(), 1)
            self.assertFalse(fill_reg.is_empty())
            tri_pts = [(Fraction(pt.x), Fraction(pt.y)) for pt in next(tri_reg.each()).each_point_hull()]
            exact_overlap = Fraction(0)
            for fp in fill_reg.each():
                clipped = _clip_convex_tri([(Fraction(pt.x), Fraction(pt.y)) for pt in fp.each_point_hull()], tri_pts)
                if clipped:
                    exact_overlap += abs(_exact_area2(clipped)) / 2
            self.assertEqual(exact_overlap, Fraction(0))

            # 2. d = 0.001 control on the exact same source
            req_ctrl = deepcopy(req)
            req_ctrl["plan"]["fill"]["clearance_um"] = 0.001
            prev1 = ws.action("preview", req_ctrl)
            exp1 = ws.action("export", {**req_ctrl, "preview_sha256": prev1["preview_sha256"]})
            exp1_dir = ws.exports / exp1["artifacts"][0]["url"].split("/")[-2]
            m1_path = exp1_dir / "manifest.json"
            m1 = json.loads(m1_path.read_text(encoding="utf-8"))
            self.assertEqual(prev1["coverage"], m1["coverage"])
            self.assertTrue(verify_export(m1_path)["ok"])

        # 3. Small-radius normal d=0 Manhattan layout succeeds on attempt 1 (margin=0, zero retries!)
        src_small = self.root / "small_d0_src.gds"
        dst_small = self.root / "small_d0_dst.gds"
        s_lay = db.Layout()
        s_lay.dbu = 0.001
        s_top = s_lay.create_cell("TEST")
        s_top.shapes(s_lay.layer(1, 0)).insert(db.Box(-60_000, -40_000, 60_000, 40_000))
        _save_gds(s_lay, src_small)
        small_ctx = {"top_cell": "TEST", "dbu_um": 0.001, "safe_radius_um": 250.0,
                     "aux_layers": [], "protected_boxes": []}
        small_plan = _plan_with_fill(enabled=True, pattern="horizontal", width_um=4.0, pitch_um=20.0,
                                     clearance_um=0.0, layer=[8, 0])
        small_margins = []

        def spy_small(*args, **kwargs):
            small_margins.append(kwargs.get("clearance_margin_dbu"))
            return real_gen(*args, **kwargs)

        with mock.patch.object(fill_engine, "_generate_fill_into_layout", side_effect=spy_small):
            res_small = process(src_small, dst_small, plan=small_plan, context=small_ctx)
        self.assertEqual(small_margins, [0])
        self.assertEqual(inspect_gds(dst_small, plan=small_plan, context=small_ctx, fill_layer=[8, 0])["coverage"],
                         res_small["coverage"])

        # 4. d=0 bounded retry exhaustion preserves pre-existing target, leaves zero .tmp, raises FILL_CLEARANCE
        ex_dir = self.root / "d0_exhaust"
        ex_dir.mkdir()
        ex_target = ex_dir / "wafer.gds"
        sentinel = b"D0_PREEXISTING_SENTINEL"
        ex_target.write_bytes(sentinel)
        ex_margins = []

        def always_sliver(layout, top, c, prm, safe_reg, fl, *, clearance_margin_dbu=0, **kwargs):
            ex_margins.append(clearance_margin_dbu)
            # Sub-DBU crossing against Box(-60_000, -40_000, 60_000, 40_000) top edge y=40_000
            top.shapes(layout.layer(*fl)).insert(db.Polygon([p(1, 39_999), p(20, 40_019), p(19, 40_020)]))
            return 1

        with mock.patch.object(fill_engine, "_generate_fill_into_layout", side_effect=always_sliver):
            with self.assertRaises(FillError) as err:
                process(src_small, ex_target, plan=small_plan, context=small_ctx)
        self.assertEqual(ex_margins, [0, 1, 2, 4])
        self.assertEqual(err.exception.code, "FILL_CLEARANCE")
        self.assertEqual(err.exception.details.get("margins_tried_dbu"), [0, 1, 2, 4])
        self.assertEqual(ex_target.read_bytes(), sentinel)
        self.assertEqual([f.name for f in ex_dir.iterdir()], ["wafer.gds"])

        # 5. d=0 retry becomes empty after attempt 1 failed clearance -> raises FILL_CLEARANCE, target intact
        emp_dir = self.root / "d0_retry_empty"
        emp_dir.mkdir()
        emp_target = emp_dir / "wafer.gds"
        emp_target.write_bytes(sentinel)
        emp_calls = []

        def sliver_then_empty(layout, top, c, prm, safe_reg, fl, *, clearance_margin_dbu=0, **kwargs):
            emp_calls.append(clearance_margin_dbu)
            if len(emp_calls) == 1:
                top.shapes(layout.layer(*fl)).insert(db.Polygon([p(1, 39_999), p(20, 40_019), p(19, 40_020)]))
                return 1
            raise FillError("FILL_INVALID", "No fill shapes placed.", "fill")

        with mock.patch.object(fill_engine, "_generate_fill_into_layout", side_effect=sliver_then_empty):
            with self.assertRaises(FillError) as err:
                process(src_small, emp_target, plan=small_plan, context=small_ctx)
        self.assertEqual(emp_calls, [0, 1])
        self.assertEqual(err.exception.code, "FILL_CLEARANCE")
        self.assertTrue(err.exception.details.get("retry_empty"))
        self.assertEqual(emp_target.read_bytes(), sentinel)
        self.assertEqual([f.name for f in emp_dir.iterdir()], ["wafer.gds"])


if __name__ == "__main__":
    unittest.main()
