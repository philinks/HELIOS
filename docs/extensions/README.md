# Maintain local diagnostic modules

[简体中文](README.zh-CN.md) · [Development Skill](../../skills/wafer-studio-dev/SKILL.md) · [Contributing](../../CONTRIBUTING.md)

HELIOS handles wafer placement of existing GDS dies. Diagnostic modules analyze validated placement geometry and show bilingual rows in **Modules & Diagnostics**. The development CLI manages the registered diagnostic set in a writable source copy.

Use `wafer_studio/extensions/` for read-only diagnostics and `web/js/extensions.js` for panels, commands and overlays. The similarly named `wafer_studio/extend/` is a separate tool for lengthening GDS ports.

## Trust and compatibility

The [static function table](../../wafer_studio/extensions/trusted.py) defines eligible callables and reviewed descriptors. [The registry](../../wafer_studio/extensions/registry.json) stores only IDs and enabled flags. Treat every imported callable and its callees as trusted Python source. A callable has the process's Python privileges. Its invocation gets an independent copy of allowed JSON fields, such as wafer settings, rotated bounding boxes and safe IDs. Source paths, tags, column display names, tokens and workspace handles stay outside that interface. Use pure calculations from the supplied snapshot and review imports for side effects.

Registry and snapshot major versions must equal 1. Older `schema_version: 1` plans can omit platform, fill and styles. The engine normalizes them to generic, fill disabled and default styles. Registry changes are serialized, validated and atomically replaced. A failed change preserves the previous file. CLI registration starts disabled, and enablement requires enabled prerequisites. Core modules remain enabled. Disable enabled dependents before disabling a module. Remove dependent registrations before removing their prerequisite. A diagnostic run validates the entire graph and executes the requested callable's dependencies first, once each. The callables get separate copies of the same snapshot. Only the requested result is returned.

GET `/api/modules` discovers descriptors. POST `/api/modules/run` accepts an ID, plan and base digest under the loopback origin and session token. The server rechecks the plan against real source geometry. The workbench renders rows as text and disables actions for disabled modules. HTTP exposes discovery and execution of eligible IDs only. To alter the registry, work from a source copy with the local CLI. New or changed Python imports take effect after service restart. Refresh the page to rediscover registered or enabled modules.

## Coordinates and HTTP requests

The wafer center is the origin. Positive x points right and positive y points up. Each chip's `x, y` is the center of its rotated bounding box. Its `w, h` already reflect the current orientation. All four values are in µm. The `rot` field counts quarter turns. Do not swap the dimensions again. Diagnostics can run on an empty plan, so handle an empty `chips` list. Success here does not guarantee a valid export.

Start the local service, save the following as `inspect_snapshot.py` in a development copy and run `python -B inspect_snapshot.py PORT` in a second terminal using the printed port. This reads the saved plan. For unsaved edits, supply the edited `plan` with its original `base_sha256`. On `STALE_PLAN`, reload and reconcile the changes. Keep the token in memory only.

In an offline copy with a supported Python and the dependencies already installed, use `$py = 'python'` in place of the virtual environment path below and work from the source root. Registry commands reserialize JSON. Compare parsed states after rollback or restore a backup if byte identity matters.

```python
from http.client import HTTPConnection
import json, sys

port = int(sys.argv[1])
http = HTTPConnection("127.0.0.1", port, timeout=30)
http.request("GET", "/api/init")
state = json.load(http.getresponse())
payload = {k: state[k] for k in ("plan", "base_sha256")}
payload["id"] = "snapshot_geometry"
headers = {"Origin": f"http://127.0.0.1:{port}",
           "Content-Type": "application/json", "X-Wafer-Token": state["token"]}
http.request("POST", "/api/modules/run", json.dumps(payload), headers)
response = http.getresponse()
reply = json.load(response)
http.close()
if response.status != 200 or not reply["ok"]:
    raise SystemExit(reply.get("error", response.status))
print(reply["result"]["rows"])
```

## Add a diagnostic in a development copy

Run these from the repository root with the isolated Python from [setup](../build-and-troubleshooting.md). First inspect core and optional dependencies and save a **private** copy of the baseline manifest.

```powershell
$py = '.\.venv\Scripts\python.exe'
& $py -B -m wafer_studio.extensions list
& $py -B -m wafer_studio.extensions doctor
```

1. Create `wafer_studio/extensions/occupied_columns.py` with the following implementation.

```python
from .diagnostics import row


def occupied_columns(snapshot):
    columns = {box["id"] for box in snapshot["col_boxes"]}
    occupied = {chip["col_id"] for chip in snapshot["chips"]} & columns
    return {"rows": [row("occupied_columns", "Occupied columns", "有芯片的列", len(occupied))]}
```

2. In `wafer_studio/extensions/trusted.py` add `from .occupied_columns import occupied_columns`. Add this entry inside `TRUSTED`. The `entry` string is discovery metadata. The callable reference supplies execution.

```python
"occupied_columns": diagnostic(
    "wafer_studio.extensions.occupied_columns:occupied_columns", occupied_columns,
    "Occupied columns", "有芯片的列", requires=("snapshot_geometry",),
),
```

3. Run `register` to add the ID to `registry.json`, then enable it. Carry both labels in the declaration and in each result row. The shared workbench displays them without a JavaScript edit. Add a targeted regression in `tests/extensions/` for an occupied and empty column and the disabled module. Run the sample with a snapshot file such as this one.

```json
{
  "schema_version": 1,
  "wafer": {"diameter_mm": 100, "edge_exclusion_mm": 3, "gap_um": 100},
  "chips": [{"id": "chip-1", "x": 0, "y": 0, "w": 1000, "h": 2000, "rot": 0, "col_id": "col-1"}],
  "col_boxes": [{"id": "col-1", "x0": -500, "y0": -1000, "x1": 500, "y1": 1000}],
  "stats": {"placed": 1}
}
```

```powershell
& $py -B -m wafer_studio.extensions register occupied_columns
& $py -B -m wafer_studio.extensions enable occupied_columns
& $py -B -m wafer_studio.extensions doctor
& $py -B -m wafer_studio.extensions run occupied_columns --input '.\snapshot.json'
```

4. Restart `serve`, open the startup URL, arrange examples, expand **Modules & Diagnostics**, and click **Run**. Compare the result with the visible columns. Switch languages and confirm the row and module labels. The built-in `column_balance` reports column chip counts, the vertical span of occupied chip bounding boxes, the difference between the tallest and shortest **occupied** columns and guidance for empty columns. Unassigned chips have their own count. Long column lists show a bounded subset with an additional-column count.

## Migrate, disable, remove and recover

To test API incompatibility before registration, set `api_version=2` on the new declaration, run `register`, and compare the manifest bytes. Expect `MODULE_API_VERSION`. For a registered diagnostic, make the same change in the development copy and run `doctor` to check detection. Restore the declaration and restart the service after correcting Python source. Keep `api_version=1` when only behavior or metadata changes within the same contract. Increment the module's `version` for reviewed changes. For a new major in the future, migrate the manifest and consumers with the matching runtime before enabling the new declarations.

```powershell
& $py -B -m wafer_studio.extensions disable occupied_columns
& $py -B -m wafer_studio.extensions run occupied_columns --input '.\snapshot.json'
& $py -B -m wafer_studio.extensions remove occupied_columns
```

The disabled run returns `MODULE_DISABLED`. Reload the browser and verify the button is disabled before removal. After removal, reload and verify it is absent. Delete the module file, its static import and table entry, and any tests that exercised only the removed behavior. Restart and run regressions. To recover an intentionally changed copy, restore the reviewed source and matching manifest from the same revision. If a process was interrupted during an edit, inspect the adjacent registry lock and clear it only after confirming the editor has stopped. Run `doctor` before further changes.

The CLI reports one UTF-8 JSON envelope with `ok,api_version,modules,result,error` for commands that operate on the registry. Errors include `code,message,hint`. `MODULE_DEPENDENCY_MISSING`, `MODULE_DEPENDENCY_CYCLE`, `MODULE_DEPENDED_ON`, `MODULE_CORE_REQUIRED` and `REGISTRY_API_VERSION` identify the condition to resolve. Functions return `{rows:[{key,labels:{en,zh},value,unit}]}`. Rows use unique keys, printable labels, scalar JSON values, and text or null units. The engine limits results to 512 rows and 128 KiB, with an additional HTTP envelope limit.

## Core code map and regression

| Work | Actual entry points | Verification |
| --- | --- | --- |
| Strategy selection | [Model strategy enum and validation](../../wafer_studio/model.py), [`arrange.seed_widths`, `arrange.solve_once`, `arrange.arrange`](../../wafer_studio/arrange.py), [`Workspace.action`](../../wafer_studio/workspace.py) | Add the strategy to core and UI selection. Re-evaluate every candidate with real source sizes and current platform constraints. Compare coverage and check failures. |
| Placement mode | [`Workspace.action`](../../wafer_studio/workspace.py), [`arrange.arrange`](../../wafer_studio/arrange.py), [job CLI](../agents/README.md) | Keep the `once` and `fill` behavior compatible. Balanced Mix seeks source coverage and then more even repeat counts. Check placed counts by relative source path and hash, geometry constraints, and exported source mapping. Mode remains an arrangement request option. |
| Mandatory validation | [`Workspace.evaluate` and `Workspace.snapshot`](../../wafer_studio/workspace.py), [`geometry.evaluate` and `Evaluation.require_valid`](../../wafer_studio/geometry.py) | Additive core checks may reject more cases. Keep existing validation, source identity, token and privacy controls in force. |
| Preview, export and readback | [`Workspace.publish`](../../wafer_studio/workspace.py), [`artifacts.build_gds`, `run_preview`, `write_export`, `verify_export`](../../wafer_studio/artifacts.py), [`gds.inspect_gds`](../../wafer_studio/gds.py) | Keep staging and all readback gates. Produce any new derivative only after verification, with explicit artifact and manifest integration. |

```powershell
& $py -B -m unittest discover -s tests/extensions -v
& $py -B -m unittest discover -s tests/agent -v
& $py -B -m unittest discover -s tests/core -v
```

Reopen a saved legacy plan before and after changing optional modules. Compare normalized plan, arrangement statistics, preview digest and exported GDS, plan and CSV hashes under the same inputs. Run [bundle verification](../agents/README.md) on each export and record any differences. For division of responsibility and clean-copy review, see the [team guide](../team.md).
