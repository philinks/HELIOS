"""Balanced Mix is deterministic, keeps source identities, and preserves legacy modes."""

from collections import Counter
from pathlib import Path
from tempfile import TemporaryDirectory
import os
import unittest

from wafer_studio.__main__ import parser
from wafer_studio.artifacts import load_json, verify_export
from wafer_studio.workspace import Workspace
from test_core import fixture


class BalancedTests(unittest.TestCase):
    def test_balanced_geometry_and_source_counts(self):
        with TemporaryDirectory(prefix="mixed dies ", dir=os.environ.get("WAFER_STUDIO_TEST_ROOT")) as directory:
            root = Path(directory)
            ws = Workspace(root / "workspace", root)
            same = fixture(ws.inputs / "one" / "test.gds", width=1_800_000, height=600_000)
            ws.import_files([("two/test.gds", same)])
            fixture(ws.inputs / "three" / "test.gds", width=1_850_000, height=620_000)
            state = ws.init()
            source_keys = {(d["raw_source"], d["source_sha256"]) for d in state["catalog"]}
            self.assertEqual(len(source_keys), 3)
            self.assertEqual(len({sha for _, sha in source_keys}), 2)
            plan = state["plan"]
            plan["wafer"].update(diameter_mm=8, edge_exclusion_mm=0.2, gap_um=60)
            plan["platform"].update(id="custom", allowed_rots=[0], street_x_um=80, street_y_um=80,
                                    keepouts=[dict(id="K", box=[-350, -200, 350, 200])])
            plan["fill"]["measure_layers"] = []
            base = state["base_sha256"]
            profiles = {}
            for strategy in ("family_center", "wide_center"):
                descriptor = dict(plan=plan | {"strategy": strategy}, base_sha256=base)
                once = ws.action("arrange", descriptor | {"mode": "once"})
                full = ws.action("arrange", descriptor | {"mode": "fill"})
                balanced = ws.action("arrange", descriptor | {"mode": "balanced"})
                self.assertEqual(once["stats"]["placed"], 3)
                self.assertGreater(full["stats"]["placed"], once["stats"]["placed"])
                self.assertEqual(full["issues"], [])
                self.assertEqual(balanced["issues"], [])
                self.assertEqual(ws.action("arrange", descriptor | {"mode": "balanced"}), balanced)
                self.assertEqual(ws.init()["plan"]["chips"], [])
                counts = Counter((d["raw_source"], d["source_sha256"]) for d in balanced["plan"]["chips"])
                self.assertEqual(set(counts), source_keys)
                self.assertLessEqual(max(counts.values()) - min(counts.values()), 2)
                self.assertGreater(min(counts.values()), 1)
                self.assertTrue(all(d["rot"] == 0 for d in balanced["plan"]["chips"]))
                preview = ws.action("preview", dict(plan=balanced["plan"], base_sha256=base))
                result = ws.action("export", dict(plan=balanced["plan"], base_sha256=base,
                                                   preview_sha256=preview["preview_sha256"]))
                location = ws.exports / result["artifacts"][-1]["url"].split("/")[-2] / "manifest.json"
                self.assertEqual(verify_export(location)["instances"], sum(counts.values()))
                written = Counter((r["raw_source"], r["source_sha256"]) for r in load_json(location)["placements"])
                profiles[strategy] = written
                self.assertEqual(written, counts)
            self.assertEqual(len(profiles), 2)

    def test_demo_cli_preserves_default_mode(self):
        args = parser()
        self.assertEqual(args.parse_args(["demo", "--out", "tmp"]).mode, "fill")
        self.assertEqual(args.parse_args(["demo", "--out", "tmp", "--mode", "balanced"]).mode, "balanced")
