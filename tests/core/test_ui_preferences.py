"""Check the local theme store and the authenticated HTTP boundary."""

from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from unittest.mock import patch

from wafer_studio.__main__ import assets_root
from wafer_studio.server import Server
from wafer_studio.ui_preferences import read_theme, write_theme
from wafer_studio.workspace import Workspace


ENDPOINT = "/api/ui/theme"


@contextmanager
def service(root):
    with Server(Workspace(root, assets_root())) as server:
        worker = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        worker.start()
        try:
            yield server
        finally:
            server.shutdown()
            worker.join(timeout=3)


def request(server, method, path, body=None, headers=None):
    conn = HTTPConnection("127.0.0.1", server.server_port, timeout=3)
    try:
        conn.request(method, path, body, headers or {})
        response = conn.getresponse()
        data = response.read()
        result = json.loads(data) if response.getheader("Content-Type").startswith("application/json") else data
        return response.status, result, response.headers
    finally:
        conn.close()


def authentication(server):
    return {"Origin": server.origin, "Sec-Fetch-Site": "same-origin",
            "X-Wafer-Token": server.token, "Content-Type": "application/json"}


class UiPreferenceTests(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory(prefix="theme-", dir=os.environ.get("WAFER_STUDIO_TEST_ROOT"))
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.config = self.root / "local"
        self.theme = self.config / "WaferStudio" / "preferences" / "theme"
        isolated = patch.dict(os.environ, {"LOCALAPPDATA": str(self.config), "XDG_CONFIG_HOME": str(self.config)})
        isolated.start()
        self.addCleanup(isolated.stop)

    def test_store_is_exact_and_bounded_with_atomic_failure(self):
        self.assertEqual(read_theme(), "dark")
        self.assertFalse(self.config.exists())
        write_theme("light")
        self.assertEqual(self.theme.read_bytes(), b"light")
        with patch("wafer_studio.ui_preferences.os.replace", side_effect=PermissionError("write denied")):
            with self.assertRaises(PermissionError):
                write_theme("dark")
        self.assertEqual(read_theme(), "light")
        self.assertEqual(list(self.theme.parent.iterdir()), [self.theme])
        for raw in (b"", b"light\n", b"LIGHT", b"blue", b" light", b"\xff", b"light" * 1024):
            with self.subTest(raw=raw[:8]):
                self.theme.write_bytes(raw)
                self.assertEqual(read_theme(), "dark")
        write_theme("dark")
        self.assertEqual(self.theme.read_bytes(), b"dark")

    def test_blocks_paths_and_nonregular_nodes(self):
        for config in ("", "relative", str(self.root / ".." / "escape")):
            with self.subTest(config=config), patch.dict(os.environ, {
                "LOCALAPPDATA": config, "XDG_CONFIG_HOME": config, "HOME": ""
            }):
                self.assertEqual(read_theme(), "dark")
                with self.assertRaises(OSError):
                    write_theme("light")
        self.theme.mkdir(parents=True)
        self.assertEqual(read_theme(), "dark")
        with self.assertRaises(OSError):
            write_theme("light")
        self.theme.rmdir()
        elsewhere = self.root / "elsewhere"
        elsewhere.write_bytes(b"light")
        os.link(elsewhere, self.theme)
        self.assertEqual(read_theme(), "dark")
        with self.assertRaises(OSError):
            write_theme("dark")
        self.assertEqual(elsewhere.read_bytes(), b"light")

    def test_rejects_redirected_preference_directory(self):
        elsewhere = self.root / "other"
        elsewhere.mkdir()
        (elsewhere / "theme").write_bytes(b"light")
        self.theme.parent.parent.mkdir(parents=True)
        if os.name == "nt":
            cmd = Path(os.environ["SystemRoot"]) / "System32" / "cmd.exe"
            result = subprocess.run([cmd, "/d", "/c", "mklink", "/J", self.theme.parent, elsewhere],
                                    cwd=self.root, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.addCleanup(self.theme.parent.rmdir)
        else:
            self.theme.parent.symlink_to(elsewhere, target_is_directory=True)
        self.assertEqual(read_theme(), "dark")
        with self.assertRaises(OSError):
            write_theme("dark")
        self.assertEqual((elsewhere / "theme").read_bytes(), b"light")

    def test_authenticated_route_does_not_take_workspace_or_preset_locks(self):
        with service(self.root / "work") as server:
            _, original, _ = request(server, "GET", "/api/init")
            self.assertEqual(original["ui"], {"theme": "dark"})
            headers = authentication(server)
            with server.presets.guard, server.workspace.locked():
                code, body, _ = request(server, "POST", ENDPOINT, b'{"theme":"light"}', headers)
            self.assertEqual((code, body), (200, {"theme": "light"}))
            self.assertEqual(self.theme.read_bytes(), b"light")
            _, updated, _ = request(server, "GET", "/api/init")
            self.assertEqual(updated.pop("ui"), {"theme": "light"})
            original.pop("ui")
            self.assertEqual(updated, original)

    def test_http_failures_do_not_change_saved_theme(self):
        write_theme("light")
        with service(self.root / "work") as server:
            valid = authentication(server)
            raw = b'{"theme":"dark"}'
            for name, value, code in (
                ("Host", "localhost", "ORIGIN_FORBIDDEN"),
                ("Origin", "null", "ORIGIN_FORBIDDEN"),
                ("Origin", "https://example.test", "ORIGIN_FORBIDDEN"),
                ("Origin", None, "ORIGIN_FORBIDDEN"),
                ("Sec-Fetch-Site", "cross-site", "ORIGIN_FORBIDDEN"),
                ("Sec-Fetch-Site", "same-site", "ORIGIN_FORBIDDEN"),
                ("Sec-Fetch-Site", None, "ORIGIN_FORBIDDEN"),
                ("X-Wafer-Token", "another-session", "TOKEN_INVALID"),
                ("X-Wafer-Token", None, "TOKEN_INVALID"),
            ):
                with self.subTest(name=name, value=value):
                    headers = dict(valid)
                    if value is None:
                        del headers[name]
                    else:
                        headers[name] = value
                    # Exercise pre-body authentication without racing an early socket close.
                    status, result, _ = request(server, "POST", ENDPOINT, headers=headers)
                    self.assertEqual((status, result["code"]), (403, code))
            for invalid in (
                b'{"theme":"dark","path":"theme"}', b'{"theme":"dark","theme":"light"}',
                b'{"theme":"Dark"}', b'{"theme":"dark "}', b'{"theme":false}', b'{"theme":[]}',
                b"[]", b"{}", b'{"theme":"\xff"}',
            ):
                with self.subTest(payload=invalid):
                    status, result, _ = request(server, "POST", ENDPOINT, invalid, valid)
                    self.assertEqual(status, 422)
                    self.assertIsInstance(result["issues"], list)
            for extra in ({"Content-Type": "text/plain"}, {"Transfer-Encoding": "chunked"},
                          {"Content-Length": "129"}):
                status, _, _ = request(server, "POST", ENDPOINT, headers=valid | extra)
                self.assertEqual(status, 422)
            for suffix in ("?preset=custom", "?path=theme", "?"):
                status, _, _ = request(server, "POST", ENDPOINT + suffix, headers=valid)
                self.assertEqual(status, 422)
            for method, expected in (("GET", 404), ("OPTIONS", 403)):
                status, _, headers = request(server, method, ENDPOINT, headers=valid)
                self.assertEqual(status, expected)
                self.assertIsNone(headers.get("Access-Control-Allow-Origin"))
            with patch("wafer_studio.ui_preferences.os.replace", side_effect=PermissionError("write denied")):
                status, result, _ = request(server, "POST", ENDPOINT, raw, valid)
            self.assertEqual((status, result["code"]), (503, "THEME_PERSISTENCE_FAILED"))
        self.assertEqual(self.theme.read_bytes(), b"light")
        self.assertEqual(list(self.theme.parent.iterdir()), [self.theme])

    def test_http_remains_available_with_unusable_preference_directory(self):
        self.config.mkdir()
        blocker = self.config / "WaferStudio"
        blocker.write_bytes(b"existing file")
        with service(self.root / "work") as server:
            status, result, _ = request(server, "GET", "/api/init")
            self.assertEqual((status, result["ui"]), (200, {"theme": "dark"}))
            status, result, _ = request(server, "POST", ENDPOINT, b'{"theme":"light"}', authentication(server))
            self.assertEqual((status, result["code"]), (503, "THEME_PERSISTENCE_FAILED"))
        self.assertEqual(blocker.read_bytes(), b"existing file")

    def test_competing_writers_leave_complete_preference(self):
        with ThreadPoolExecutor(max_workers=2) as workers:
            list(workers.map(write_theme, ("dark", "light", "dark", "light")))
        self.assertIn(self.theme.read_bytes(), (b"dark", b"light"))
        self.assertEqual(list(self.theme.parent.iterdir()), [self.theme])


if __name__ == "__main__":
    unittest.main()
