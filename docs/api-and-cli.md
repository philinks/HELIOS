# API, CLI & Output Reference

**[English](api-and-cli.md)** · **[简体中文](api-and-cli.zh-CN.md)**

## 1. CLI Commands

Run from the repository root after `.\install.cmd`:

| Command | Purpose |
| --- | --- |
| `.\check.cmd` | Validate examples and run both readers on a temporary export |
| `.\showcase.cmd 100 --flat 32.5` | Open a populated 100 mm wafer with a primary flat in a new workspace |
| `.\start.cmd` | Launch blank workbench using `workspace/` |
| `.\start.cmd --demo` | Launch workbench with 14 teaching examples in `demo workspace/` |
| `.\start.cmd --workspace "<dir>" --demo --no-browser` | Start loopback server without opening a browser |
| `.\.venv\Scripts\python.exe -I -B -m wafer_studio serve --workspace "<dir>" [--demo] [--no-browser]` | Print `http://127.0.0.1:<port>/` on stdout line 1 and serve `/` and `/web/` |
| `.\.venv\Scripts\python.exe -I -B -m wafer_studio demo --out "<empty-dir>" [--strategy family_center\|wide_center] [--mode once\|fill\|balanced] [--profile <id>]` | Headless arrange → preview → export → readback; writes four artifacts plus `inputs/` |
| `.\.venv\Scripts\python.exe -I -B -m wafer_studio.extend --input "<in.gds>" --output "<out.gds>" --ports "<ports.json>" --target-width-um <width>` | Create a new readback-verified GDS with straight horizontal extensions at explicitly declared ports (never overwrites input) |
| `.\.venv\Scripts\python.exe -I -B -m wafer_studio verify "<manifest.json>"` | Built-in manifest and artifact readback verifier (non-zero exit on failure) |
| `.\.venv\Scripts\python.exe -I -B -m wafer_studio restore "<layout.wafer.json>" --workspace "<dir>" [--replace]` | Restore a portable plan snapshot into a workspace (`--replace` overwrites existing `plan.json`) |
| `.\.venv\Scripts\python.exe -I -B -m wafer_studio.extensions list\|doctor\|register\|enable\|disable\|remove\|run <id>` | Manage static trust-root local modules (UTF-8 JSON stdout) |
| `.\.venv\Scripts\python.exe -I -B -m wafer_studio.agent --url "<loopback-url>" --request "<job.json>"` | Restricted `127.0.0.1`-only job runner (`describe`, `check`, `arrange`, `preview`, `export`; `-` reads stdin) |

## 2. Plan JSON Schema (`schema_version: 1`)

- Enter a custom diameter or use one of the 25 / 25.4 / 50 / 50.8 / 75 / 76.2 / 100 / 101.6 / 125 / 150 / 152.4 / 200 / 300 / 450 mm presets. Defaults are 100 mm diameter, 3 mm edge exclusion and 100 µm gap.
- `flat_length_mm` is the bottom chord length and defaults to zero. Supply positive `field_width_mm` and `field_height_mm` for a single centred field. All four corners must clear the edge exclusion and flat. Omit both for full-wafer placement.
- Rejects non-finite values, `diameter_mm <= 0`, `edge_exclusion_mm` outside
  `[0, diameter_mm / 2)`, `gap_um < 0`, and wafers exceeding signed 32-bit GDS
  coordinates (`MAX_GDS_COORD = 2_147_483_647` at `0.001 µm` DBU).
- `platform`, `fill`, `styles`, `groups`, `column_spacing_layers`, and
  `write_title_to_gds` are optional and default safely on legacy plans
  (`generic`, fill disabled, `[]`, `[]`, `[]`, `false`).

```json
{
  "schema_version": 1,
  "wafer": { "diameter_mm": 100, "edge_exclusion_mm": 3, "gap_um": 100 },
  "strategy": "family_center",
  "mask_title": "",
  "chips": [
    {
      "id": "C001",
      "raw_source": "SiN/ring-bank.gds",
      "source_sha256": "<64-char lowercase sha256>",
      "x": 0,
      "y": 0,
      "rot": 0,
      "col_id": null,
      "color": "#F97316",
      "tags": ["optional-per-die"]
    }
  ],
  "col_boxes": [
    { "id": "COL_1", "name": "Column 1", "x0": -3000, "y0": -5000, "x1": 3000, "y1": 5000 }
  ],
  "platform": {
    "id": "generic",
    "street_x_um": 0,
    "street_y_um": 0,
    "allowed_rots": [0, 1, 2, 3],
    "optical_um": 0,
    "probe_um": 0,
    "keepouts": [],
    "devices": []
  },
  "fill": {
    "enabled": false,
    "pattern": "horizontal",
    "width_um": 5,
    "pitch_um": 100,
    "clearance_um": 10,
    "dash_um": 200,
    "duty": 0.6,
    "layer": null,
    "measure_layers": null,
    "avoid_layers": null
  },
  "styles": [
    {
      "raw_source": "SiN/ring-bank.gds",
      "source_sha256": "<64-char lowercase sha256>",
      "color": "#14B8A6",
      "tags": ["passive"]
    }
  ]
}
```

- `styles` keys uniquely by `(raw_source, source_sha256)`. `color` accepts
  `#RRGGBB` (stored uppercase). `tags` holds up to 12 deduplicated non-empty
  printable strings (≤ 32 chars each). Colors and tags never enter `wafer.gds`.
- Optional `groups` entries (`{ id, name, x_um, y_um, rot, members }`) bind 2+
  chips rigidly. `rot` is CCW quarter-turns `0–3`. Each member stores
  `{ chip_id, raw_source, source_sha256, dx_um, dy_um, rot }` where `rot` is
  relative; `chips` keeps global poses and cross-checks on validation and GDS
  readback.
- Optional `column_spacing_layers` is an array of `[layer, datatype]` pairs
  used by preview/export readback.
- Optional `write_title_to_gds` defaults to `false`. When `true`, `mask_title`
  must be non-empty printable ASCII and is written as centered `TEXT` on an
  independent free auxiliary layer at `(0, 0.91 × R_physical)` (quantized to
  output DBU). The editable label on the canvas follows the upper rim outside
  the wafer. Click the text to edit it or drag from it to pan. Zoom and pan
  leave the GDS anchor unchanged.

## 3. Local HTTP API (`127.0.0.1` Only)

Write endpoints enforce same-origin validation and require the in-memory
session token from `GET /api/init` in header `X-Wafer-Token`. Never log or
publish tokens.

| Endpoint | Request Body | Response Highlights |
| --- | --- | --- |
| `GET /api/init` | — | `{ catalog, plan, base_sha256, token, product_name, version, build_time }` |
| `GET /api/profiles` | — | `{ profiles: [...] }` (7 default presets) |
| `POST /api/import` | `multipart/form-data` (`files`) | Returns init payload; explicit conflict handling |
| `POST /api/demo` | `{}` | Copies 14 teaching examples without overwriting user files |
| `POST /api/demo-silicon` | `{}` | Add the six on-chip test coupons without overwriting inputs |
| `POST /api/ui/theme` | `{"theme":"light"}` or `{"theme":"dark"}` | Returns the saved theme. Omit the preset query. |
| `POST /api/desktop/artifact` | `{ action, export_id, name }` | Desktop only. Use `download`, `show_download` or `show_export` for a verified file. Returns its local path. |
| `POST /api/preset` | `{"preset":"mpw"}` | Create a separate draft on first open and reuse it thereafter |
| `POST /api/rescan_inputs` | `{}` | Rescans input dir and refreshes contours |
| `POST /api/group` | `{ plan, action, group_id?, chip_ids?, name?, members?, x_um?, y_um?, rot?, col_id? }` | Rigid layout group operations (`merge_horizontal`, `edit`, `form_col`, `split`, `move`, `rotate`, `duplicate`); returns `{ plan, group_id }` |
| `POST /api/frame-check` | `{ raw_source, source_sha256, layer: [L, D] }` | Read-only rectangular frame hint (`four_sides`, `closed_ring`, `closed_path`, `incomplete`, `unknown`) |
| `POST /api/plan/arrange` | `{ plan, base_sha256, mode: "once" \| "fill" \| "balanced", confirm_rebuild_groups? }` | `{ plan, base_sha256, issues, stats }`; grouped layouts require `confirm_rebuild_groups: true` |
| `POST /api/plan/check` | `{ plan, base_sha256 }` | Fast geometry & platform check (skips heavy fill) |
| `POST /api/plan/save` | `{ plan, base_sha256 }` | Atomic save (drafts with issues allowed) |
| `POST /api/plan/preview` | `{ plan, base_sha256 }` | Adds `preview_sha256`, `coverage`, `fill_layer`, `fill_preview`, `fill_preview_truncated`, `readback.column_spacing` |
| `POST /api/plan/export` | `{ plan, base_sha256, preview_sha256 }` | Adds `artifacts: [{ name, url }]`, `coverage`, `fill_layer`, `readback.column_spacing` |
| `GET /api/download/<export_id>/<file>` | — | Restricted to the four files from the latest committed export |
| `GET /api/modules` | — | Registered extension descriptors (`snapshot_geometry`, `column_balance`) |
| `POST /api/modules/run` | `{ id, plan, base_sha256 }` | `{ ok, api_version: 1, result: { rows: [...] } }` |

### `stats` Object & Error Codes

- `stats`: `placed`, `unplaced`, `outside`, `overlaps`, `gap_violations`,
  `platform_violations`, `utilization`, `safe_area_um2`, `used_area_um2`,
  `remaining_area_um2`. Blocking errors set `utilization`, `used_area_um2`, and
  `remaining_area_um2` to `null`.
- `409 Conflict`: stale draft (`STALE_PLAN`), stale preview (`STALE_PREVIEW`),
  modified input (`SOURCE_CHANGED`).
- `422 Unprocessable Entity`: invalid parameters or blocking geometry rules.
- Stable codes: `ROTATION_FORBIDDEN`, `STREET_CLEARANCE`, `KEEPOUT`,
  `ACCESS_BLOCKED`, `SOURCE_CHANGED`, `STALE_PLAN`, `STALE_PREVIEW`,
  `FILL_INVALID`, `LAYER_CONFLICT`, `FILL_CLEARANCE`, `READBACK_MISMATCH`,
  `GRID_UNREPRESENTABLE`.

### Theme and file retrieval

The same OS user shares the theme across workspaces. Initialize a fresh session when the port changes. Send just the `theme` field from the same origin with the session token and no query string. If the service returns `503 THEME_PERSISTENCE_FAILED`, you can still change themes for this session. The next launch may restore the previous setting.

Use the complete URL returned by export. The service rechecks all four files of the current workspace’s latest successful export and the matching input GDS files. For `STALE_ARTIFACT`, check the preset and export ID. For `SOURCE_CHANGED`, check the input paths and contents. Preview and export again to get fresh URLs. The desktop endpoint accepts only the four filenames listed below. Keep the returned local paths out of shared logs.

## 4. Export Bundle & Cross-Machine Restore

Every committed HTTP export lands in `<workspace>/exports/<export_id>/` (and
`demo --out <dir>` writes directly to `<dir>` plus `inputs/`):

- `wafer.gds` — Merged GDS with preserved source layers/orientation, optional
  fill layer, and non-colliding auxiliary circles (`900/0`, `901/0` in examples).
- `layout.wafer.json` — Portable `schema_version: 1` plan (relative paths,
  hashes, `platform`, `fill`, `styles`; no absolute local paths).
- `placements.csv` — Instance coordinates (actual grid-snapped centers),
  rotation, relative source, hash, and column ID.
- `manifest.json` — Full parameters, source digests, transforms, `stats`,
  `coverage`, artifact hashes, and readback results (including
  `readback.column_spacing` and, when enabled, `readback.title`).

The workbench can also generate an optional client-side `column_spacing.csv`
view directly from `readback.column_spacing` without altering the four-file
export bundle or `placements.csv` columns.

**Reading column spacing.** For two neighbors in a column, center pitch measures the distance between centers. The projected gap uses the bounding boxes. Same-X clearance measures the vertical distance between actual shapes on the selected layer. Check the reason field for a missing common X interval or missing geometry. A blank value does not mean zero.

**Moving or recovering an older layout.** Keep the original workspace intact. Copy `layout.wafer.json` and its entire `inputs/` directory into a new folder named `workspace/recovered`, preserving relative paths and file contents. After installation, run these commands from the project root.

```powershell
.\.venv\Scripts\python.exe -I -B -m wafer_studio restore ".\workspace\recovered\layout.wafer.json" --workspace ".\workspace\recovered"
.\start.cmd --workspace ".\workspace\recovered"
```

Check the source identities in the main workspace, then preview and export. For 0.2.0 layouts, use the original GDS files. New examples with the same names may have different hashes. If the draft is damaged, back up its directory and restore the last successfully exported snapshot in a fresh workspace. That snapshot cannot recover later edits.

See also: [中文 API 与 CLI](api-and-cli.zh-CN.md) ·
[Platforms, Fill & Area](platforms-and-fill.md) ·
[Agent Operation Guide](agents/README.md) ·
[Diagnostic Extensions Guide](extensions/README.md)


## Workspace presets

Use the existing same-origin token for `POST /api/preset`. Keep the same query string, e.g. `?preset=mpw`, on workspace reads, writes and downloads. Without that key the API addresses the main workspace. Save your current edits first. Switching in another tab leaves the workspace associated with the current URL unchanged. Keys are `mpw`, `mpw-lab`, `coupons`, `circle`, `flat100`, `flat150`, `mixed` and `custom`. Existing `presets/saved-NN/plan.json` drafts may also appear in the optional `saved_presets` array on initialization. Use the full artifact URL returned by export.

The installed source edition supports `.\showcase.cmd --mpw` for a separate 200 mm silicon photonics layout. See [dimension notes](../examples/mpw/README.md).
