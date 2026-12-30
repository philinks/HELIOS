"""Local, statically trusted diagnostic modules."""

from copy import deepcopy

from .protocol import ModuleError, encode, envelope, validate_output
from .registry import Registry
from .snapshot import sanitize


def describe():
    registry = Registry()
    try:
        modules = registry.describe(registry.load())
        if len(encode(modules)) > 128 * 1024:
            raise ModuleError("MODULE_OUTPUT_TOO_LARGE", "Module descriptions exceed the output limit.",
                              "Reduce the size of the reviewed declarations.")
        return envelope(modules=modules)
    except ModuleError as error:
        return envelope(error=error)


def run(module_id, snapshot):
    registry = Registry()
    try:
        order = registry.execution_order(module_id, registry.load())
        data = sanitize(snapshot)
        for key in order:
            try:
                result = registry.trusted[key][0](deepcopy(data))
            except Exception:
                raise ModuleError("MODULE_RUN_FAILED", f"Diagnostic {key} failed.",
                                  "Check the reviewed callable with a local version 1 snapshot.") from None
            result = validate_output(result)
        return envelope(result=result)
    except ModuleError as error:
        return envelope(error=error)
