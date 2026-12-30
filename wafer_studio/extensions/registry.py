"""Load and atomically edit the static module registration manifest."""

from contextlib import contextmanager
from copy import deepcopy
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile

from .protocol import API_VERSION, IDENTIFIER, ModuleError, encode, labels_valid, read_json
from .trusted import TRUSTED

MANIFEST = Path(__file__).with_name("registry.json")
MAX_MODULES = 128


def registry_error():
    return ModuleError("REGISTRY_INVALID", "Invalid module registration manifest.",
                       "Restore the reviewed registry.json from the development copy.")


class Registry:
    def __init__(self, path=MANIFEST, trusted=TRUSTED):
        self.path = path
        self.trusted = trusted

    def descriptor(self, module_id):
        if module_id not in self.trusted:
            raise ModuleError("MODULE_UNKNOWN", f"Unknown trusted module: {module_id}.",
                              "Review the implementation and add a static entry in trusted.py.")
        handler, metadata = self.trusted[module_id]
        if type(metadata["api_version"]) is not int or metadata["api_version"] != API_VERSION:
            raise ModuleError("MODULE_API_VERSION", f"Module {module_id} targets an incompatible API.",
                              "Migrate the module to API version 1 and rerun doctor.")
        requires = metadata["requires"]
        if (not callable(handler) or metadata["kind"] != "diagnostic" or not labels_valid(metadata["labels"])
                or not re.fullmatch(r"\d+\.\d+\.\d+", metadata["version"])
                or not all(isinstance(dep, str) and IDENTIFIER.fullmatch(dep) for dep in requires)
                or len(requires) != len(set(requires))):
            raise registry_error()
        return metadata

    def load(self):
        try:
            body = read_json(self.path, 64 * 1024)
        except (OSError, ValueError, RecursionError):
            raise registry_error() from None
        if type(body) is not dict or body.keys() != {"api_version", "modules"}:
            raise registry_error()
        if type(body["api_version"]) is not int or body["api_version"] != API_VERSION:
            raise ModuleError("REGISTRY_API_VERSION", "Unsupported registry API version.",
                              "Restore a version 1 manifest or migrate it with the matching software version.")
        rows = body["modules"]
        if type(rows) is not list or len(rows) > MAX_MODULES:
            raise registry_error()
        states = {}
        for row in rows:
            if type(row) is not dict or row.keys() != {"id", "enabled"} or type(row["enabled"]) is not bool:
                raise registry_error()
            key = row["id"]
            if not isinstance(key, str) or not IDENTIFIER.fullmatch(key):
                raise registry_error()
            if key in states:
                raise ModuleError("MODULE_DUPLICATE", f"Duplicate registered module: {key}.",
                                  "Keep exactly one manifest row per module id.")
            states[key] = row["enabled"]
        return states

    def validate(self, states):
        if len(states) > MAX_MODULES:
            raise registry_error()
        descriptors = {key: self.descriptor(key) for key in states}
        for key, (_, metadata) in self.trusted.items():
            if metadata["core"] and not states.get(key):
                raise ModuleError("MODULE_CORE_REQUIRED", f"Core module {key} must be registered and enabled.",
                                  "Restore its enabled row in registry.json.")
        order, active, complete = [], set(), set()

        def visit(key):
            if key in complete:
                return
            if key in active:
                raise ModuleError("MODULE_DEPENDENCY_CYCLE", f"Module {key} is in a dependency cycle.",
                                  "Break the cycle in trusted.py before changing the manifest.")
            active.add(key)
            for dep in descriptors[key]["requires"]:
                if dep not in states:
                    raise ModuleError("MODULE_DEPENDENCY_MISSING", f"Module {key} requires {dep}.",
                                      "Register the dependency first.")
                visit(dep)
                if states[key] and not states[dep]:
                    raise ModuleError("MODULE_DEPENDENCY_DISABLED", f"Module {key} requires enabled module {dep}.",
                                      "Enable the dependency first.")
            active.remove(key)
            complete.add(key)
            order.append(key)

        for key in states:
            visit(key)
        return order

    def describe(self, states):
        return [dict(id=key, enabled=states[key], **deepcopy(self.descriptor(key))) for key in self.validate(states)]

    def execution_order(self, module_id, states):
        order = self.validate(states)
        self.require_registered(module_id, states)
        if not states[module_id]:
            raise ModuleError("MODULE_DISABLED", f"Module {module_id} is disabled.", "Enable it in the development copy.")
        needed = {module_id}
        for key in reversed(order):
            if key in needed:
                needed.update(self.descriptor(key)["requires"])
        return [key for key in order if key in needed]

    def require_registered(self, key, states):
        if not isinstance(key, str) or not IDENTIFIER.fullmatch(key):
            raise ModuleError("MODULE_ID_INVALID", "Expected a module identifier.",
                              "Specify a lowercase registered id, for example column_balance.")
        self.descriptor(key)
        if key not in states:
            raise ModuleError("MODULE_NOT_REGISTERED", f"Module {key} is not registered.",
                              "Register the module in a development copy before enabling or running it.")

    @contextmanager
    def editing(self):
        lock = self.path.with_suffix(".lock")
        try:
            lock.mkdir()
        except FileExistsError:
            raise ModuleError("REGISTRY_BUSY", "Another module edit holds the registry lock.",
                              "Retry after the edit finishes. After an interrupted edit, inspect the lock before clearing it.") from None
        try:
            yield
        finally:
            lock.rmdir()

    def change(self, action, key):
        root = self.path.parents[2]
        if not (root / "pyproject.toml").is_file() or not (root / "web" / "index.html").is_file():
            raise ModuleError("REGISTRY_DEVELOPMENT_ONLY", "Module management needs a source checkout.",
                              "Use a writable development copy containing pyproject.toml and web/index.html.")
        with self.editing():
            states = self.load()
            self.validate(states)
            if action == "register":
                if not isinstance(key, str) or not IDENTIFIER.fullmatch(key):
                    raise ModuleError("MODULE_ID_INVALID", "Expected a module identifier.",
                                      "Specify a lowercase id listed in trusted.py.")
                self.descriptor(key)
                if key in states:
                    raise ModuleError("MODULE_DUPLICATE", f"Module {key} is already registered.",
                                      "Use enable or disable to change its state.")
                states[key] = False
            else:
                self.require_registered(key, states)
                if action in ("disable", "remove"):
                    self.check_removable(action, key, states)
                if action == "remove":
                    del states[key]
                else:
                    states[key] = action == "enable"
            modules = self.describe(states)
            self.commit(states)
            return modules

    def check_removable(self, action, key, states):
        if self.descriptor(key)["core"]:
            raise ModuleError("MODULE_CORE_REQUIRED", f"Core module {key} must remain enabled.",
                              "Keep the built-in module in the registry.")
        for other, enabled in states.items():
            if key in self.descriptor(other)["requires"] and (enabled or action == "remove"):
                raise ModuleError("MODULE_DEPENDED_ON", f"Module {other} still requires {key}.",
                                  "Disable enabled dependents first and remove their registrations before removing the dependency.")
        if action == "remove" and states[key]:
            raise ModuleError("MODULE_STILL_ENABLED", f"Module {key} is still enabled.",
                              "Disable the module before removing its registration.")

    def commit(self, states):
        data = dict(api_version=API_VERSION, modules=[dict(id=key, enabled=enabled) for key, enabled in states.items()])
        staged = None
        try:
            with NamedTemporaryFile(dir=self.path.parent, prefix=".modules-", delete=False) as stream:
                staged = Path(stream.name)
                stream.write(encode(data) + b"\n")
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(staged, self.path)
        finally:
            if staged is not None:
                staged.unlink(missing_ok=True)
