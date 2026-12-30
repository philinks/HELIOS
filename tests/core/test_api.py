"""Exercise the real loopback API, conflict codes and optional extension boundary."""

from contextlib import contextmanager
from copy import deepcopy
from http.client import HTTPConnection, IncompleteRead
from pathlib import Path
import shutil
from tempfile import TemporaryDirectory
from threading import Thread
from types import SimpleNamespace
from unittest.mock import patch
import json
import os
import unittest

from wafer_studio.artifacts import ARTIFACTS, verify_export
from wafer_studio.server import Handler, Server
from wafer_studio import workspace
from wafer_studio.workspace import Workspace
from test_core import fixture


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory(prefix="http smoke ", dir=os.environ.get("WAFER_STUDIO_TEST_ROOT"))
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        assets = self.root / "assets"
        (assets / "web").mkdir(parents=True)
        (assets / "web" / "index.html").write_text("<!doctype html><title>Fixture</title>", encoding="utf-8")
        self.ws = Workspace(self.root / "workspace", assets)
        self.server = Server(self.ws)
        self.thread = Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.thread.join, 3)
        self.addCleanup(self.server.shutdown)
        status, self.state = self.call("GET", "/api/init")
        self.assertEqual(status, 200)

    def call(self, method, path, payload=None, headers=None):
        conn = HTTPConnection("127.0.0.1", self.server.server_port, timeout=30)
        try:
            headers = dict(headers or {})
            if isinstance(payload, dict):
                payload = json.dumps(payload).encode("utf-8")
                headers["Content-Type"] = "application/json"
            conn.request(method, path, payload, headers)
            result = conn.getresponse()
            data = result.read()
            return result.status, json.loads(data) if result.getheader("Content-Type").startswith(
                "application/json"
            ) else data
        finally:
            conn.close()

    @property
    def authorized(self):
        return {"X-Wafer-Token": self.state["token"], "Origin": self.server.origin}

    def export_fixture(self, *, preset="", width=1000001):
        ws = self.server.presets.workspace(preset, create=True)
        (ws.inputs / "fixture.gds").write_bytes(fixture(self.root / "fixture.gds", width=width))
        query = f"?preset={preset}" if preset else ""
        status, state = self.call("GET", "/api/init" + query)
        self.assertEqual(status, 200, state)
        body = dict(plan=state["plan"], base_sha256=state["base_sha256"])
        status, arranged = self.call("POST", "/api/plan/arrange" + query, body | {"mode": "once"}, self.authorized)
        self.assertEqual(status, 200, arranged)
        body["plan"] = arranged["plan"]
        status, preview = self.call("POST", "/api/plan/preview" + query, body, self.authorized)
        self.assertEqual(status, 200, preview)
        body["preview_sha256"] = preview["preview_sha256"]
        status, result = self.call("POST", "/api/plan/export" + query, body, self.authorized)
        self.assertEqual(status, 200, result)
        key = result["artifacts"][0]["url"].split("/")[3]
        return key, ws.exports / key

    def desktop_for_test(self):
        from desktop.windows import DesktopServer
        self.server.downloads = {}
        self.server.desktop_action = DesktopServer.desktop_action.__get__(self.server)

    def file_action(self, key, *, action="download", name="wafer.gds", query=""):
        data = dict(action=action, name=name, export_id=key)
        return self.call("POST", "/api/desktop/artifact" + query, data, self.authorized)

    def assert_error(self, response, code, status=422):
        actual, error = response
        self.assertEqual((actual, error["code"]), (status, code), error)
        self.assertTrue(error["field"], error)
        self.assertTrue(error["hint"], error)
        self.assertIsInstance(error["issues"], list)
        return error

    def test_desktop_delivery(self):
        endpoint = "/api/desktop/artifact"
        # Preserve the bodyless behavior for early routing and authentication errors.
        status, error = self.call("POST", endpoint, headers=self.authorized)
        self.assertEqual((status, error["code"]), (404, "NOT_FOUND"))
        self.desktop_for_test()
        status, error = self.call("POST", endpoint)
        self.assertEqual((status, error["code"]), (403, "TOKEN_INVALID"))
        downloads = self.root / "Downloads"
        downloads.mkdir()
        old = downloads / "wafer.gds"
        old.write_bytes(b"existing layout")
        key, export = self.export_fixture()
        source = export / "wafer.gds"

        with patch("desktop.windows.downloads_directory", return_value=downloads), \
                patch("desktop.windows.reveal_file") as reveal:
            self.assert_error(self.file_action(key, action="show_download"), "STALE_ARTIFACT")
            self.assert_error(self.file_action(key, name="../plan.json"), "STALE_ARTIFACT")
            self.assert_error(self.file_action("wrong"), "STALE_ARTIFACT")
            self.assertEqual(self.file_action(key, action="show_export")[0], 200)
            reveal.assert_called_once_with(source)
            self.assertEqual(self.file_action(key)[0], 200)
            self.assertEqual(old.read_bytes(), b"existing layout")
            self.assertEqual((downloads / "wafer (1).gds").read_bytes(), source.read_bytes())
            status, result = self.file_action(key)
            self.assertEqual(status, 200)
            copied = downloads / "wafer (2).gds"
            self.assertEqual(Path(result["path"]), copied)
            self.assertEqual(copied.read_bytes(), source.read_bytes())
            self.assertEqual(self.file_action(key, action="show_download")[0], 200)
            reveal.assert_called_with(copied)
            altered = bytearray(copied.read_bytes())
            altered[-1] ^= 1
            copied.write_bytes(altered)
            self.assert_error(self.file_action(key, action="show_download"), "STALE_ARTIFACT")
            self.assertEqual(reveal.call_count, 2)
            copied.unlink()
            self.assert_error(self.file_action(key, action="show_download"), "STALE_ARTIFACT")
            self.assertEqual(self.file_action(key)[0], 200)
            self.ws.deliveries.clear()
            self.assert_error(self.file_action(key, action="show_download"), "STALE_ARTIFACT")
            self.assert_error(self.file_action(key), "STALE_ARTIFACT")

    def test_early_post_errors_with_bodies(self):
        desktop = "/api/desktop/artifact"
        desktop_error = dict(code="NOT_FOUND", error="Endpoint not found.", field=None, hint=None, issues=[])
        token_error = dict(code="TOKEN_INVALID", error="The local session token is missing or invalid.",
                           field=None, hint="Reload the current application URL.", issues=[])
        media_error = dict(code="INVALID_INPUT", error="Expected a JSON request body.",
                           field=None, hint=None, issues=[])
        action = dict(action="download", name="wafer.gds", export_id="example")
        wrong_type = self.authorized | {"Content-Type": "text/plain"}
        for path, payload, headers, status, error in (
            (desktop, {}, self.authorized, 404, desktop_error),
            (desktop, action, self.authorized, 404, desktop_error),
            ("/api/rescan_inputs", {}, {}, 403, token_error),
            ("/api/plan/save", b"not JSON", wrong_type, 422, media_error),
        ):
            with self.subTest(path=path, payload=payload):
                self.assertEqual(self.call("POST", path, payload, headers), (status, error))

    def test_failed_download_leaves_no_partial_file(self):
        key, export = self.export_fixture()
        self.desktop_for_test()
        downloads = self.root / "Downloads"
        downloads.mkdir()
        old = downloads / "wafer.gds"
        old.write_bytes(b"prior download")

        def disk_full(_source, target, _length):
            target.write(b"partial")
            raise OSError("disk full")

        with patch("desktop.windows.downloads_directory", return_value=downloads):
            with patch("desktop.windows.shutil.copyfileobj", side_effect=disk_full):
                self.assert_error(self.file_action(key), "SERVER_ERROR", 500)
            self.assertEqual(list(downloads.iterdir()), [old])
            self.assertEqual(self.server.downloads, {})
            with patch("desktop.windows.Path.rename", side_effect=OSError("rename failed")):
                self.assert_error(self.file_action(key), "SERVER_ERROR", 500)
            self.assertEqual(list(downloads.iterdir()), [old])
            self.assertEqual(self.server.downloads, {})
            self.assertEqual(self.file_action(key)[0], 200)
            self.assertEqual(old.read_bytes(), b"prior download")
            self.assertEqual((downloads / "wafer (1).gds").read_bytes(), (export / "wafer.gds").read_bytes())

    def test_each_member_is_pinned_across_routes_and_presets(self):
        self.desktop_for_test()
        key, export = self.export_fixture()
        other_key, alternate = self.export_fixture(preset="custom", width=1200001)
        downloads = self.root / "Downloads"
        downloads.mkdir()
        get_url = f"/api/download/{key}/wafer.gds"
        self.assert_error(self.call("GET", get_url + "?preset=custom"), "STALE_ARTIFACT", 404)
        self.assert_error(self.file_action(key, query="?preset=custom"), "STALE_ARTIFACT")
        self.assert_error(self.call("GET", f"/api/download/{other_key}/wafer.gds"), "STALE_ARTIFACT", 404)
        self.assertEqual(self.call("GET", f"/api/download/{other_key}/wafer.gds?preset=custom")[0], 200)
        originals = {name: (export / name).read_bytes() for name in ARTIFACTS}
        self.assertTrue(all((alternate / name).read_bytes() != data for name, data in originals.items()))
        input_path = self.ws.inputs / "fixture.gds"
        input_bytes = input_path.read_bytes()
        with patch("desktop.windows.downloads_directory", return_value=downloads), \
                patch("desktop.windows.reveal_file") as reveal:
            for name, data in originals.items():
                path = export / name
                for variant in ("same-length replacement", "missing", "mixed set"):
                    with self.subTest(member=name, mutation=variant):
                        if variant == "same-length replacement":
                            path.write_bytes(bytes([data[0] ^ 1]) + data[1:])
                        elif variant == "missing":
                            path.unlink()
                        else:
                            path.write_bytes((alternate / name).read_bytes())
                        self.assert_error(self.call("GET", get_url), "STALE_ARTIFACT")
                        self.assert_error(self.file_action(key), "STALE_ARTIFACT")
                        self.assert_error(self.file_action(key, action="show_export"), "STALE_ARTIFACT")
                        path.write_bytes(data)
            for name in originals:
                shutil.copyfile(alternate / name, export / name)
            self.assertTrue(verify_export(export / "manifest.json")["ok"])
            self.assert_error(self.call("GET", get_url), "STALE_ARTIFACT")
            self.assert_error(self.file_action(key), "STALE_ARTIFACT")
            for name, data in originals.items():
                (export / name).write_bytes(data)

            path = export / "placements.csv"
            alias = self.root / "placings.csv"
            path.replace(alias)
            os.link(alias, path)
            self.assert_error(self.call("GET", get_url), "STALE_ARTIFACT")
            self.assert_error(self.file_action(key), "STALE_ARTIFACT")
            path.unlink()
            alias.replace(path)

            for updated, code, status in ((b"changed", "SOURCE_CHANGED", 409), (None, "SOURCE_MISSING", 422)):
                if updated is None:
                    input_path.unlink()
                else:
                    input_path.write_bytes(updated)
                self.assertTrue(verify_export(export / "manifest.json")["ok"])
                self.assert_error(self.call("GET", get_url), code, status)
                self.assert_error(self.file_action(key), code, status)
                self.assert_error(self.file_action(key, action="show_download"), code, status)
                input_path.write_bytes(input_bytes)
            self.assertEqual(list(downloads.iterdir()), [])
            self.assertEqual(self.server.downloads, {})
            reveal.assert_not_called()
            self.assertEqual(self.call("GET", get_url), (200, originals["wafer.gds"]))
            self.assertEqual(self.file_action(key)[0], 200)
        self.assertEqual({name: (export / name).read_bytes() for name in ARTIFACTS}, originals)
        self.assertEqual(input_path.read_bytes(), input_bytes)
        new_key, new_export = self.export_fixture()
        self.assertNotEqual(new_key, key)
        self.assert_error(self.call("GET", get_url), "STALE_ARTIFACT", 404)
        self.assert_error(self.file_action(key, action="show_export"), "STALE_ARTIFACT")
        self.assertEqual(self.call("GET", f"/api/download/{new_key}/wafer.gds")[0], 200)
        self.assertEqual({name: (export / name).read_bytes() for name in ARTIFACTS}, originals)
        self.assertEqual((new_export / "wafer.gds").read_bytes(), originals["wafer.gds"])

    def test_export_directory_junction_is_refused(self):
        key, export = self.export_fixture()
        detached = self.root / "external-location"
        export.rename(detached)
        create_link = os.symlink
        if os.name == "nt":
            import _winapi
            create_link = _winapi.CreateJunction
        try:
            create_link(str(detached), str(export))
        except OSError as error:
            self.skipTest(f"Directory link creation is unavailable: {error}")
        try:
            self.assert_error(self.call("GET", f"/api/download/{key}/wafer.gds"), "STALE_ARTIFACT")
            self.assertTrue(verify_export(detached / "manifest.json")["ok"])
        finally:
            if os.name == "nt":
                export.rmdir()
            else:
                export.unlink()
            detached.rename(export)

    def test_browser_stream_uses_the_checked_copy(self):
        key, export = self.export_fixture()
        target = export / "wafer.gds"
        expected = target.read_bytes()
        send_headers = Handler.response_headers

        def change_original(handler, status, mime, size, filename=None):
            if filename == target.name:
                target.write_bytes(b"replacement after verification")
            return send_headers(handler, status, mime, size, filename)

        def change_named_copy(manifest, **options):
            verified = verify_export(manifest, **options)
            (manifest.parent / "wafer.gds").write_bytes(b"changed at the verifier's named path")
            return verified

        with patch.object(workspace, "verify_export", side_effect=change_named_copy), \
                patch.object(Handler, "response_headers", new=change_original):
            self.assertEqual(self.call("GET", f"/api/download/{key}/wafer.gds"), (200, expected))
        self.assert_error(self.call("GET", f"/api/download/{key}/wafer.gds"), "STALE_ARTIFACT")
        target.write_bytes(expected)
        self.assertEqual(list(self.ws.exports.iterdir()), [export])

    def test_failed_attachment_stream_cannot_append_an_error_body(self):
        key, export = self.export_fixture()
        expected = (export / "wafer.gds").read_bytes()
        checked = self.ws.checked_artifact

        @contextmanager
        def fail_after_prefix(export_id, name):
            with checked(export_id, name) as (path, stream, artifact):
                class BrokenStream:
                    def read(self, size):
                        if stream.tell():
                            raise OSError("simulated read fault")
                        return stream.read(min(size, 64))

                yield path, BrokenStream(), artifact

        with patch.object(self.ws, "checked_artifact", new=fail_after_prefix):
            with self.assertRaises(IncompleteRead) as caught:
                self.call("GET", f"/api/download/{key}/wafer.gds")
        self.assertEqual(caught.exception.partial, expected[:64])
        self.assertEqual(self.call("GET", f"/api/download/{key}/wafer.gds"), (200, expected))

    def test_service(self):
        self.assertEqual(self.call("GET", "/")[0], 200)
        self.assertEqual(self.call("GET", "/web/index.html")[0], 200)
        self.assertEqual(self.call("GET", "/web/../manifest.json")[0], 404)
        self.assertEqual(self.call("GET", "/api/init", headers={"Origin": "http://example.test"})[0], 403)
        self.assertEqual(self.call("GET", "/api/init", headers={"Host": "wrong.example"})[0], 403)
        status, error = self.call("POST", "/api/rescan_inputs")
        self.assertEqual((status, error["code"]), (403, "TOKEN_INVALID"))
        self.assertEqual(len(self.call("GET", "/api/profiles")[1]["profiles"]), 7)
        gds = fixture(self.root / "incoming.gds", width=3355001, height=2400000)
        boundary = "wafer-studio-test-boundary"
        filename = "验证 A.gds"
        multipart = (f'--{boundary}\r\nContent-Disposition: form-data; name="files"; filename="{filename}"\r\n'
                     "Content-Type: application/octet-stream\r\n\r\n").encode("utf-8")
        multipart += gds + f"\r\n--{boundary}--\r\n".encode("ascii")
        headers = self.authorized | {"Content-Type": f"multipart/form-data; boundary={boundary}"}
        status, state = self.call("POST", "/api/import", multipart, headers)
        self.assertEqual(status, 200, state)
        self.assertEqual(state["catalog"][0]["raw_source"], filename)
        self.assertEqual(self.call("POST", "/api/import", multipart, headers)[0], 409)
        plan = state["plan"]
        payload = dict(plan=plan, base_sha256=state["base_sha256"], mode="once")
        status, draft = self.call("POST", "/api/plan/arrange", payload, self.authorized)
        self.assertEqual(status, 200, draft)
        self.assertEqual(draft["stats"]["placed"], 1)
        self.assertEqual(self.call("GET", "/api/init")[1]["plan"]["chips"], [])
        payload["plan"] = draft["plan"]
        status, preview = self.call("POST", "/api/plan/preview", payload, self.authorized)
        self.assertEqual(status, 200, preview)
        changed = deepcopy(payload)
        changed["plan"]["fill"]["pitch_um"] += 1
        changed["preview_sha256"] = preview["preview_sha256"]
        status, error = self.call("POST", "/api/plan/export", changed, self.authorized)
        self.assertEqual((status, error["code"]), (409, "STALE_PREVIEW"))
        payload["preview_sha256"] = preview["preview_sha256"]
        status, delivery = self.call("POST", "/api/plan/export", payload, self.authorized)
        self.assertEqual(status, 200, delivery)
        for item in delivery["artifacts"]:
            self.assertEqual(self.call("GET", item["url"])[0], 200)
        self.assertEqual(self.call("GET", "/api/download/not-allowed/wafer.gds")[0], 404)

        status, saved = self.call("POST", "/api/plan/save", payload, self.authorized)
        self.assertEqual(status, 200, saved)
        self.assertEqual(self.call("GET", "/api/init")[1]["plan"], saved["plan"])
        status, error = self.call("POST", "/api/plan/check", payload, self.authorized)
        self.assertEqual((status, error["code"]), (409, "STALE_PLAN"))

        example = self.ws.assets / "examples"
        source = example / "gds" / "Demo Group" / "teaching-die.gds"
        source.parent.mkdir(parents=True)
        source.write_bytes(gds)
        (example / "catalog.json").write_text(json.dumps(dict(devices=[dict(
            raw_source="Demo Group/teaching-die.gds", source_sha256=state["catalog"][0]["source_sha256"],
            name="Teaching die"
        )])), encoding="utf-8")
        status, loaded = self.call("POST", "/api/demo", {}, self.authorized)
        self.assertEqual(status, 200, loaded)
        by_path = {item["raw_source"]: item for item in loaded["catalog"]}
        self.assertEqual(by_path["Demo Group/teaching-die.gds"]["name"], "Teaching die")
        (self.ws.inputs / "invalid.gds").write_bytes(b"invalid GDS")
        status, rescanned = self.call("POST", "/api/rescan_inputs", {}, self.authorized)
        self.assertEqual(status, 200, rescanned)
        self.assertEqual(rescanned["issues"][0]["ids"], ["invalid.gds"])

    def test_module_snapshot_omits_source_and_authentication(self):
        seen = {}
        def run(name, snapshot):
            seen.update(snapshot)
            return dict(ok=True, api_version=1, result=dict(rows=[]))
        module = SimpleNamespace(describe=lambda: dict(ok=True, api_version=1, modules=[]), run=run)
        payload = dict(plan=self.state["plan"], base_sha256=self.state["base_sha256"], id="test")
        with patch("wafer_studio.server.optional_module", return_value=module):
            self.assertEqual(self.call("GET", "/api/modules")[1]["modules"], [])
            self.assertEqual(self.call("POST", "/api/modules/run", payload, self.authorized)[0], 200)
        self.assertEqual(set(seen), {"schema_version", "wafer", "chips", "col_boxes", "stats"})
