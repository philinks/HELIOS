"""Exercise browser and desktop origin selection without changing OS port settings."""

from errno import EADDRINUSE, EINVAL
from http.server import ThreadingHTTPServer
import unittest
from unittest.mock import patch

from wafer_studio.server import Server


class LocalOriginTests(unittest.TestCase):
    def test_browser_and_desktop_choose_distinct_high_ports(self):
        from desktop.windows import DesktopServer
        with Server(None) as browser, DesktopServer(None) as desktop:
            self.assertNotEqual(browser.origin, desktop.origin)
            for server in (browser, desktop):
                host, port = server.socket.getsockname()
                self.assertEqual(host, "127.0.0.1")
                self.assertIn(port, range(49152, 65536))
                self.assertEqual(server.origin, f"http://{host}:{port}")
                self.assertEqual(server.server_port, port)

    def test_occupied_and_reserved_addresses_are_retried(self):
        original = ThreadingHTTPServer.server_bind
        attempts = []

        def bind(server):
            attempts.append(server.server_address[1])
            if len(attempts) == 1:
                raise OSError(EADDRINUSE, "Occupied")
            if len(attempts) == 2:
                exc = OSError("Reserved")
                exc.winerror = 10013
                raise exc
            return original(server)

        with patch.object(ThreadingHTTPServer, "server_bind", bind), Server(None) as server:
            self.assertGreaterEqual(len(attempts), 3)
            self.assertEqual(server.server_port, attempts[-1])
            self.assertEqual(len(attempts), len(set(attempts)))

    def test_retry_limit_and_other_bind_errors(self):
        with patch.object(ThreadingHTTPServer, "server_bind",
                          side_effect=OSError(EADDRINUSE, "Occupied")) as bind:
            with self.assertRaisesRegex(RuntimeError, "No local port available"):
                Server(None)
            self.assertEqual(bind.call_count, 32)
        with patch.object(ThreadingHTTPServer, "server_bind",
                          side_effect=OSError(EINVAL, "Other failure")) as bind:
            with self.assertRaisesRegex(OSError, "Other failure"):
                Server(None)
            bind.assert_called_once()


if __name__ == "__main__":
    unittest.main()
