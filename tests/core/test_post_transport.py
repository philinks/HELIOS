"""Loopback POST rejection with delayed, incomplete and already-read bodies."""

from contextlib import contextmanager
from http.client import HTTPResponse
import json
from queue import Queue
import socket
from threading import Thread
from time import sleep
import unittest
from unittest.mock import Mock, call

from wafer_studio.server import Handler, MAX_REJECTED_BODY, Server


NOT_FOUND = dict(code="NOT_FOUND", error="Endpoint not found.", field=None, hint=None, issues=[])


class PostTransportTests(unittest.TestCase):
    def setUp(self):
        self.reads = reads = Queue()

        class ObservedHandler(Handler):
            def setup(self):
                super().setup()
                self.rfile = Mock(wraps=self.rfile)

            def finish(self):
                try:
                    super().finish()
                finally:
                    reads.put((self.rfile.read.call_args_list, self.rfile.read1.call_args_list))

        # These routes only reject the request and do not need an on-disk workspace.
        self.server = Server(None)
        self.server.RequestHandlerClass = ObservedHandler
        thread = Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.02}, daemon=True)
        thread.start()
        self.addCleanup(self.server.server_close)
        self.addCleanup(thread.join, 2)
        self.addCleanup(self.server.shutdown)

    @contextmanager
    def post(self, path="/api/desktop/artifact", headers=(), body=b""):
        target = f"127.0.0.1:{self.server.server_port}"
        lines = [f"POST {path} HTTP/1.1", f"Host: {target}", f"Origin: http://{target}",
                 f"X-Wafer-Token: {self.server.token}", *headers, "", ""]
        with socket.create_connection(("127.0.0.1", self.server.server_port), timeout=2) as conn:
            conn.sendall("\r\n".join(lines).encode("ascii") + body)
            yield conn

    def reply(self, conn):
        with HTTPResponse(conn) as response:
            response.begin()
            data = response.read()
            self.assertEqual(len(data), int(response.getheader("Content-Length")))
            self.assertEqual(response.getheader("Content-Type"), "application/json; charset=utf-8")
            return response.status, json.loads(data)

    def test_delayed_segments_can_arrive_after_the_error_is_sent(self):
        with self.post(headers=("Content-Length: 2",)) as conn:
            self.assertEqual(conn.recv(1, socket.MSG_PEEK), b"H")
            conn.sendall(b"{")
            sleep(0.015)
            conn.sendall(b"}")
            self.assertEqual(self.reply(conn), (404, NOT_FOUND))
            parsed, discarded = self.reads.get(timeout=2)
            self.assertEqual(parsed, [])
            self.assertIn(discarded, ([call(2)], [call(2), call(1)]))

    def test_buffered_body_at_the_discard_limit(self):
        headers = (f"Content-Length: {MAX_REJECTED_BODY}",)
        with self.post(headers=headers, body=b"x" * MAX_REJECTED_BODY) as conn:
            self.assertEqual(self.reply(conn), (404, NOT_FOUND))
            parsed, discarded = self.reads.get(timeout=2)
            self.assertEqual(parsed, [])
            self.assertEqual(discarded[0], call(MAX_REJECTED_BODY))

    def test_incomplete_small_bodies_finish_while_the_client_socket_is_open(self):
        for body, half_close in ((b"", False), (b"{", False), (b"{", True)):
            with self.subTest(body=body, half_close=half_close):
                with self.post(headers=("Content-Length: 2",), body=body) as conn:
                    if half_close:
                        conn.shutdown(socket.SHUT_WR)
                    self.assertEqual(self.reply(conn), (404, NOT_FOUND))
                    parsed, discarded = self.reads.get(timeout=2)
                    self.assertEqual(parsed, [])
                    self.assertEqual(discarded, [call(2), call(1)] if body else [call(2)])
                    self.assertEqual(conn.recv(1), b"")

    def test_client_can_disconnect_during_discard(self):
        with self.post(headers=("Content-Length: 2",)) as conn:
            self.assertEqual(conn.recv(1, socket.MSG_PEEK), b"H")
            conn.sendall(b"{")
        parsed, discarded = self.reads.get(timeout=2)
        self.assertEqual(parsed, [])
        self.assertIn(discarded, ([call(2)], [call(2), call(1)]))

    def test_discard_skips_oversized_or_unreliably_framed_bodies(self):
        for name, headers in (
            ("absent", ()),
            ("zero", ("Content-Length: 0",)),
            ("negative", ("Content-Length: -2",)),
            ("list", ("Content-Length: 2, 2",)),
            ("duplicate", ("Content-Length: 2", "Content-Length: 2")),
            ("chunked", ("Content-Length: 2", "Transfer-Encoding: chunked")),
            ("empty transfer encoding", ("Content-Length: 2", "Transfer-Encoding:")),
            ("oversized", (f"Content-Length: {MAX_REJECTED_BODY + 1}",)),
            ("oversized length field", ("Content-Length: " + "9" * 5000,)),
        ):
            with self.subTest(case=name):
                with self.post(headers=headers) as conn:
                    self.assertEqual(self.reply(conn), (404, NOT_FOUND))
                    self.assertEqual(self.reads.get(timeout=2), ([], []))
                    self.assertEqual(conn.recv(1), b"")

    def test_already_read_body_is_not_read_again(self):
        headers = ("Content-Length: 2", "Content-Type: application/json", "Sec-Fetch-Site: same-origin")
        for body, half_close, message, field in (
            (b"{}", False, "Expected exactly one theme field with dark or light.", "theme"),
            (b"xx", False, "Request body is not valid UTF-8 JSON.", None),
            (b"{", True, "Request body was truncated.", None),
        ):
            with self.subTest(body=body):
                with self.post("/api/ui/theme", headers, body) as conn:
                    if half_close:
                        conn.shutdown(socket.SHUT_WR)
                    status, error = self.reply(conn)
                    self.assertEqual((status, error), (422, dict(
                        code="INVALID_INPUT", error=message, field=field, hint=None, issues=[],
                    )))
                    self.assertEqual(self.reads.get(timeout=2), ([call(2)], []))
