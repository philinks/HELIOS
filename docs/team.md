# Multi-Agent & Team Collaboration Guide

**[English](team.md)** · **[简体中文](team.zh-CN.md)**

> **Positioning:** HELIOS arranges existing GDS dies on a wafer. It
> handles placement, layout checks and wafer-level GDS export. Device design
> and optical simulation are outside its scope.
>
> **Optional workflow:** A single user can run HELIOS locally with **no
> AI** at all. This guide describes an optional way for **external** coding or
> automation agents to collaborate around the project. HELIOS does
> **not** include a built-in team orchestrator, built-in MCP server, or vendor
> lock-in to any specific model provider.

## 1. Roles, Boundaries & Dependencies

| Role | Responsibility | Write Scope | Execution Order |
| --- | --- | --- | --- |
| Coordinator | Freezes input GDS hashes, wafer/platform constraints, and acceptance criteria; resolves conflicts; selects single writer | Shared brief / acceptance log | Serial start → final gate |
| Strategy Worker A | Runs candidate strategy `family_center` in an **isolated workspace** | Isolated workspace `ws-family/` only | Parallel with Worker B |
| Strategy Worker B | Runs candidate strategy `wide_center` in an **isolated workspace** | Isolated workspace `ws-wide/` only | Parallel with Worker A |
| Reviewer | Compares both outputs under identical criteria (compliance, coverage, used/remaining area, unplaced dies) | Read-only on worker outputs; writes comparison report | Serial after A & B |
| Final Writer | Applies winning plan to the **single canonical workspace**, re-previews, exports bundle | Canonical workspace `ws-release/` only | Serial after Reviewer |
| Verifier | Runs built-in `verify` readback and coordinates separate external geometry checks | Read-only on export bundle | Serial after Final Writer |
| Human Approver | Reviews visual layout, metrics, limitations, and signs off | Sign-off record | Final gate |

**Rule of thumb:** Never let two agents write to the same workspace or source
directory simultaneously. Use separate workspaces for parallel trials and one
designated writer for export.

## 2. Privacy & Credential Boundaries

- Keep absolute local paths, hostnames, usernames, and session tokens out of
  shared prompts, logs, screenshots, and repository files.
- Never submit proprietary GDS files, foundry PDK decks, or internal rules to
  third-party cloud agents without explicit authorization.
- `X-Wafer-Token` stays strictly in local loopback memory
  (`http://127.0.0.1:<port>/`); never echo or log tokens.
- External agents must call only documented CLI commands and the restricted
  loopback runner (`python -m wafer_studio.agent`, no redirects).

## 3. Workflow A — Existing GDS to Verified Full-Wafer Export

### Step 1: Freeze Inputs & Constraints (Coordinator)

Prepare a clean input folder containing existing single-top-cell `.gds` files
and record relative POSIX paths and SHA-256 hashes. Freeze:

- Wafer settings: `diameter_mm`, `edge_exclusion_mm`, `gap_um`
- Optional platform preset, keepouts, and access corridors
  (`generic`, `sin`, `sio2`, `soi`, `inp`, `ln`, `hybrid`)
- Optional fill settings (`plan.fill.*`) and style metadata (`plan.styles`)
- Mode (`once`, `fill`, or `balanced` — distinct from `plan.fill.enabled`) and comparison metrics

### Step 2: Parallel Strategy Trials (Isolated Workspaces, Two Terminals Each)

Copy the **exact same frozen input GDS tree** into both `<ws-family>` and
`<ws-wide>` before starting, and confirm identical `raw_source` +
`source_sha256` entries via `GET /api/init` or `POST /api/rescan_inputs`.

`python -m wafer_studio serve` stays running in the foreground. Start each
server in one terminal, then execute `wafer_studio.agent` in a **second
terminal**:

```powershell
# Terminal A1 (keep running):
.\.venv\Scripts\python.exe -I -B -m wafer_studio serve --workspace "<ws-family>" --no-browser
# Terminal A2 (run after A1 prints http://127.0.0.1:<portA>/):
.\.venv\Scripts\python.exe -I -B -m wafer_studio.agent --url "http://127.0.0.1:<portA>/" --request "<job-family.json>"

# Terminal B1 (keep running):
.\.venv\Scripts\python.exe -I -B -m wafer_studio serve --workspace "<ws-wide>" --no-browser
# Terminal B2 (run after B1 prints http://127.0.0.1:<portB>/):
.\.venv\Scripts\python.exe -I -B -m wafer_studio.agent --url "http://127.0.0.1:<portB>/" --request "<job-wide.json>"
```

Example `job-family.json` (use `"strategy": "wide_center"` for Worker B):

```json
{
  "api_version": 1,
  "action": "arrange",
  "profile": "soi",
  "strategy": "family_center",
  "mode": "fill"
}
```

Each worker returns the candidate `plan`, `base_sha256`, `issues`, and `stats`.

### Step 3: Identical-Criteria Comparison (Reviewer)

| Criterion | `family_center` | `wide_center` | Notes |
| --- | --- | --- | --- |
| Source hashes match frozen list? | `[yes/no]` | `[yes/no]` | Must match verbatim |
| Blocking issues (`outside`, `overlaps`, `gap_violations`, `platform_violations`) | `[count]` | `[count]` | Export requires all `0` |
| `placed` / `unplaced` dies | `[p / u]` | `[p / u]` | Record reason for unplaced |
| `safe_area_um2` / `used_area_um2` / `remaining_area_um2` | `[mm²]` | `[mm²]` | `null` if invalid |
| BBox `utilization` (`U / S`) | `[%]` | `[%]` | Distinct from fill ratio |
| Fill `coverage.original_ratio` / `fill_ratio` / `union_ratio` | `[% or N/A]` | `[% or N/A]` | Measured when fill runs |

### Step 4: Single-Writer Preview & Export

Only the Final Writer opens `<ws-release>`, applies the chosen `plan` with its
current `base_sha256`, runs **Preview** to get a fresh `preview_sha256`, and
exports `wafer.gds`, `layout.wafer.json`, `placements.csv`, and `manifest.json`.

### Step 5: Readback, Separate Geometry Verification & Human Sign-Off

```powershell
# Built-in manifest/artifact verifier (project code):
.\.venv\Scripts\python.exe -I -B -m wafer_studio verify "<ws-release>\exports\<export_id>\manifest.json"
```

Do **not** treat `wafer_studio verify` as independent third-party geometry
sign-off: it is the project's own readback checker. For independent geometry
verification, inspect `wafer.gds`, `placements.csv`, and source GDS files using
a **separate** external script or EDA tool (for example, direct KLayout
readback verifying top cells, bounding boxes, minimum gap, safe-circle corners,
and inverse-transform layer XOR without importing HELIOS's planner).

### Stale Digests, Conflicts & Rework

| Condition | Code / HTTP | Recovery |
| --- | --- | --- |
| Draft changed since read | `STALE_PLAN` (`409`) | Fetch latest `base_sha256`, reapply cleanly |
| Changed after preview | `STALE_PREVIEW` (`409`) | Re-run `preview` for fresh `preview_sha256` before `export` |
| Input GDS modified on disk | `SOURCE_CHANGED` (`409`) | Stop export; restore original GDS or re-freeze hashes |
| Blocking rule violation | `422` (`ROTATION_FORBIDDEN`, `KEEPOUT`, `ACCESS_BLOCKED`, `FILL_INVALID`, `LAYER_CONFLICT`, etc.) | Return offending IDs to Final Writer; fix → re-check → re-preview → re-verify |
| Readback mismatch | `READBACK_MISMATCH` | Discard bundle and escalate to Coordinator |

## 4. Workflow B — Secondary Development & Extension Collaboration

1. **Developer (Code Writer):** Owns only assigned module paths (e.g.,
   `wafer_studio/extensions/` and matching tests), keeping `api_version: 1`
   explicit static registration without bypassing core validation, privacy,
   export, or readback gates.
2. **Test Role:** Runs `tests/extensions/` and `tests/core/` plus negative
   cases (duplicate ID, missing dependency, cycle, incompatible `api_version`,
   disabled module call, reloading legacy `schema_version: 1` plans).
3. **Clean-Room Blind Tester (Fresh Session):** Starts from an isolated copy
   containing only the public repository and docs—no prior conversation history
   or private briefs—to verify an external user/agent can inspect, extend, run,
   trigger an intentional failure, and recover.
4. **Rollback Verification:** Disable/remove the added extension source and
   registry entry, run `python -m wafer_studio.extensions doctor`, reopen legacy
   plans, and confirm unrelated outputs remain unchanged.

## 5. Copy-Paste Templates

### Role-Assignment Prompt

```text
Role: <Strategy Worker A | Reviewer | Final Writer | Verifier | Developer>
Scope: HELIOS is a wafer layout and die placement tool (not device design or optical simulation).
Allowed write path: <single isolated directory or module path>
Forbidden: Do not touch other workspaces, modify source GDS files, log tokens, or commit local absolute paths.
Inputs (frozen): <relative paths + SHA-256 + wafer/platform/fill parameters>
Required output: JSON/Markdown summary matching the handoff template. Report blockers instead of guessing.
```

### Task Brief

```markdown
## Task Brief: <short title>
- Goal: <one sentence>
- Input manifest: <relative .gds paths + sha256>
- Constraints: diameter=<mm>, edge_exclusion=<mm>, gap=<um>, profile=<id>, mode=<once|fill>, fill=<on|off>
- Allowed write path: `<relative dir>`
- Acceptance: zero blocking issues, fresh preview_sha256, verify exits 0, separate geometry check recorded.
```

### Handoff & Acceptance

```markdown
## Handoff: <from> -> <to>
- Workspace label: `<no absolute user path>`
- Versions: `schema_version=1`, `api_version=1`
- `base_sha256` / `preview_sha256`: `<hash>` / `<hash or none>`
- Artifacts: `<wafer.gds, layout.wafer.json, placements.csv, manifest.json>`
- Metrics: placed=`<n>`, unplaced=`<n>`, safe=`<mm2>`, used=`<mm2|null>`, remaining=`<mm2|null>`, bbox_util=`<%|null>`, fill_union=`<%|N/A>`
- Known issues / unverified items: `<list>`
```

See also: [Architecture](architecture.md) ·
[API & CLI Reference](api-and-cli.md) ·
[Agent Operation Guide](agents/README.md) ·
[Diagnostic Extensions Guide](extensions/README.md) ·
[Contributing](../CONTRIBUTING.md)
