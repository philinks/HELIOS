"""Startup theme contract checks without compiling or launching the Rust shell."""

from contextlib import contextmanager, suppress
from hashlib import sha256
from html.parser import HTMLParser
from http.client import HTTPConnection
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import unittest
from urllib.parse import urlsplit

from wafer_studio.__main__ import assets_root


ROOT = Path(__file__).resolve().parents[2]
STARTUP = ROOT / "desktop" / "startup" / "index.html"
NATIVE = ROOT / "desktop" / "src" / "main.rs"
WORKBENCH_TAG = b'<html lang="en" data-lang="en" data-theme="dark">'
ENDPOINT = "/api/ui/theme"


@contextmanager
def launch(workspace, config, *, desktop=False, demo=False):
    env = os.environ.copy()
    env.update(LOCALAPPDATA=str(config), XDG_CONFIG_HOME=str(config),
               WAFER_STUDIO_STDIN_LIFETIME="1")
    env.pop("PYTHONPATH", None)
    command = [sys.executable, "-s", "-B", "-X", "utf8"]
    if desktop:
        # Run the packaged engine entry point with the equivalent asset root.
        command += ["-c", "import runpy, sys; from wafer_studio.__main__ import assets_root; "
                    "sys._MEIPASS = str(assets_root()); runpy.run_module('desktop.windows', run_name='__main__')"]
    else:
        command += ["-m", "wafer_studio", "serve", "--no-browser"]
    command += ["--workspace", str(workspace)]
    if demo:
        command.append("--demo")
    with subprocess.Popen(
        command,
        cwd=ROOT, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        stderr=subprocess.PIPE, text=True, encoding="utf-8",
    ) as child:
        line = []
        reader = Thread(target=lambda: line.append(child.stdout.readline().strip()), daemon=True)
        reader.start()
        try:
            reader.join(timeout=15)
            if reader.is_alive():
                raise AssertionError("The engine did not produce a handshake within 15 seconds.")
            url = urlsplit(line[0])
            if url.scheme != "http" or url.hostname != "127.0.0.1" or not url.port or url.path != "/":
                child.stdin.close()
                child.wait(timeout=5)
                raise AssertionError(f"Invalid engine handshake. {child.stderr.read()}")
            yield url, child.pid
        finally:
            if not child.stdin.closed:
                child.stdin.close()
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
                raise


def request(url, path, *, theme=None, token=None, method=None):
    conn = HTTPConnection(url.hostname, url.port, timeout=5)
    try:
        headers = {}
        body = None
        if token is not None:
            headers.update({"X-Wafer-Token": token, "Origin": f"http://{url.netloc}",
                            "Sec-Fetch-Site": "same-origin", "Content-Type": "application/json"})
        if theme is not None:
            body = json.dumps({"theme": theme})
        conn.request(method or ("POST" if body is not None else "GET"), path, body, headers)
        response = conn.getresponse()
        return response.status, response.read(), response.headers
    finally:
        conn.close()


class StartupDocument(HTMLParser):
    def __init__(self):
        super().__init__()
        self.tags = {}
        self.scripts = 0

    def handle_starttag(self, tag, attributes):
        self.tags.setdefault(tag, []).append(dict(attributes))
        if tag == "script":
            self.scripts += 1


class ThemeStartupTests(unittest.TestCase):
    def assert_html(self, url, path, theme):
        status, data, headers = request(url, path)
        self.assertEqual(status, 200)
        baseline = (assets_root() / "web" / "index.html").read_bytes()
        self.assertEqual(baseline.count(WORKBENCH_TAG), 1)
        expected_tag = f'<html lang="en" data-lang="en" data-theme="{theme}">'.encode("ascii")
        expected = baseline.replace(WORKBENCH_TAG, expected_tag, 1)
        self.assertEqual(data, expected)
        self.assertEqual(headers.get("Content-Length"), str(len(data)))
        self.assertEqual(headers.get("Cache-Control"), "no-store")
        self.assertIn("frame-ancestors 'none'", headers.get("Content-Security-Policy"))

    def test_native_source_and_bundled_startup_agree(self):
        startup = STARTUP.read_text(encoding="utf-8")
        native = NATIVE.read_text(encoding="utf-8")
        parsed = StartupDocument()
        parsed.feed(startup)
        self.assertEqual(parsed.tags["html"], [{"lang": "zh-CN", "data-theme": "dark"}])
        self.assertEqual(parsed.scripts, 0)
        self.assertEqual(parsed.tags["main"][0]["role"], "status")
        self.assertTrue(any(tag.get("lang") == "en" for tag in parsed.tags["span"]))
        csp = next(tag["content"] for tag in parsed.tags["meta"]
                   if tag.get("http-equiv") == "Content-Security-Policy")
        self.assertIn("default-src 'none'", csp)
        self.assertIn('<small id="buildMetadata"></small>', startup)
        self.assertIn("--boot-bg:#0b1626", startup)
        self.assertIn("--boot-bg:#f2f6fa", startup)
        self.assertIn('Color(11, 22, 38, 255)', native)
        self.assertIn('Color(242, 246, 250, 255)', native)
        self.assertIn('WebviewUrl::App("index.html".into())', native)
        self.assertIn('.background_color(theme.background())', native)
        self.assertIn('.on_web_resource_request(', native)
        self.assertIn('is_startup_document(&request.uri().to_string())', native)
        self.assertIn('target.origin().ascii_serialization() == *allowed', native)
        self.assertIn('file.take(6)', native)
        self.assertIn('join("WaferStudio").join("preferences").join("theme")', native)
        config = json.loads((ROOT / "desktop" / "tauri.conf.json").read_text(encoding="utf-8"))
        self.assertEqual(config["app"]["security"]["capabilities"], [])

    @unittest.skipUnless(os.name == "nt", "Desktop engine port selection is Windows-specific.")
    def test_windows_engine_normal_and_demo_share_first_document_theme(self):
        with TemporaryDirectory(prefix="desktop-theme-", dir=os.environ.get("WAFER_STUDIO_TEST_ROOT")) as temp:
            root = Path(temp).resolve()
            local = root / "local"
            file = local / "WaferStudio" / "preferences" / "theme"
            with launch(root / "work-normal", local, desktop=True) as (regular, regular_pid):
                self.assert_html(regular, "/?preset=mpw&lang=zh", "dark")
                info = json.loads(request(regular, "/api/init?preset=mpw")[1])
                self.assertEqual(len(info["catalog"]), 6)
                self.assertEqual(request(regular, ENDPOINT, theme="light", token=info["token"])[0], 200)
                self.assertEqual(file.read_bytes(), b"light")
            with socket.socket() as retired:
                retired.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
                with suppress(OSError):
                    retired.bind(("127.0.0.1", regular.port))
                    retired.listen()
                with launch(root / "work-demo", local, desktop=True, demo=True) as (demo, demo_pid):
                    self.assertNotEqual(regular.port, demo.port)
                    self.assertNotEqual(regular_pid, demo_pid)
                    self.assert_html(demo, "/?lang=en", "light")
                    info = json.loads(request(demo, "/api/init")[1])
                    self.assertTrue(info["catalog"])
                    self.assertEqual(info["ui"], {"theme": "light"})
                    print(f"Desktop engine ports {regular.port} -> {demo.port}; PIDs {regular_pid} -> {demo_pid}; "
                          f"theme sha256 {sha256(file.read_bytes()).hexdigest()}")

    def test_real_http_first_documents_survive_process_and_port_changes(self):
        with TemporaryDirectory(prefix="restart-", dir=os.environ.get("WAFER_STUDIO_TEST_ROOT")) as temp:
            root = Path(temp).resolve()
            local = root / "local"
            file = local / "WaferStudio" / "preferences" / "theme"
            with launch(root / "work-a", local) as (first, first_pid):
                self.assert_html(first, "/?lang=zh", "dark")
                self.assert_html(first, "/web/index.html?lang=en", "dark")
                initial = json.loads(request(first, "/api/init")[1])
                self.assertEqual(initial["ui"], {"theme": "dark"})
                self.assertEqual(request(first, ENDPOINT, theme="light", token=initial["token"])[:2],
                                 (200, b'{"theme":"light"}'))
                self.assertEqual(file.read_bytes(), b"light")
                conn = HTTPConnection(first.hostname, first.port, timeout=5)
                try:
                    conn.request("POST", "/api/preset", '{"preset":"custom"}',
                                 {"Origin": f"http://{first.netloc}", "Content-Type": "application/json",
                                  "X-Wafer-Token": initial["token"]})
                    response = conn.getresponse()
                    self.assertEqual(response.status, 200, response.read())
                finally:
                    conn.close()
                self.assert_html(first, "/?preset=custom&lang=en", "light")
                self.assertEqual(json.loads(request(first, "/api/init?preset=custom&lang=zh")[1])["ui"],
                                 {"theme": "light"})
                draft_file = root / "work-a" / "presets" / "custom" / "plan.json"
                before = draft_file.read_bytes()
                self.assertEqual(request(first, ENDPOINT, theme="dark", token=initial["token"])[0], 200)
                self.assert_html(first, "/?preset=custom&lang=zh", "dark")
                self.assertEqual(request(first, ENDPOINT, theme="light", token=initial["token"])[0], 200)
                self.assertEqual(draft_file.read_bytes(), before)

            # Reserve the retired port when possible. If the OS still owns it,
            # the new process will also be unable to receive that bind.
            with socket.socket() as retired:
                if hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
                    retired.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
                with suppress(OSError):
                    retired.bind(("127.0.0.1", first.port))
                    retired.listen()
                with launch(root / "work-b", local) as (second, second_pid):
                    self.assertNotEqual(first.port, second.port)
                    self.assertNotEqual(first_pid, second_pid)
                    self.assert_html(second, "/?lang=en", "light")
                    self.assert_html(second, "/web/index.html?lang=zh", "light")
                    current = json.loads(request(second, "/api/init")[1])
                    self.assertEqual(current["ui"], {"theme": "light"})
                    stale = request(second, ENDPOINT, token=initial["token"], method="POST")
                    self.assertEqual((stale[0], json.loads(stale[1])["code"]), (403, "TOKEN_INVALID"))
                    self.assertEqual(file.read_bytes(), b"light")
                    self.assertEqual(request(second, ENDPOINT, theme="dark", token=current["token"])[:2],
                                     (200, b'{"theme":"dark"}'))
                    print(f"Engine ports {first.port} -> {second.port}; PIDs {first_pid} -> {second_pid}; "
                          f"theme sha256 {sha256(b'light').hexdigest()} -> {sha256(file.read_bytes()).hexdigest()}")
                with launch(root / "work-c", local) as (third, _):
                    self.assert_html(third, "/", "dark")
                    file.write_bytes(b"unknown theme")
                    self.assert_html(third, "/", "dark")


if __name__ == "__main__":
    unittest.main()
