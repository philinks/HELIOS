"""Independent geometry and CLI tests for explicit straight GDS port extensions."""

from hashlib import sha256
from itertools import product
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import klayout.db as db

from wafer_studio.extend.__main__ import ExtensionError, extend


def destination(directory, odd=False, tapered=False):
    layout = db.Layout()
    layout.dbu = 0.001
    core = layout.create_cell("SYNTHETIC_DEVICE")
    sub = layout.create_cell("ROUTING_CELL")
    w = 200_000 + odd
    layer = layout.layer(1, 3)
    for y in (-12000, 12000):
        sub.shapes(layer).insert(db.Box(0, y - 250, w, y + 250))
    if tapered:
        sub.shapes(layer).clear()
        sub.shapes(layer).insert(db.Polygon([db.Point(0, -12250), db.Point(0, -11750),
                                            db.Point(w, 250), db.Point(w, -250)]))
        sub.shapes(layer).insert(db.Box(0, 11750, w, 12250))
    tag = db.Text("SYNTHETIC", db.Trans(0, False, 50_000, 20_000))
    label = sub.shapes(layout.layer(7, 2)).insert(tag)
    label.set_property(12, "Text property")
    sub.shapes(layout.layer(8, 1)).insert(db.Box(1234, -20000, 1236, 20000))
    core.insert(db.CellInstArray(sub.cell_index(), db.Trans(0, False, 321, 457)))
    core.set_property(8, "Top property")
    input_path = directory / "synth input.gds"
    options = db.SaveLayoutOptions()
    options.gds2_write_timestamps = False
    options.gds2_write_cell_properties = True
    layout.write(str(input_path), options)
    return input_path


def declarations():
    return [dict(side=side, layer=1, datatype=3, y_um=y, width_um=0.5)
            for side, y in product(("left", "right"), (-12, 12))]


class ExtensionTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory(prefix="extend 中文 ", dir=os.environ.get("WAFER_STUDIO_TEST_ROOT"))
        self.addCleanup(tmp.cleanup)
        self.directory = Path(tmp.name)
        self.input = destination(self.directory)
        self.ports = self.directory / "ports.json"
        self.target = self.directory / "derived.gds"
        self.write(declarations())

    def write(self, rows):
        self.ports.write_text(json.dumps({"ports": rows}), encoding="utf-8")

    def run_extend(self, target="240"):
        return extend(self.input, self.target, self.ports, target)

    def failure(self, code, target="240"):
        with self.assertRaises(ExtensionError) as error:
            self.run_extend(target)
        self.assertEqual(error.exception.code, code)
        self.assertFalse(self.target.exists())

    def test_cli_centre_and_independent_xor(self):
        before = self.input.read_bytes()
        invoked = subprocess.run([sys.executable, "-B", "-m", "wafer_studio.extend",
                                  "--input", str(self.input), "--output", str(self.target),
                                  "--ports", str(self.ports), "--target-width-um", "240"],
                                 capture_output=True, check=True)
        report = json.loads(invoked.stdout)
        self.assertEqual(invoked.stderr, b"")
        self.assertTrue(report["readback_verified"])
        self.assertEqual(report["source_sha256"], sha256(before).hexdigest())
        self.assertNotIn(str(self.directory).encode(), invoked.stdout)
        self.assertEqual(self.input.read_bytes(), before)
        self.assertEqual(report["per_side_extension_um"], 20)
        self.assertEqual(report["added_boxes"], 4)

        original, output = db.Layout(), db.Layout()
        original.read(str(self.input))
        output.read(str(self.target))
        top = output.top_cell()
        self.assertEqual(top.bbox(), db.Box(-120000, -20000, 120000, 20000))
        ref, = top.each_inst()
        self.assertEqual(ref.cell.name, original.top_cell().name)
        self.assertEqual(ref.cell.property(8), "Top property")
        for pair in [(1, 3), (8, 1)]:
            src = db.Region(original.top_cell().begin_shapes_rec(original.find_layer(*pair)))
            copied = db.Region(ref.cell.begin_shapes_rec(output.find_layer(*pair)))
            self.assertTrue((src ^ copied).is_empty())
        layer = output.find_layer(1, 3)
        derived = [shape.box for shape in top.shapes(layer).each()]
        expected = [db.Box(x0, y - 250, x1, y + 250)
                    for (x0, x1), y in product(((-120000, -100000), (100000, 120000)), (-12000, 12000))]
        self.assertEqual(sorted(map(str, derived)), sorted(map(str, expected)))
        text = ref.cell.begin_shapes_rec(output.find_layer(7, 2)).shape()
        self.assertEqual(text.text.string, "SYNTHETIC")
        self.assertEqual(text.property(12), "Text property")

    def test_odd_grid_uses_half_dbu_without_rounding(self):
        destination(self.directory, odd=True)
        result = self.run_extend("240.001")
        self.assertEqual(result["input_width_um"], 200.001)
        self.assertEqual(result["output_dbu_um"], 0.0005)
        output = db.Layout()
        output.read(str(self.target))
        self.assertEqual(output.top_cell().bbox(), db.Box(-240001, -40000, 240001, 40000))

    def test_layer_and_boundaries(self):
        rows = declarations()
        rows[0]["datatype"] = 4
        self.write(rows)
        self.failure("WRONG_LAYER")
        rows = declarations()
        rows[0]["y_um"] = -12.75
        self.write(rows)
        self.failure("PORT_NOT_CONNECTED")
        rows[0]["y_um"] = -12
        rows[0]["width_um"] = 0.25
        self.write(rows)
        self.failure("PORT_NOT_CONNECTED")
        rows[0]["width_um"] = 0.501
        self.write(rows)
        self.failure("OFF_GRID")
        rows[0]["width_um"] = 0.5
        rows.append(rows[0])
        self.write(rows)
        self.failure("PORT_OVERLAP")

    def test_tapered_at_face_has_no_full_inward_strip(self):
        destination(self.directory, tapered=True)
        rows = declarations()
        rows[2]["y_um"] = 0
        self.write(rows)
        self.failure("PORT_NOT_CONNECTED")

    def test_empty_and_one_sided_ports_and_target(self):
        self.write([])
        self.failure("INVALID_PORTS")
        self.write(declarations()[:2])
        self.failure("MISSING_SIDE")
        self.write(declarations())
        for invalid, code in [("199", "TARGET_TOO_SMALL"), ("200", "TARGET_TOO_SMALL"),
                              ("240.0001", "OFF_GRID"), ("NaN", "INVALID_NUMBER"),
                              ("Infinity", "INVALID_NUMBER")]:
            self.failure(code, invalid)

    def test_invalid_arguments_do_not_echo_paths(self):
        result = subprocess.run([sys.executable, "-B", "-m", "wafer_studio.extend",
                                 "--input", str(self.input), "--extra", str(self.directory)],
                                capture_output=True)
        self.assertEqual(result.returncode, 2)
        self.assertEqual(result.stderr, b"")
        self.assertEqual(json.loads(result.stdout)["code"], "INVALID_ARGUMENTS")
        self.assertNotIn(str(self.directory).encode(), result.stdout)

    def test_non_overwriting_and_race(self):
        self.target.write_bytes(b"existing")
        with self.assertRaisesRegex(ExtensionError, "already exists"):
            self.run_extend()
        self.assertEqual(self.target.read_bytes(), b"existing")
        self.target.unlink()
        def contender(_, path):
            path.write_bytes(b"concurrent")
            raise FileExistsError
        with patch("wafer_studio.extend.__main__.os.link", side_effect=contender):
            with self.assertRaisesRegex(ExtensionError, "appeared"):
                self.run_extend()
        self.assertEqual(self.target.read_bytes(), b"concurrent")
        before = self.input.read_bytes()
        with self.assertRaisesRegex(ExtensionError, "already exists"):
            extend(self.input, self.input, self.ports, "240")
        self.assertEqual(self.input.read_bytes(), before)
