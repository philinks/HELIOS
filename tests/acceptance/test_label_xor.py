"""An empty text-layer XOR must not suppress label or mask changes."""

from pathlib import Path
import sys
import unittest

import klayout.db as db

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts" / "audit"))
from check_export import source_region, tree_signature  # noqa: E402


class LabelAudit(unittest.TestCase):
    def test_nested_text_and_mask_on_same_layer(self):
        layout = db.Layout()
        index = layout.layer(10, 0)
        cell = layout.create_cell("DIE")
        cell.shapes(index).insert(db.Text("A", db.Trans(2004, 6000)))
        parent = layout.create_cell("WRAPPED")
        pose = db.Trans(-2400600, -1350950)
        parent.insert(db.CellInstArray(cell.cell_index(), pose))
        expected = source_region(cell, index).transformed(pose)
        self.assertTrue((expected ^ source_region(parent, index)).is_empty())
        before = tree_signature(parent, 1.0, {})
        cell.shapes(index).clear()
        cell.shapes(index).insert(db.Text("B", db.Trans(2004, 6000)))
        self.assertNotEqual(before, tree_signature(parent, 1.0, {}))
        cell.shapes(index).insert(db.Box(0, 0, 3, 4))
        self.assertEqual((expected ^ source_region(parent, index)).area(), 12)
