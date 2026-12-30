"""Registry, snapshot boundary, and diagnostic regressions."""

from copy import deepcopy
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from wafer_studio import extensions
from wafer_studio.extensions.protocol import MAX_ROWS, ModuleError, validate_output
from wafer_studio.extensions.registry import Registry
from wafer_studio.extensions.trusted import TRUSTED, diagnostic


def snapshot():
    return {
        "schema_version": 1,
        "wafer": {"diameter_mm": 100, "edge_exclusion_mm": 3, "gap_um": 100, "path": "/example"},
        "chips": [{"id": "chip-a", "col_id": "a", "w": 20, "h": 50, "rot": 1, "x": 2, "y": 5, "raw_source": "a.gds"},
                  {"id": "chip-b", "col_id": "a", "w": 20, "h": 30, "rot": 0, "x": 2, "y": 65},
                  {"id": "chip-c", "col_id": "b", "w": 20, "h": 50, "rot": 0, "x": 82, "y": 5}],
        "col_boxes": [{"id": key, "name": "User label", "x0": x, "x1": x + 40, "y0": -100, "y1": 100}
                      for key, x in zip(("a", "b", "c"), (-20, 60, 140))],
        "stats": {"placed": 3, "private_metadata": {"path": "example"}},
        "token": "synthetic-secret",
    }


class ModulesTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        (root / "web").mkdir()
        (root / "web" / "index.html").touch()
        (root / "pyproject.toml").touch()
        path = root / "wafer_studio" / "extensions" / "registry.json"
        path.parent.mkdir(parents=True)
        self.trusted = deepcopy(TRUSTED)
        self.registry = Registry(path, self.trusted)
        self.states = {"snapshot_geometry": True, "column_balance": True}
        self.registry.commit(self.states)
        override = patch.object(extensions, "Registry", return_value=self.registry)
        override.start()
        self.addCleanup(override.stop)

    def add(self, key, *, requires=(), api_version=1, handler=lambda _: {"rows": []}):
        self.trusted[key] = diagnostic(f"wafer_studio.extensions.example:{key}", handler,
                                       "Example", "示例", requires=requires, api_version=api_version)

    def fails_without_edit(self, code, action, module):
        before = self.registry.path.read_bytes()
        with self.assertRaises(ModuleError) as raised:
            self.registry.change(action, module)
        self.assertEqual(raised.exception.details["code"], code)
        self.assertEqual(before, self.registry.path.read_bytes())

    def test_actual_rows_and_empty_layout(self):
        result = extensions.run("column_balance", snapshot())
        self.assertTrue(result["ok"], result)
        rows = {row["key"]: row["value"] for row in result["result"]["rows"]}
        self.assertEqual(rows["column_1_count"], 2)
        self.assertEqual(rows["column_1_height"], 100)
        self.assertEqual(rows["column_2_height"], 50)
        self.assertEqual(rows["occupied_height_spread"], 50)
        self.assertEqual(rows["empty_columns"], 1)
        empty = dict(snapshot(), chips=[], col_boxes=[], stats={})
        result = extensions.run("column_balance", empty)
        self.assertIsNone(result["result"]["rows"][2]["value"])

    def test_registration_activation_and_rollback(self):
        self.add("dependent", requires=("column_balance",))
        self.add("incompatible", api_version=2)
        self.add("missing", requires=("absent",))
        self.fails_without_edit("MODULE_API_VERSION", "register", "incompatible")
        self.fails_without_edit("MODULE_DEPENDENCY_MISSING", "register", "missing")
        self.fails_without_edit("MODULE_ID_INVALID", "register", "../some_file")
        self.fails_without_edit("MODULE_UNKNOWN", "register", "unknown")
        self.fails_without_edit("MODULE_DUPLICATE", "register", "column_balance")
        self.registry.change("register", "dependent")
        self.assertEqual(extensions.run("dependent", snapshot())["error"]["code"], "MODULE_DISABLED")
        self.registry.change("enable", "dependent")
        self.fails_without_edit("MODULE_DEPENDED_ON", "disable", "column_balance")
        self.fails_without_edit("MODULE_CORE_REQUIRED", "disable", "snapshot_geometry")
        self.fails_without_edit("MODULE_STILL_ENABLED", "remove", "dependent")
        self.registry.change("disable", "dependent")
        self.registry.change("disable", "column_balance")
        self.fails_without_edit("MODULE_DEPENDENCY_DISABLED", "enable", "dependent")
        self.fails_without_edit("MODULE_DEPENDED_ON", "remove", "column_balance")
        self.registry.change("enable", "column_balance")
        self.registry.change("remove", "dependent")
        self.assertEqual(self.states, self.registry.load())

    def test_manifest_versions_cycles_and_dynamic_entries(self):
        self.add("cycle_a", requires=("cycle_b",))
        self.add("cycle_b", requires=("cycle_a",))
        self.registry.commit(dict(self.states, cycle_a=False, cycle_b=False))
        self.assertEqual(extensions.describe()["error"]["code"], "MODULE_DEPENDENCY_CYCLE")
        for version, rows, code in (
            (2, [], "REGISTRY_API_VERSION"),
            (1, [{"id": "column_balance", "enabled": True}] * 2, "MODULE_DUPLICATE"),
            (1, [{"id": "snapshot_geometry", "enabled": True, "entry": "os:system"}], "REGISTRY_INVALID"),
        ):
            self.registry.path.write_text(json.dumps(dict(api_version=version, modules=rows)), encoding="utf-8")
            self.assertEqual(extensions.describe()["error"]["code"], code)

    def test_lock_and_failed_replace_preserve_manifest(self):
        before = self.registry.path.read_bytes()
        with self.registry.editing():
            self.fails_without_edit("REGISTRY_BUSY", "disable", "column_balance")
        with patch("wafer_studio.extensions.registry.os.replace", side_effect=OSError):
            with self.assertRaises(OSError):
                self.registry.change("disable", "column_balance")
        self.assertEqual(before, self.registry.path.read_bytes())
        self.assertEqual([self.registry.path], list(self.registry.path.parent.iterdir()))

    def test_dependency_order_isolation_and_projection(self):
        calls = []
        source = snapshot()
        before = deepcopy(source)

        def dependency(value):
            calls.append("dependency")
            self.assertNotIn("token", value)
            self.assertNotIn("path", value["wafer"])
            self.assertNotIn("raw_source", value["chips"][0])
            self.assertNotIn("name", value["col_boxes"][0])
            self.assertNotIn("private_metadata", value["stats"])
            value["chips"].clear()
            return {"rows": []}

        def handler(value):
            calls.append("handler")
            self.assertEqual(len(value["chips"]), 3)
            return {"rows": []}

        self.add("dep", handler=dependency)
        self.add("sample", requires=("dep",), handler=handler)
        self.registry.commit(dict(self.states, sample=True, dep=True))
        self.assertTrue(extensions.run("sample", source)["ok"])
        self.assertEqual(calls, ["dependency", "handler"])
        self.assertEqual(before, source)

    def test_output_limits(self):
        for result, expected in (
            ({"rows": [None] * (MAX_ROWS + 1)}, "MODULE_OUTPUT_TOO_LARGE"),
            ({"rows": [dict(key="x", labels=dict(en="X", zh="示例"), value={"path": "x"}, unit=None)]},
             "MODULE_OUTPUT_INVALID"),
            ({"rows": [dict(key="x", labels=dict(en="X", zh="示例"), value=float("inf"), unit=None)]},
             "MODULE_OUTPUT_INVALID"),
        ):
            with self.assertRaises(ModuleError) as caught:
                validate_output(result)
            self.assertEqual(caught.exception.details["code"], expected)


if __name__ == "__main__":
    unittest.main()
