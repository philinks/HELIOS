"""Loopback HTTP API and shared static workbench."""

from contextlib import ExitStack
from email import policy
from email.parser import BytesParser
from errno import EADDRINUSE
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import logging
import re
import secrets
from time import monotonic
from urllib.parse import parse_qs, unquote, urlsplit

from .artifacts import optional_module, unique_fields
from .model import ConflictError, ValidationError, encode, object_value
from .platforms import profiles
from .presets import PresetLibrary
from .sources import MAX_GDS_BYTES, safe_child
from .ui_preferences import THEMES, read_theme, write_theme

MAX_REQUEST = 256 * 1024 * 1024
MAX_JSON = 32 * 1024 * 1024
MAX_THEME_JSON = 128
MAX_REJECTED_BODY = 4096
REJECTED_BODY_TIMEOUT = 0.2
THEME_HTML_TAG = b'<html lang="en" data-lang="en" data-theme="dark">'
ACTIONS = frozenset(("arrange", "check", "save", "preview", "export"))
STATIC_TYPES = {".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
                ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
                ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2"}
LOG = logging.getLogger(__name__)


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False
    allow_reuse_port = False

    def __init__(self, workspace):
        super().__init__(("127.0.0.1", 0), Handler)
        self.workspace = workspace
        self.presets = PresetLibrary(workspace)
        self.token = secrets.token_hex(32)
        self.origin = f"http://127.0.0.1:{self.server_port}"

    def server_bind(self):
        # Some Windows configurations allocate ports that browsers refuse
        # (for example 6697). Bind the actual listener in the dynamic range.
        host, _ = self.server_address
        for port in secrets.SystemRandom().sample(range(49152, 65536), 32):
            self.server_address = (host, port)
            try:
                return super().server_bind()
            except OSError as exc:
                if exc.errno != EADDRINUSE and getattr(exc, "winerror", None) not in (10048, 10013):
                    raise
        raise RuntimeError("No local port available for the layout engine.")

    def get_request(self):
        sock, address = super().get_request()
        sock.settimeout(20)
        return sock, address


class Handler(BaseHTTPRequestHandler):
    server_version = "WaferStudio"
    sys_version = ""

    def log_message(self, *args):
        # Access logs would contain local filenames. Startup reports only the URL.
        pass

    def response_headers(self, status, mime, size, filename=None):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Security-Policy",
                         "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'; "
                         "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'")
        if filename:
            self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.end_headers()

    def json(self, value, status=HTTPStatus.OK):
        data = encode(value)
        self.response_headers(status, "application/json; charset=utf-8", len(data))
        self.wfile.write(data)

    def error(self, message, status, code, field=None, hint=None, issues=()):
        body = dict(code=code, field=field, hint=hint, issues=list(issues))
        if self.path.startswith("/api/modules"):
            self.json(dict(ok=False, api_version=1, error=dict(message=message, **body)), status)
        else:
            self.json(dict(error=message, **body), status)
        self._sent_error = True

    def local(self, write=False):
        origin = self.headers.get("Origin")
        fetch_site = self.headers.get("Sec-Fetch-Site")
        if (self.headers.get_all("Host") != [self.server.origin.removeprefix("http://")]
                or origin not in (None, self.server.origin)
                or fetch_site not in (None, "none", "same-origin")):
            self.error("This endpoint only accepts requests from the current loopback origin.",
                       HTTPStatus.FORBIDDEN, "ORIGIN_FORBIDDEN")
            return False
        if write:
            token = self.headers.get("X-Wafer-Token", "")
            if not token.isascii() or not secrets.compare_digest(token, self.server.token):
                self.error("The local session token is missing or invalid.",
                           HTTPStatus.FORBIDDEN, "TOKEN_INVALID", hint="Reload the current application URL.")
                return False
        return True

    def guard(self, method):
        try:
            method()
        except ConflictError as error:
            code = getattr(error, "code", "INPUT_CONFLICT")
            self.error(str(error), HTTPStatus.CONFLICT, code, getattr(error, "field", None),
                       getattr(error, "hint", "Reload the workspace or resolve the conflict before retrying."),
                       getattr(error, "issues", ()))
        except ValidationError as error:
            status = {"SOURCE_CHANGED": HTTPStatus.CONFLICT, "STALE_PLAN": HTTPStatus.CONFLICT,
                      "STALE_PREVIEW": HTTPStatus.CONFLICT,
                      "SERVER_ERROR": HTTPStatus.INTERNAL_SERVER_ERROR}.get(
                          error.code, HTTPStatus.UNPROCESSABLE_ENTITY)
            self.error(str(error), status, error.code, error.field, error.hint, error.issues)
        except (ConnectionError, TimeoutError):
            pass
        except (ValueError, OSError, RuntimeError) as error:
            LOG.error("Local server operation failed (%s).", type(error).__name__)
            self.error("The local operation could not complete.", HTTPStatus.INTERNAL_SERVER_ERROR,
                       "SERVER_ERROR", hint="Check workspace permissions and retry using the current inputs.")

    def do_GET(self):
        self.guard(self.get)

    def do_POST(self):
        self._sent_error = False
        self._body_bytes_read = None
        self.guard(self.post)
        if self._sent_error and self.close_connection and self._body_bytes_read is None:
            self.discard_rejected_body()

    def discard_rejected_body(self):
        # A client may still be writing the body when it receives an early error.
        # Drain small, unambiguously framed bodies after routing has released its locks.
        lengths = self.headers.get_all("Content-Length", [])
        if len(lengths) != 1 or "Transfer-Encoding" in self.headers:
            return
        length = lengths[0].lstrip("0")
        if not (0 < len(length) <= len(str(MAX_REJECTED_BODY)) and length.isascii() and length.isdecimal()):
            return
        remaining = int(length)
        if remaining > MAX_REJECTED_BODY:
            return

        deadline = monotonic() + REJECTED_BODY_TIMEOUT
        try:
            while remaining:
                timeout = deadline - monotonic()
                if timeout <= 0:
                    break
                self.connection.settimeout(timeout)
                # read1 uses buffered bytes first and performs at most one socket read.
                chunk = self.rfile.read1(remaining)
                if not chunk:
                    break
                remaining -= len(chunk)
        except OSError:
            # The response is already written. A timeout or disconnect ends the drain.
            pass

    def do_OPTIONS(self):
        self.error("Cross-origin requests are disabled.", HTTPStatus.FORBIDDEN, "ORIGIN_FORBIDDEN")

    @property
    def path_only(self):
        return unquote(urlsplit(self.path).path, errors="strict")

    @property
    def workspace(self):
        keys = parse_qs(urlsplit(self.path).query, keep_blank_values=True).get("preset", [""])
        if len(keys) != 1:
            raise ValidationError("Ambiguous preset.", field="preset")
        return self.server.presets.workspace(keys[0])

    def init(self):
        payload = self.workspace.init() | {"token": self.server.token, "ui": {"theme": read_theme()}}
        saved = self.server.presets.saved()
        if saved:
            payload["saved_presets"] = saved
        self.json(payload)

    def get(self):
        if not self.local():
            return
        path = self.path_only
        ws = self.workspace
        if path == "/api/init":
            with ws.locked():
                self.init()
        elif path == "/api/profiles":
            self.json(dict(profiles=profiles()))
        elif path == "/api/modules":
            module = optional_module("extensions")
            if module is None or not hasattr(module, "describe"):
                self.error("The extension module is unavailable.", HTTPStatus.SERVICE_UNAVAILABLE,
                           "MODULES_UNAVAILABLE", hint="Install the extension module and restart the service.")
            else:
                self.extension_reply(module.describe())
        elif path == "/" or path.startswith("/web/"):
            name = "index.html" if path == "/" else path.removeprefix("/web/")
            pieces = name.split("/")
            if not all(part and not part.startswith(".") and re.fullmatch(r"[A-Za-z0-9._-]+", part)
                       for part in pieces):
                self.error("Static file not found.", HTTPStatus.NOT_FOUND, "NOT_FOUND")
                return
            target = safe_child((ws.assets / "web").resolve(), name)
            mime = STATIC_TYPES.get(target.suffix.lower())
            if mime and target.is_file():
                if name == "index.html":
                    data = target.read_bytes()
                    if read_theme() == "light":
                        data = data.replace(THEME_HTML_TAG, THEME_HTML_TAG.replace(b'"dark"', b'"light"'), 1)
                    self.response_headers(HTTPStatus.OK, mime, len(data))
                    self.wfile.write(data)
                else:
                    self.file(target, mime)
            else:
                self.error("Workbench file not found.", HTTPStatus.NOT_FOUND, "NOT_FOUND")
        elif path.startswith("/api/download/"):
            export_id, _, name = path.removeprefix("/api/download/").partition("/")
            with ExitStack() as snapshot:
                with ws.locked():
                    try:
                        ws.delivery_record(export_id, name)
                    except ValidationError as error:
                        self.error(str(error), HTTPStatus.NOT_FOUND, error.code, error.field, error.hint, error.issues)
                        return
                    _, stream, artifact = snapshot.enter_context(ws.checked_artifact(export_id, name))
                try:
                    self.response_headers(HTTPStatus.OK, "application/octet-stream", artifact.size, name)
                    while chunk := stream.read(64 * 1024):
                        self.wfile.write(chunk)
                except OSError:
                    # Headers may already be on the wire. A short body cannot
                    # be mistaken for the promised attachment length.
                    self.close_connection = True
        else:
            self.error("Endpoint not found.", HTTPStatus.NOT_FOUND, "NOT_FOUND")

    def file(self, target, mime, filename=None):
        with target.open("rb") as stream:
            size = target.stat().st_size
            self.response_headers(HTTPStatus.OK, mime, size, filename)
            while chunk := stream.read(64 * 1024):
                self.wfile.write(chunk)

    def body(self, limit):
        lengths = self.headers.get_all("Content-Length", [])
        if self.headers.get("Transfer-Encoding") or len(lengths) != 1 or not lengths[0].isdecimal():
            raise ValidationError("Request needs one valid Content-Length.")
        size = int(lengths[0])
        if size > limit:
            raise ValidationError("Request exceeds the local size limit.")
        # A read either consumes the declared body, reaches EOF, or fails partway.
        # Mark the attempt before entering the buffered reader so none is read twice.
        self._body_bytes_read = 0
        body = self.rfile.read(size)
        self._body_bytes_read = len(body)
        if len(body) != size:
            raise ValidationError("Request body was truncated.")
        return body

    def payload(self, limit=MAX_JSON, *, object_pairs_hook=None):
        if self.headers.get_content_type() != "application/json":
            raise ValidationError("Expected a JSON request body.")
        try:
            return object_value(json.loads(self.body(limit).decode("utf-8"),
                                           object_pairs_hook=object_pairs_hook), "request")
        except (UnicodeError, ValueError, RecursionError) as error:
            if isinstance(error, ValidationError):
                raise
            raise ValidationError("Request body is not valid UTF-8 JSON.") from error

    def uploads(self):
        if self.headers.get_content_type() != "multipart/form-data":
            raise ValidationError("Use multipart/form-data with files fields.", field="files")
        header = self.headers["Content-Type"]
        if not header.isascii() or "\n" in header or "\r" in header:
            raise ValidationError("Invalid multipart header.", field="files")
        data = self.body(MAX_REQUEST)
        message = BytesParser(policy=policy.default).parsebytes(
            b"Content-Type: " + header.encode("ascii") + b"\r\nMIME-Version: 1.0\r\n\r\n" + data
        )
        if not message.is_multipart() or message.defects:
            raise ValidationError("Malformed multipart upload.", field="files")
        entries = []
        for part in message.iter_parts():
            if part.get_param("name", header="content-disposition") != "files":
                continue
            filename = part.get_filename()
            data = part.get_payload(decode=True)
            if not filename or data is None or len(data) > MAX_GDS_BYTES:
                raise ValidationError("Each files part needs a filename and at most 128 MiB.", field="files")
            entries.append((filename, data))
        if not entries:
            raise ValidationError("Select at least one GDS file.", field="files")
        return entries

    def extension_reply(self, result):
        if len(encode(result)) > 256 * 1024:
            self.error("Extension result exceeds the response limit.", HTTPStatus.UNPROCESSABLE_ENTITY,
                       "MODULE_OUTPUT_TOO_LARGE")
            return
        envelope = result if isinstance(result, dict) and "ok" in result else dict(
            ok=True, api_version=1, **({"modules": result} if isinstance(result, list) else {"result": result})
        )
        self.json(envelope)

    def set_theme(self):
        if "?" in self.path:
            raise ValidationError("Theme preferences do not accept query parameters.", field="theme")
        if (self.headers.get_all("Origin") != [self.server.origin]
                or self.headers.get_all("Sec-Fetch-Site") != ["same-origin"]):
            self.error("This endpoint requires the current browser origin.",
                       HTTPStatus.FORBIDDEN, "ORIGIN_FORBIDDEN")
            return
        if len(self.headers.get_all("X-Wafer-Token", [])) != 1:
            self.error("The local session token is missing or invalid.",
                       HTTPStatus.FORBIDDEN, "TOKEN_INVALID")
            return
        if len(self.headers.get_all("Content-Type", [])) != 1:
            raise ValidationError("Expected one JSON Content-Type header.", field="theme")
        payload = self.payload(MAX_THEME_JSON, object_pairs_hook=unique_fields)
        theme = payload.get("theme")
        if payload.keys() != {"theme"} or not isinstance(theme, str) or theme not in THEMES:
            raise ValidationError("Expected exactly one theme field with dark or light.", field="theme")
        try:
            write_theme(theme)
        except (OSError, ValueError, RuntimeError):
            self.error("The local theme could not be saved.", HTTPStatus.SERVICE_UNAVAILABLE,
                       "THEME_PERSISTENCE_FAILED", field="theme")
            return
        self.json({"theme": theme})

    def post(self):
        if not self.local(write=True):
            return
        path = self.path_only
        if path == "/api/ui/theme":
            self.set_theme()
            return
        ws = self.workspace
        if path == "/api/preset":
            key = self.payload().get("preset")
            self.server.presets.workspace(key, create=True)
            self.json({"preset": key})
        elif path == "/api/import":
            entries = self.uploads()
            with ws.locked():
                ws.import_files(entries)
                self.init()
        elif path in ("/api/demo", "/api/demo-silicon", "/api/rescan_inputs"):
            if self.headers.get("Content-Length", "0") != "0":
                self.payload()
            with ws.locked():
                if path in ("/api/demo", "/api/demo-silicon"):
                    ws.demo_inputs(silicon=path == "/api/demo-silicon")
                self.init()
        elif path == "/api/group":
            from .groups import group_action
            from .model import validate_plan

            payload = self.payload()
            with ws.locked():
                catalog, _ = ws.catalog()
                result = group_action(validate_plan(payload.get("plan")), payload, catalog)
            self.json(result)
        elif path == "/api/frame-check":
            from .fill_config import layer_pair
            from .model import source_hash, source_key
            from .readback import frame_status
            from .sources import bound_source

            payload = self.payload()
            raw = source_key(payload.get("raw_source"))
            sha = source_hash(payload.get("source_sha256"))
            layer = layer_pair(payload.get("layer"), "layer")
            try:
                with ws.locked():
                    source = bound_source(ws.inputs, raw, sha)
            except (OSError, ValidationError) as error:
                changed = "changed since" in str(error)
                code = "SOURCE_CHANGED" if changed else "SOURCE_MISSING"
                message = str(error) if isinstance(error, ValidationError) else "GDS cannot be opened."
                raise ValidationError(f"{raw}: {message}", code=code, field="raw_source") from error
            self.json(dict(raw_source=raw, source_sha256=sha, layer=layer, status=frame_status(source, layer)))
        elif path == "/api/desktop/artifact" and hasattr(self.server, "desktop_action"):
            self.json(self.server.desktop_action(ws, self.payload()))
        elif path.startswith("/api/plan/") and path.removeprefix("/api/plan/") in ACTIONS:
            payload = self.payload()
            with ws.locked():
                response = ws.action(path.removeprefix("/api/plan/"), payload)
                if response.get("artifacts") and hasattr(self.server, "desktop_action"):
                    key = next(iter(ws.deliveries))
                    response["desktop_export"] = {"id": key, "directory": str(ws.exports / key)}
            if ws is not self.server.workspace:
                for entry in response.get("artifacts", []):
                    entry["url"] += "?preset=" + ws.root.name
            self.json(response)
        elif path == "/api/modules/run":
            payload = self.payload()
            module = optional_module("extensions")
            if module is None or not hasattr(module, "run"):
                self.error("The extension module is unavailable.", HTTPStatus.SERVICE_UNAVAILABLE,
                           "MODULES_UNAVAILABLE", hint="Install the extension module and restart the service.")
                return
            module_id = payload.get("id")
            if not isinstance(module_id, str) or not re.fullmatch(r"[a-z][a-z0-9_]{0,63}", module_id):
                raise ValidationError("Expected a registered module id.", field="id")
            with ws.locked():
                snapshot = ws.snapshot(payload)
            self.extension_reply(module.run(module_id, snapshot))
        else:
            self.error("Endpoint not found.", HTTPStatus.NOT_FOUND, "NOT_FOUND")
