"""Validation and transport checks for the local agent CLI."""

from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from threading import Thread
import unittest

from wafer_studio.agent.client import AgentError, execute, validate_delivery


@contextmanager
def service(callback):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def do_GET(self):
            callback(self)

        def do_POST(self):
            callback(self)

    with HTTPServer(("127.0.0.1", 0), Handler) as server:
        worker = Thread(target=server.serve_forever, kwargs={"poll_interval": 0.02})
        worker.start()
        try:
            yield f"http://127.0.0.1:{server.server_port}/"
        finally:
            server.shutdown()
            worker.join()


def send(handler, payload, status=200):
    handler.send_response(status)
    handler.send_header("Content-Type", "application/json")
    handler.end_headers()
    handler.wfile.write(json.dumps(payload).encode("utf-8"))


class AgentTest(unittest.TestCase):
    def setUp(self):
        self.describe = dict(api_version=1, action="describe")
        self.plan = {"wafer": {"diameter_mm": 100}, "platform": {"keepouts": [{"id": "K1"}]}}
        self.base = "a" * 64
        self.token = "b" * 64

    def test_only_exact_loopback(self):
        for url in ("http://localhost:1234/", "https://127.0.0.1:1234/", "http://127.0.0.1:0/",
                    "http://127.0.0.1:65536/", "http://127.0.0.1:1234/?a=1", "http://127.0.0.1:12@invalid/",
                    "http://127.0.0.1:12/api/modules", "http://127.1:80"):
            with self.subTest(url=url), self.assertRaises(AgentError) as caught:
                execute(url, self.describe)
            self.assertEqual(caught.exception.details["code"], "URL_FORBIDDEN")

    def test_redirect_is_not_followed(self):
        paths = []

        def callback(handler):
            paths.append(handler.path)
            handler.send_response(302)
            handler.send_header("Location", "/redirect-target")
            handler.end_headers()

        with service(callback) as url, self.assertRaises(AgentError) as caught:
            execute(url, self.describe)
        self.assertEqual(caught.exception.details["code"], "REDIRECT_FORBIDDEN")
        self.assertEqual(paths, ["/api/init"])

    def test_describe_and_arrange_keep_token_inside_transport(self):
        captured = []

        def callback(handler):
            if handler.path == "/api/init":
                send(handler, dict(token=self.token, plan=self.plan, base_sha256=self.base, catalog=[]))
            elif handler.path == "/api/profiles":
                send(handler, {"profiles": [{"id": "soi", "keepouts": [], "devices": []}]})
            else:
                body = json.loads(handler.rfile.read(int(handler.headers["Content-Length"])))
                captured.append((handler.path, handler.headers["Origin"], handler.headers["X-Wafer-Token"], body))
                send(handler, dict(plan=body["plan"], base_sha256=self.base, stats={}, issues=[]))

        with service(callback) as url:
            described = execute(url, self.describe)
            arranged = [
                execute(url, dict(api_version=1, action="arrange", profile="soi", mode=mode,
                                  wafer={"diameter_mm": 50}, strategy="wide_center"))
                for mode in ("once", "fill", "balanced")
            ]
        self.assertNotIn(self.token, json.dumps([described, arranged]))
        self.assertEqual([body["mode"] for _, _, _, body in captured], ["once", "fill", "balanced"])
        for path, origin, token, body in captured:
            self.assertEqual((path, origin, token), ("/api/plan/arrange", url.rstrip("/"), self.token))
            self.assertEqual(body["plan"]["platform"]["keepouts"], [{"id": "K1"}])
            self.assertEqual(body["plan"]["wafer"]["diameter_mm"], 50)

    def test_required_handover_and_version_before_network(self):
        for job in (
            dict(api_version=2, action="describe"),
            dict(api_version=1, action="save"),
            dict(api_version=1, action="preview"),
            dict(api_version=1, action="export", plan=self.plan, base_sha256=self.base),
            dict(api_version=1, action="arrange", mode="once", plan=self.plan),
            dict(api_version=1, action="arrange", mode="fill", endpoint="/elsewhere"),
            dict(api_version=1, action="arrange", mode="unknown"),
        ):
            with self.assertRaises(AgentError) as caught:
                execute("http://127.0.0.1:1/", job)
            self.assertEqual(caught.exception.exit_code, 2)

    def test_exit_codes_from_api_errors(self):
        for status, code, expected in ((422, "OUTSIDE", 3), (409, "STALE_PREVIEW", 4),
                                       (422, "READBACK_MISMATCH", 5), (422, "INVALID_INPUT", 2)):
            def callback(handler):
                if handler.path == "/api/init":
                    send(handler, dict(token=self.token, plan=self.plan, base_sha256=self.base, catalog=[]))
                else:
                    # Consume the preview POST before closing this HTTP/1.0 socket.
                    # Unread request bytes can reset the connection on Windows.
                    handler.rfile.read(int(handler.headers["Content-Length"]))
                    send(handler, dict(code=code, error="Example failure"), status)

            with service(callback) as url, self.assertRaises(AgentError) as caught:
                execute(url, dict(api_version=1, action="preview", plan=self.plan, base_sha256=self.base))
            self.assertEqual(caught.exception.exit_code, expected)

    def test_export_download_whitelist(self):
        batch = "1" * 32
        names = ("wafer.gds", "layout.wafer.json", "placements.csv", "manifest.json")
        items = [dict(name=name, url=f"/api/download/{batch}/{name}") for name in names]
        validate_delivery(items)
        for unsafe in ("//example.invalid/wafer.gds", f"/api/download/{'2' * 32}/wafer.gds"):
            with self.assertRaises(AgentError):
                validate_delivery([dict(name="wafer.gds", url=unsafe), *items[1:]])


if __name__ == "__main__":
    unittest.main()
