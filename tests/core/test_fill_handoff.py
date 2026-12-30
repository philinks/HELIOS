"""Test fill wiring without relying on a particular optional implementation."""

from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch
import os
import unittest

from wafer_studio.model import ValidationError
from wafer_studio.workspace import Workspace
from test_core import chip, fixture


class FillHandoffTests(unittest.TestCase):
    def test_context_and_readback_gate(self):
        with TemporaryDirectory(dir=os.environ.get("WAFER_STUDIO_TEST_ROOT")) as directory:
            root = Path(directory)
            ws = Workspace(root / "workspace", root)
            fixture(ws.inputs / "die.gds")
            state = ws.init()
            plan = state["plan"]
            device = state["catalog"][0]
            plan["chips"] = [chip(device, rot=1)]
            plan["platform"].update(id="custom", street_x_um=20, street_y_um=30, probe_um=15,
                                    keepouts=[dict(id="away", box=[5000, 5000, 5010, 5010])],
                                    devices=[dict(raw_source=device["raw_source"],
                                                  source_sha256=device["source_sha256"],
                                                  access=[dict(kind="probe", side="N", span_um=[-10, 10])],
                                                  protect_boxes=[[-20, -10, 20, 10]])])
            body = dict(plan=plan, base_sha256=state["base_sha256"])
            # Exercise both paths. Only an enabled fill writes a second GDS.
            observed = {}
            reads = []
            layer = [125, 0]
            coverage = dict(safe_um2=120, original_um2=10, fill_um2=0)

            def process(source, target, *, plan, context):
                self.assertTrue(plan["fill"]["enabled"])
                observed.update(context)
                self.assertTrue(source.is_file())
                self.assertNotEqual(source, target)
                copyfile(source, target)
                return dict(coverage=coverage, fill_layer=layer, fill_preview=[], fill_preview_truncated=False)

            def inspect(path, *, plan, context, fill_layer):
                self.assertTrue(path.is_file())
                self.assertEqual(fill_layer, layer if plan["fill"]["enabled"] else None)
                reads.append(context)
                return dict(coverage=coverage)

            implementation = SimpleNamespace(process=process, inspect_gds=inspect, FillError=ValueError)
            self.assertFalse(plan["fill"]["enabled"])
            with patch("wafer_studio.artifacts.optional_module", return_value=implementation):
                plain = ws.action("preview", body)
                self.assertEqual(len(reads), 1)
                delivered = ws.action("export", body | {"preview_sha256": plain["preview_sha256"]})
            self.assertFalse(observed)
            self.assertEqual(delivered["coverage"], coverage)
            self.assertEqual(len(reads), 3)
            self.assertEqual(reads, [reads[0]] * 3)

            # A discrepancy between the unfilled export and the independent
            # verification must stop publication, leaving earlier files intact.
            existing = set(ws.exports.iterdir())
            inconsistent = [dict(coverage=coverage), dict(coverage=dict(original_um2=999))]
            with patch("wafer_studio.artifacts.optional_module", return_value=implementation), \
                    patch.object(implementation, "inspect_gds", side_effect=inconsistent) as check:
                with self.assertRaisesRegex(ValidationError, "Coverage") as mismatch:
                    ws.action("export", body | {"preview_sha256": plain["preview_sha256"]})
            self.assertEqual(check.call_count, 2)
            self.assertEqual(mismatch.exception.code, "READBACK_MISMATCH")
            self.assertEqual(set(ws.exports.iterdir()), existing)

            plan["fill"].update(enabled=True, layer=layer)
            with patch("wafer_studio.artifacts.optional_module", return_value=implementation):
                preview = ws.action("preview", body)
                delivery = ws.action("export", body | {"preview_sha256": preview["preview_sha256"]})
            self.assertEqual(delivery["coverage"], coverage)
            self.assertEqual(len(reads), 6)
            self.assertEqual(reads, [observed] * 6)
            boxes = observed["protected_boxes"]
            self.assertEqual(len(boxes), 7)
            self.assertTrue(any(max(abs(a - b) for a, b in zip(box, [-10, -20, 10, 20])) <= 0.000501
                                for box in boxes))
            self.assertIn([5000, 5000, 5010, 5010], boxes)
            self.assertEqual(observed["aux_layers"], [[901, 0], [902, 0]])

            implementation.inspect_gds = lambda *args, **kwargs: dict(coverage=dict(original_um2=999))
            with patch("wafer_studio.artifacts.optional_module", return_value=implementation):
                with self.assertRaisesRegex(ValidationError, "Coverage") as mismatch:
                    ws.action("preview", body)
                self.assertEqual(mismatch.exception.code, "READBACK_MISMATCH")
            with patch("wafer_studio.artifacts.optional_module", return_value=None):
                with self.assertRaises(ValidationError) as error:
                    ws.action("preview", body)
            self.assertEqual(error.exception.code, "FILL_INVALID")
