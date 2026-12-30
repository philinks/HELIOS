"""Verify clipped and deliberately misplaced fill fragments without the generator."""

from pathlib import Path
import sys
import unittest

import klayout.db as db

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts" / "audit"))
from check_export import AuditError, verify_fill_pattern  # noqa: E402


class ClippedRows(unittest.TestCase):
    def test_asymmetrically_clipped_and_off_grid_fragments(self):
        for pattern, good, bad in (
            ("horizontal", db.Box(0, 18500, 5000, 19200), db.Box(0, 17800, 5000, 19900)),
            ("vertical", db.Box(600, 100, 1700, 700), db.Box(0, 100, 2100, 700)),
            ("diagonal", db.Box(0, 500, 200, 1800), db.Box(0, 3000, 200, 3100)),
            ("staggered", db.Box(16000, 18000, 20500, 18900), db.Box(0, 19000, 4000, 20000)),
        ):
            with self.subTest(pattern=pattern):
                layout = db.Layout()
                layout.dbu = 0.001
                cell = layout.create_cell("FILL")
                layer = layout.layer(60, 0)
                config = dict(pattern=pattern, pitch_um=20, width_um=4, dash_um=40, duty=0.5)
                cell.shapes(layer).insert(good)
                verify_fill_pattern(layout, cell, layer, config)
                cell.shapes(layer).insert(bad)
                with self.assertRaises(AuditError):
                    verify_fill_pattern(layout, cell, layer, config)
