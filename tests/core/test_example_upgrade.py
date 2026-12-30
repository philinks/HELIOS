"""Released example identity, safe installation and cross-version workspace regressions."""

from hashlib import sha256
import json
import os
import subprocess
from os import environ, fsync
from pathlib import Path
from shutil import copytree
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from test_core import chip, fixture
from wafer_studio import __version__
from wafer_studio import workspace
from wafer_studio.artifacts import ARTIFACTS, load_json, verify_export, write_json
from wafer_studio.example_history import EXAMPLE_HISTORY
from wafer_studio.model import ConflictError, ValidationError
from wafer_studio.platforms import device_spec
from wafer_studio.presets import PresetLibrary

ASSETS = Path(__file__).resolve().parents[2]
LEGACY = environ.get("HELIOS_UPGRADE_FIXTURES")
SOURCE_FIELDS = ("allowed_rots", "access", "protect_boxes")


def files(root):
    return {path.relative_to(root).as_posix(): sha256(path.read_bytes()).hexdigest()
            for path in root.rglob("*") if path.is_file()}


def rows_by_path(rows):
    return {row["raw_source"]: row for row in rows}


def installation(assets, family=""):
    return {row["raw_source"]: row["source_sha256"]
            for row in load_json(assets / "examples" / family / "catalog.json")["devices"]}


@unittest.skipUnless(os.name == "nt", "start.cmd is a Windows launcher")
class ExampleLauncherTests(unittest.TestCase):
    def test_launcher_propagates_service_exit_code(self):
        # A test module in an isolated venv keeps this check off the desktop
        # and makes the child exit code independent of any particular error.
        import venv

        with TemporaryDirectory(prefix="helios launcher ") as folder:
            root = Path(folder)
            (root / "start.cmd").write_bytes((ASSETS / "start.cmd").read_bytes())
            env = root / ".venv"
            venv.EnvBuilder(with_pip=False).create(env)
            module = env / "Lib" / "site-packages" / "wafer_studio"
            module.mkdir()
            (module / "__init__.py").write_text("", encoding="utf-8")
            (module / "__main__.py").write_text(
                "import json, os, sys\nprint(json.dumps(sys.argv[1:]))\n"
                "sys.exit(int(os.environ['HELIOS_TEST_STATUS']))\n", encoding="utf-8"
            )
            variants = [
                ([], ["serve", "--workspace", str(root / "workspace")]),
                (["--demo"], ["serve", "--workspace", str(root / "demo workspace"), "--demo"]),
                (["--workspace", "test folder", "--no-browser"],
                 ["serve", "--workspace", "test folder", "--no-browser"]),
            ]
            for args, expected in variants:
                for code in (0, 37):
                    with self.subTest(args=args, code=code):
                        process = subprocess.run(
                            [environ["COMSPEC"], "/d", "/c", "start.cmd", *args],
                            cwd=root, env=dict(environ, HELIOS_TEST_STATUS=str(code)),
                            capture_output=True, timeout=30, creationflags=subprocess.CREATE_NO_WINDOW,
                        )
                        self.assertEqual(json.loads(process.stdout), expected, process.stderr)
                        self.assertEqual(process.returncode, code, process.stderr)


class ExampleCompatibilityTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(dir=environ.get("WAFER_STUDIO_TEST_ROOT"))
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.assets = self.root / "assets"
        self.ws = workspace.Workspace(self.root / "work", self.assets)
        self.raw = "Old/test-die.gds"
        self.other = "Twin/test-die.gds"
        self.old = fixture(self.root / "old.gds")
        self.old_sha = sha256(self.old).hexdigest()
        current = self.assets / "examples" / "gds"
        self.new = fixture(current / self.raw, width=2100001)
        self.other_bytes = fixture(current / self.other, width=2100003)
        self.allow = dict(allowed_rots=[0, 2], protect_boxes=[[-10, -20, 10, 20]],
                          access=[dict(side="E", kind="optical", span_um=[-25, 25])])
        self.historic = dict(name="Original die", **self.allow)
        self.current_rows = [
            dict(raw_source=self.other, source_sha256=sha256(self.other_bytes).hexdigest(), name="Current twin"),
            dict(raw_source=self.raw, source_sha256=sha256(self.new).hexdigest(), name="Current die",
                 allowed_rots=[1, 3], protect_boxes=[[1, 2, 3, 4]]),
        ]
        self.catalog_path = self.assets / "examples" / "catalog.json"
        write_json(self.catalog_path, dict(devices=self.current_rows))
        history = patch.dict(EXAMPLE_HISTORY, {(self.raw, self.old_sha): self.historic})
        history.start()
        self.addCleanup(history.stop)

    def test_catalog_joins_both_keys_and_frozen_plan_overrides_catalog(self):
        self.ws.import_files([(self.raw, self.old), (self.other, self.old)])
        state = self.ws.init()
        catalog = rows_by_path(state["catalog"])
        self.assertEqual(catalog[self.raw]["name"], "Original die")
        for field in SOURCE_FIELDS:
            self.assertEqual(catalog[self.raw][field], self.allow[field])
        self.assertEqual(catalog[self.other]["name"], "test-die")
        self.assertEqual(catalog[self.other]["protect_boxes"], [])
        plan = state["plan"]
        plan["chips"] = [chip(catalog[self.raw], rot=2)]
        custom = dict(device_spec(catalog[self.raw]), allowed_rots=[2], protect_boxes=[[-201, -21, 201, 21]])
        plan["platform"]["devices"] = [custom]
        request = dict(plan=plan, base_sha256=state["base_sha256"])
        saved = self.ws.action("save", request)
        self.assertEqual(saved["plan"]["platform"]["devices"], [custom])
        preview = self.ws.action("preview", dict(plan=saved["plan"], base_sha256=saved["base_sha256"]))
        self.assertEqual(preview["plan"]["platform"]["devices"], [custom])
        self.assertEqual(preview["plan"]["chips"][0]["rot"], 2)

    def test_current_catalog_cannot_shadow_metadata_for_identical_historical_bytes(self):
        self.ws.import_files([(self.raw, self.old)])
        (self.assets / "examples/gds" / self.raw).write_bytes(self.old)
        shadow = self.current_rows[1] | {"source_sha256": self.old_sha, "name": "Other name"}
        write_json(self.catalog_path, dict(devices=[self.current_rows[0], shadow]))
        self.ws.demo_inputs()
        row = rows_by_path(self.ws.init()["catalog"])[self.raw]
        self.assertEqual(row["name"], self.historic["name"])
        self.assertEqual(row["allowed_rots"], self.historic["allowed_rots"])
        self.assertEqual(row["protect_boxes"], self.historic["protect_boxes"])

    def test_changed_or_missing_source_never_freezes_current_metadata_for_old_chip(self):
        self.ws.import_files([(self.raw, self.new)])
        state = self.ws.init()
        plan = state["plan"]
        plan["chips"] = [chip(dict(raw_source=self.raw, source_sha256=self.old_sha), rot=2)]
        request = dict(plan=plan, base_sha256=state["base_sha256"])
        for expected in ("SOURCE_CHANGED", "SOURCE_MISSING"):
            with self.subTest(expected=expected):
                reply = self.ws.action("check", request)
                self.assertIn(expected, [issue["code"] for issue in reply["issues"]])
                self.assertEqual(reply["plan"]["platform"]["devices"], [])
                self.assertEqual(reply["plan"]["chips"], plan["chips"])
                for action in ("preview", "arrange"):
                    with self.assertRaises(ValidationError) as rejected:
                        self.ws.action(action, request | {"mode": "once"})
                    self.assertEqual(rejected.exception.code, expected)
                if expected == "SOURCE_CHANGED":
                    (self.ws.inputs / self.raw).unlink()
        (self.ws.inputs / self.raw).write_bytes(self.old)
        preview = self.ws.action("preview", request)
        self.assertEqual(preview["plan"]["platform"]["devices"][0]["protect_boxes"], self.allow["protect_boxes"])

    def test_install_uses_current_only_and_conflict_preflights_whole_batch(self):
        self.ws.import_files([(self.raw, self.old)])
        before = files(self.ws.inputs)
        with self.assertRaises(ConflictError) as rejected:
            self.ws.demo_inputs()
        self.assertEqual(rejected.exception.code, "SOURCE_CHANGED")
        self.assertIn("separate new workspace", rejected.exception.hint)
        self.assertEqual(files(self.ws.inputs), before)
        self.assertFalse((self.ws.inputs / "Twin").exists())

        new = workspace.Workspace(self.root / "new", self.assets)
        new.demo_inputs()
        self.assertEqual(files(new.inputs), installation(self.assets))
        self.assertEqual(len(new.example_rows()), 2)
        self.assertNotIn(self.old_sha, files(new.inputs).values())
        self.assertEqual(rows_by_path(new.init()["catalog"])[self.raw]["name"], "Current die")
        new.demo_inputs()
        self.assertEqual(files(new.inputs), installation(self.assets))

    def test_missing_tampered_and_duplicate_current_installation_rolls_back(self):
        current = self.assets / "examples/gds" / self.raw
        current.unlink()
        for change in ("missing", "tampered", "duplicate"):
            with self.subTest(change=change):
                if change == "tampered":
                    current.write_bytes(self.old)
                elif change == "duplicate":
                    current.write_bytes(self.new)
                    write_json(self.catalog_path, dict(devices=[*self.current_rows, self.current_rows[1]]))
                with self.assertRaises(ValidationError) as rejected:
                    self.ws.demo_inputs()
                self.assertEqual(rejected.exception.field, "examples")
                self.assertTrue(rejected.exception.hint)
                self.assertEqual(list(self.ws.inputs.iterdir()), [])

    def test_import_write_failure_removes_files_and_created_directories(self):
        calls = 0

        def fail_second(fd):
            nonlocal calls
            calls += 1
            if calls == 2:
                raise OSError("simulated write failure")
            fsync(fd)

        with patch.object(workspace.os, "fsync", side_effect=fail_second):
            with self.assertRaises(ValidationError) as rejected:
                self.ws.demo_inputs()
        self.assertEqual(rejected.exception.code, "SERVER_ERROR")
        self.assertTrue(rejected.exception.hint)
        self.assertEqual(list(self.ws.inputs.iterdir()), [])
        self.ws.demo_inputs()
        self.assertEqual(files(self.ws.inputs), installation(self.assets))


@unittest.skipUnless(LEGACY, "Set HELIOS_UPGRADE_FIXTURES to the isolated public 0.2.0 fixture root.")
class ReleasedExampleCompatibilityTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(dir=environ.get("WAFER_STUDIO_TEST_ROOT"))
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.area = Path(LEGACY)
        self.assets = Path(environ.get("HELIOS_UPGRADE_ASSETS", ASSETS))
        self.old_assets = self.area / "legacy-engine"
        self.fixtures = self.area / "legacy-workspaces"
        self.metadata = load_json(self.fixtures / "fixture.json")
        self.source_rows = load_json(self.old_assets / "examples/catalog.json")["devices"]
        self.old_rows = rows_by_path(self.source_rows)
        self.active = workspace.Workspace(copytree(self.fixtures / "home", self.root / "home"), self.assets)
        self.presets = PresetLibrary(self.active)
        self.two_bins = ("SOI/test-die.gds", "SiN/test-die.gds")

    def assert_original(self, catalog, raw, record):
        row = catalog[raw]
        self.assertEqual(row["source_sha256"], record["source_sha256"])
        for field in ("name", "name_en", "name_zh"):
            self.assertEqual(row[field], record[field])
        expected = device_spec(record)
        for field in SOURCE_FIELDS:
            self.assertEqual(row[field], expected[field])

    def test_history_contains_only_exact_runtime_metadata_from_all_released_catalogs(self):
        identities = set()
        for family in ("", "silicon", "mpw"):
            release = self.old_assets / "examples" / family
            for row in load_json(release / "catalog.json")["devices"]:
                raw, key = row["raw_source"], row["source_sha256"]
                self.assertEqual(sha256((release / "gds" / raw).read_bytes()).hexdigest(), key)
                self.assertNotIn((raw, key), identities)
                identities.add((raw, key))
                historical = EXAMPLE_HISTORY[raw, key]
                spec = device_spec(historical | {"raw_source": raw, "source_sha256": key})
                self.assertEqual(spec, device_spec(row))
                for label in ("name", "name_en", "name_zh"):
                    self.assertEqual(historical[label], row[label])
                self.assertLessEqual(historical.keys(), {"name", "name_en", "name_zh", *SOURCE_FIELDS})
        self.assertEqual(len(identities), 26)
        self.assertEqual(identities, EXAMPLE_HISTORY.keys())

    def test_old_unbound_names_rotations_protection_and_mixed_new_devices(self):
        unbound = workspace.Workspace(copytree(self.fixtures / "unbound", self.root / "unbound"), self.assets)
        before = files(unbound.inputs)
        state = unbound.init()
        catalog = rows_by_path(state["catalog"])
        for raw in self.two_bins:
            self.assert_original(catalog, raw, self.old_rows[raw])
        self.assertNotEqual(catalog[self.two_bins[0]]["source_sha256"], catalog[self.two_bins[1]]["source_sha256"])
        self.assertEqual(catalog[self.two_bins[0]]["allowed_rots"], [0, 2])
        self.assertEqual(len(catalog[self.two_bins[0]]["protect_boxes"]), 7)
        self.assertEqual(files(unbound.inputs), before)

        new_raw = "SiO2/mach-zehnder.gds"
        new = (self.assets / "examples/gds" / new_raw).read_bytes()
        unbound.import_files([(new_raw, new), ("Alias/test-die.gds", (unbound.inputs / self.two_bins[0]).read_bytes())])
        state = unbound.init()
        catalog = rows_by_path(state["catalog"])
        self.assert_original(catalog, self.two_bins[0], self.old_rows[self.two_bins[0]])
        self.assertEqual(catalog["Alias/test-die.gds"]["protect_boxes"], [])
        self.assertEqual(catalog[new_raw]["source_sha256"], installation(self.assets)[new_raw])
        plan = state["plan"]
        plan["chips"] = [chip(catalog[raw], xy=(0, y), rot=rotation, identifier=name)
                         for raw, y, rotation, name in ((self.two_bins[0], -12000, 2, "old"), (new_raw, 12000, 0, "new"))]
        preview = unbound.action("preview", dict(plan=plan, base_sha256=state["base_sha256"]))
        self.assertEqual(preview["stats"]["placed"], 2)
        devices = rows_by_path(preview["plan"]["platform"]["devices"])
        self.assertEqual(devices[self.two_bins[0]], device_spec(self.old_rows[self.two_bins[0]]))

    def test_old_presets_and_saved_export_reopen_restore_and_export_again(self):
        old_preset = self.active.root / "presets/mpw-lab"
        before = files(old_preset)
        old = self.presets.workspace("mpw-lab", create=True)
        catalog = rows_by_path(old.init()["catalog"])
        for row in load_json(self.old_assets / "examples/mpw/catalog.json")["devices"]:
            self.assert_original(catalog, row["raw_source"], row)
        self.assertEqual(files(old_preset), before)
        self.assertEqual(self.presets.saved()[0]["key"], "saved-01")
        old_bundle = self.active.root.parent / self.metadata["bundle"]
        self.assertTrue(verify_export(old_bundle / "manifest.json")["ok"])
        original = files(old_bundle)
        saved = self.presets.workspace("saved-01")
        saved_state = saved.init()
        stored = saved.plan_path.read_bytes()
        self.assertEqual(saved_state["plan"]["chips"][0]["rot"], 2)
        self.assertEqual(load_json(old_bundle / "manifest.json")["engine_version"], "0.2.0")

        restored = workspace.Workspace(self.root / "restored", self.assets)
        restored.import_files([(raw, (saved.inputs / raw).read_bytes()) for raw in sorted(files(saved.inputs))])
        restored.save_draft(load_json(old_bundle / "layout.wafer.json"), restored.init()["base_sha256"], {})
        self.assertEqual(restored.plan_path.read_bytes(), stored)
        for ws in (saved, restored):
            with ws.locked():
                state = ws.init()
                request = dict(plan=state["plan"], base_sha256=state["base_sha256"])
                preview = ws.action("preview", request)
                self.assertEqual(preview["plan"], state["plan"])
                self.assertEqual((preview["stats"]["placed"], preview["stats"]["unplaced"]), (2, 1))
                ws.action("export", request | {"preview_sha256": preview["preview_sha256"]})
                export_id = next(iter(ws.deliveries))
                new_bundle = ws.exports / export_id
                self.assertTrue(verify_export(new_bundle / "manifest.json")["ok"])
                self.assertEqual(load_json(new_bundle / "manifest.json")["engine_version"], __version__)
                self.assertEqual((new_bundle / "layout.wafer.json").read_bytes(), stored)
                self.assertEqual((new_bundle / "wafer.gds").read_bytes(), (old_bundle / "wafer.gds").read_bytes())
                with ws.checked_artifact(export_id, "wafer.gds") as (_, stream, _):
                    self.assertEqual(stream.read(), (new_bundle / "wafer.gds").read_bytes())
                raw = ws.inputs / self.two_bins[0]
                contents = raw.read_bytes()
                for changed in (b"damaged original", None):
                    if changed is None:
                        raw.unlink()
                    else:
                        raw.write_bytes(changed)
                    with self.assertRaises(ValidationError) as blocked:
                        with ws.checked_artifact(export_id, "manifest.json"):
                            self.fail("The delivery was visible without its exact live source.")
                    self.assertEqual(blocked.exception.code, "SOURCE_CHANGED" if changed else "SOURCE_MISSING")
                    self.assertTrue(verify_export(new_bundle / "manifest.json")["ok"])
                raw.write_bytes(contents)
                self.assertEqual(files(ws.inputs), files(self.fixtures / self.metadata["saved"] / "inputs"))
        self.assertEqual(saved.plan_path.read_bytes(), stored)
        self.assertEqual(files(old_bundle), original)
        self.assertEqual(set(original), set(ARTIFACTS))

    def test_new_examples_and_new_preset_do_not_copy_legacy_gds(self):
        fresh = workspace.Workspace(self.root / "fresh", self.assets)
        fresh.demo_inputs()
        fresh.demo_inputs(silicon=True)
        self.assertEqual(files(fresh.inputs), installation(self.assets) | installation(self.assets, "silicon"))
        circle = self.presets.workspace("circle", create=True)
        self.assertEqual(files(circle.inputs), installation(self.assets) | {
            p.name: sha256(p.read_bytes()).hexdigest() for p in (self.assets / "examples/showcase").glob("*.gds")
        })
        new_home = workspace.Workspace(self.root / "new-home", self.assets)
        new_preset = PresetLibrary(new_home).workspace("mpw-lab", create=True)
        self.assertEqual(files(new_preset.inputs), installation(self.assets, "mpw"))

    def test_failed_new_preset_does_not_publish_partial_seed(self):
        external = self.root / "incomplete-assets"
        copytree(self.assets / "examples", external / "examples")
        path = external / "examples/mpw/gds/MPW/mzi.gds"
        original = path.read_bytes()
        path.write_bytes(b"bad example")
        home = workspace.Workspace(self.root / "new-home", external)
        library = PresetLibrary(home)
        with self.assertRaises(ValidationError) as rejected:
            library.workspace("mpw-lab", create=True)
        self.assertTrue(rejected.exception.hint)
        self.assertEqual(list((home.root / "presets").iterdir()), [])
        path.write_bytes(original)
        self.assertEqual(files(library.workspace("mpw-lab", create=True).inputs), installation(self.assets, "mpw"))
