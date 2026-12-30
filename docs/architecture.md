# Architecture & Code Map

**[English](architecture.md)** · **[简体中文](architecture.zh-CN.md)**

HELIOS runs a single local Python + KLayout engine and static bilingual
web workbench shared by both browser mode and the optional Rust + Tauri v2
Windows desktop wrapper. All runtime traffic stays on `127.0.0.1` with no cloud
backend or external CDN assets.

## 1. System Diagram

```mermaid
flowchart LR
    subgraph Desktop["Desktop Shell (desktop/)"]
        Tauri["Tauri v2.13.1 Host (src/main.rs)"]
    end

    subgraph Web["Static Workbench (web/)"]
        UI["HTML / CSS / ES Modules"]
        Tree["Catalog Directory Tree"]
        Canvas["HiDPI Canvas + SVG Hit Layer"]
        Legend["Full Interactive Legend"]
    end

    subgraph Engine["Local Python Engine (wafer_studio/)"]
        Server["server.py (Loopback HTTP + Token)"]
        WSMod["workspace.py (Atomic Save & Lock)"]
        Model["model.py & platforms.py"]
        Sources["sources.py (Hash-Bound GDS & Contours)"]
        Arrange["arrange.py & geometry.py"]
        GDS["gds.py & artifacts.py (Export & Readback)"]
        Fill["fill/ (Generation, Coverage & GDS Clearance)"]
        Ext["extensions/ & agent/"]
    end

    KLayout["klayout.db 0.30.8 (GPL-3.0-or-later)"]
    WS["Isolated Workspace (inputs, plan.json, exports)"]

    Tauri -->|"spawn loopback + stdin lifetime"| Server
    Tauri -->|"WebView2 http://127.0.0.1:<port>/"| UI
    UI -->|"Same-origin JSON + X-Wafer-Token"| Server
    Server --> WSMod
    WSMod --> Model
    WSMod --> Sources
    WSMod --> Arrange
    WSMod --> GDS
    GDS --> Fill
    WSMod --> Ext
    Sources --> KLayout
    GDS --> KLayout
    Fill --> KLayout
    WSMod --> WS
```

## 2. Module Map

| Area | Files | Responsibility |
| --- | --- | --- |
| CLI & launcher | `wafer_studio/__main__.py`, `install.cmd`, `start.cmd` | `serve`, `demo`, `verify`, `restore`, isolated `.venv` install (`requirements.lock`), Windows launchers |
| Plan & platform schema | `wafer_studio/model.py`, `wafer_studio/platforms.py`, `wafer_studio/fill_config.py`, `wafer_studio/groups.py` | `schema_version: 1` validation, POSIX relative `.gds` keys, SHA-256 binding, 7 editable presets, fill config normalization, `plan.styles` & per-chip overrides, rigid `plan.groups` transforms |
| GDS reader | `wafer_studio/sources.py` | Link/reparse-point blocking, 128 MiB limit, GDSII header & single non-empty top-cell checks, hash-bound reads, contour cache (`MAX_CONTOUR_POINTS = 40_000`) |
| Placement & checks | `wafer_studio/arrange.py`, `wafer_studio/geometry.py`, `wafer_studio/readback.py` | `family_center` / `wide_center` strategies (`once` / `fill` / `balanced`), dynamic common DBU grid, keepout/street/access/column validation, area accounting, column spacing readback & frame-check hints |
| Port extension helper | `wafer_studio/extend/__main__.py` | Creates a new verified GDS with straight extensions at declared horizontal ports (`--input`, `--output`, `--ports`, `--target-width-um`) for re-import |
| Assembly & readback | `wafer_studio/gds.py`, `wafer_studio/artifacts.py` | Empty-layout GDS assembly, preserved hierarchy & layers, non-colliding auxiliary outlines (`900/0` and `901/0` in examples), optional auxiliary title `TEXT`, preview digest, 4-file export & readback |
| Workspace & HTTP | `wafer_studio/workspace.py`, `wafer_studio/server.py` | File locking, atomic plan writes, strict loopback origin/host checks, `X-Wafer-Token` session protection, single-export download allowlist |
| Mask dummy fill | `wafer_studio/fill/{engine,patterns,validate,clearance}.py` | Tiled `horizontal` / `vertical` / `diagonal` / `staggered` generation, sliver filtering, coverage accounting, and complete-edge clearance verification of the written GDS |
| Extensions & automation | `wafer_studio/extensions/`, `wafer_studio/agent/` | Static trust-root module registry (`snapshot_geometry`, `column_balance`), loopback job runner (`--url`, `--request`) |
| Web workbench | `web/index.html`, `web/css/studio.css`, `web/js/*.js`, `web/brand/*.svg` | Zero-dependency ES-module UI, zero-font pure-path HELIOS brand SVGs, group & spacing controls (`groups.js`, `features.js`), 20-color collision-free palette, full legend drawer, dynamic EN ↔ ZH-CN re-translation, local UI extension slots |
| Desktop wrapper | `desktop/src/main.rs`, `desktop/Cargo.toml`, `desktop/Cargo.lock`, `scripts/build-desktop.ps1` | Tauri `2.13.1` / `tauri-build 2.8.1` launcher binding Python stdin lifetime, WebView2 profile scoped under `<workspace>/.webview` |
| Examples & audits | `examples/`, `scripts/audit/`, `tests/` | 14 parametric synthetic GDS dies, `catalog.json`, core/UI/fill/extension/agent tests, independent readback & reproducibility scripts |

## 3. Data Flow & Integrity Rules

- **Action pipeline:** `server.Handler` → `Workspace.action` →
  `validate_plan` / `freeze_devices` / `bound_sources` / `geometry.evaluate`.
- **Preview & export pipeline:** `artifacts.build_gds` → `gds.assemble` →
  optional `fill.process` → `gds.inspect_gds` → optional `fill.inspect_gds`.
  Export then writes `wafer.gds`, `layout.wafer.json`, `placements.csv`, and
  `manifest.json` inside a staging directory, runs `verify_export`, and commits
  atomically.
- **Fill clearance:** Round the requested clearance up to a whole output DBU.
  A positive target uses `+3 DBU` of extra generation allowance on the first
  attempt. A source-to-fill clearance shortfall can trigger a rebuild from the
  unfilled source with `+6` and then `+12 DBU`. The complete edges of the
  written GDS are checked against the rounded target. Zero clearance permits
  boundary contact and forbids positive-area intrusion. Failed candidates
  are withheld from export.
- **Coordinate system & grid:** Origin `(0, 0)` at wafer center, **X right,
  Y up**, geometry in `µm` (browser UI flips Y). Effective radius is
  `R_um = (diameter_mm / 2 - edge_exclusion_mm) * 1000`. Output DBU defaults to
  `0.001 µm` (automatically refined to a common divisor grid such as
  `0.0005 µm` if required by mixed inputs). Placement translations snap to the
  nearest output grid point (at most `0.5 DBU` shift). Both nominal and actual
  centers are recorded and verified.
- **Auxiliary outlines** mark the physical wafer and usable region on separate, collision-free layers. Circular paths retain 2048 vertices. A flat joins the endpoints of the major arc. In field mode the usable path is the centred rectangle. The engine checks bodies, streets, access corridors and columns.
- **Left-sidebar catalog tree:** Preserves real POSIX relative paths under the
  input root (`SiN/`, `SiO2/`, `SOI/`, `InP/`, `Lithium-Niobate/`, `Hybrid/`).
  Same-basename or same-hash files at distinct paths remain separate entries.
- **No destructive GDS mutation:** Hierarchy, layers, and original orientation
  are preserved without implicit mirroring. Color and tag metadata stay
  strictly in JSON and UI.

## 4. Workbench state and delivery

- `web/js/theme.js` and `wafer_studio/ui_preferences.py` manage the current user’s theme. The desktop startup page and workbench read the same preference. Theme changes leave placement coordinates and exports untouched.
- `web/js/shortcuts.js` handles focus, input composition, dialogs and gestures. Filtering changes which catalog entries are visible. Batch operations use visible selections and check the original paths and file digests.
- `wafer_studio/workspace.py` checks the draft revision under the workspace lock. The UI discards late responses that no longer match the current edit.
- `wafer_studio/example_history.py` identifies earlier public examples. A matching filename alone cannot establish identity when restoring a layout.
- `wafer_studio/spacing.py` handles selected-layer clearance. At retrieval time, the service checks the four artifacts and source inputs again before delivering a snapshot of the requested file. `desktop/windows.py` handles native file actions.

See also: [Platforms, Fill & Area](platforms-and-fill.md) ·
[API & CLI Reference](api-and-cli.md) ·
[Build, Timings & Troubleshooting](build-and-troubleshooting.md) ·
[Multi-Agent Collaboration](team.md) ·
[Agent Operation Guide](agents/README.md) ·
[Diagnostic Extensions Guide](extensions/README.md)
