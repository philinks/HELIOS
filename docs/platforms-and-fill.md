# Platforms, Fill Patterns, Area & Style Metadata

**[English](platforms-and-fill.md)** · **[简体中文](platforms-and-fill.zh-CN.md)**

> **Disclaimer:** All platform numbers below are **synthetic, user-editable
> teaching presets** (`wafer_studio/platforms.py`). They are **not** foundry
> PDKs, material physics rules, fab-qualified specifications, or optical
> performance guarantees. HELIOS never infers device orientation from
> filenames, mask layers, or material names.

## 1. Editable Platform Presets

All seven presets share the exact same placement engine. Switching a preset
replaces only scalar street/channel values and platform allowed rotations;
existing keepouts and per-device overrides are preserved until explicitly reset.

| Preset ID | Scenario | `street_x_um` / `street_y_um` | `allowed_rots` | `optical_um` / `probe_um` |
| --- | --- | --- | --- | --- |
| `generic` | Generic (default) | `0` / `0` | `0, 1, 2, 3` | `0` / `0` |
| `sin` | SiN passive optics | `60` / `60` | `0, 1, 2, 3` | `120` / `0` |
| `sio2` | SiO₂ edge-coupled array | `140` / `80` | `0, 2` | `200` / `0` |
| `soi` | SOI opto-electrical test | `110` / `70` | `0, 2` | `80` / `120` |
| `inp` | InP active facet | `160` / `90` | `0` | `240` / `100` |
| `ln` | LiNbO₃ modulator | `80` / `160` | `0, 2` | `100` / `220` |
| `hybrid` | Hybrid photonic-electrical | `180` / `180` | `0, 1, 2, 3` | `250` / `250` |

### Verified 100 mm & 300 mm Example Results

HELIOS v0.3.2 used the current 14 synthetic GDS dies in `examples/gds/` with the bundled catalog, `fill` placement mode, a full circular wafer (`flat_length_mm = 0`), 3 mm edge exclusion and a 100 µm minimum gap. Each run started from a blank plan with the listed preset, no exposure field and dummy fill disabled.

All 16 layouts passed placement, GDS assembly and `inspect_gds()` readback. Each included all 14 sources with zero boundary, overlap, gap or platform violations. Utilization divides total die bounding-box area by usable disk area. Gap is the shortest distance between boxes. The farthest corner is measured from the wafer center to a die box corner.

| Wafer / preset | Strategy | Dies | Bbox utilization | Min measured gap (µm) | Farthest corner (µm) |
| --- | --- | ---: | ---: | ---: | ---: |
| `100 mm` · `generic` | `family_center` | 388 | 86.8057% | 100.002 | 46,947.035 |
| `100 mm` · `generic` | `wide_center` | 393 | 87.9861% | 100.002 | 46,946.984 |
| `100 mm` · `sin` | `family_center` | 379 | 85.1549% | 100.002 | 46,947.000 |
| `100 mm` · `sin` | `wide_center` | 385 | 86.5839% | 100.002 | 46,946.950 |
| `100 mm` · `sio2` | `family_center` | 375 | 84.9921% | 100.002 | 46,945.706 |
| `100 mm` · `sio2` | `wide_center` | 373 | 84.8377% | 100.002 | 46,945.633 |
| `100 mm` · `soi` | `family_center` | 419 | 85.9320% | 100.002 | 46,946.713 |
| `100 mm` · `soi` | `wide_center` | 423 | 86.0829% | 100.002 | 46,944.195 |
| `100 mm` · `inp` | `family_center` | 393 | 83.2525% | 100.002 | 46,945.046 |
| `100 mm` · `inp` | `wide_center` | 401 | 83.5387% | 100.002 | 46,944.963 |
| `100 mm` · `ln` | `family_center` | 407 | 83.3888% | 150.002 | 46,924.611 |
| `100 mm` · `ln` | `wide_center` | 412 | 83.7313% | 150.002 | 46,924.783 |
| `100 mm` · `hybrid` | `family_center` | 387 | 79.5719% | 180.002 | 46,904.483 |
| `100 mm` · `hybrid` | `wide_center` | 396 | 80.9095% | 180.002 | 46,901.869 |
| `300 mm` · `generic` | `family_center` | 3,935 | 92.1179% | 100.002 | 146,949.031 |
| `300 mm` · `generic` | `wide_center` | 3,941 | 92.1861% | 100.002 | 146,949.014 |

The 100 mm `generic` / `family_center` case also passed preview, four-file export, `python -m wafer_studio verify <manifest.json>` and the [independent audit](../scripts/audit/check_export.py) with `--inputs` pointing to the matching inputs and `--require-all` enabled.

### Constraint Rules (`wafer_studio/platforms.py` & `geometry.py`)

1. **Rotation intersection:** Permitted rotations are
   `platform.allowed_rots ∩ device.allowed_rots`. Empty intersection reports
   `ROTATION_FORBIDDEN` (`UNPLACED`). No implicit mirroring occurs.
2. **Dicing street vs. min gap:** Street expands each die by `street_x_um / 2`
   left/right and `street_y_um / 2` bottom/top in wafer coordinates. Raw bboxes
   must satisfy `wafer.gap_um`, while street-expanded rectangles must not
   overlap (`gap` and `street` are **not** summed). Local clearance does not
   guarantee collinear full-wafer dicing lanes.
3. **Keepouts:** Closed wafer-coordinate rectangles `[xmin, ymin, xmax, ymax]`.
   Streets and access corridors may not intersect any keepout (`KEEPOUT`).
4. **Access corridors:** Local unrotated bbox-center edge spans (`W/E/N/S`,
   optional `span_um`) extended by `optical_um` or `probe_um` (`0` disables),
   then rotated and translated with the instance. Corridors may overlap their
   own die's street band but must avoid other die bodies, other corridors, and
   keepouts. Does not simulate physical probe-card motion.
5. **Usable region.** Every body, street, access corridor and column frame must fit.
   - With diameter D, exclusion E and bottom chord length L in mm, use radius `R = D/2 − E` and require `y ≥ −H`, where `H = √(D² − L²)/2 − E` must be positive. The wafer centre is the origin. L defaults to zero.
   - The full disk has area `πR²`. With a flat, use `S = R²(π − acos(H/R)) + H√(R² − H²)` in mm², with angles in radians.
   - A single centred field spans width along X and height along Y. All four corners must clear the wafer exclusion, including the flat. The usable area becomes `S = width × height` with no second edge deduction. A 22 × 33 mm field covers 726 mm². The exported physical outline remains the wafer and the usable outline becomes the field rectangle. Internal units are µm and µm².
6. **Pad/facet fill protection (`protect_boxes`):** Local rectangles that
   restrict **only** dummy fill—they do not alter die placement footprint.

## 2. Optional Mask Dummy Fill (`wafer_studio/fill/`)

`arrange.mode` (`"once"` | `"fill"` | `"balanced"`) controls how dies are
placed on the wafer; it is completely independent from `plan.fill.enabled`
(generating dummy mask-fill geometry). In particular, `"balanced"` covers all
feasible sources first and then balances repeat counts evenly across sources.

### Implemented Rules & Safeguards (`engine.py`, `clearance.py`, `validate.py`, `patterns.py`)

- **Patterns:** `horizontal`, `vertical`, `diagonal` (+45°), `staggered`
  (horizontal dashes offset by half-period per adjacent row, phase-locked to
  wafer center).
- **Grid & limits:** `DEFAULT_TILE_SIZE_UM = 10,000 µm`,
  `DEFAULT_TIME_BUDGET_S = 120 s`, `MAX_FILL_PRIMITIVES = 10,000,000`,
  `MAX_OUTPUT_POLYGONS = 10,000,000`, `SAFE_CIRCLE_VERTICES = 4,096`,
  `MAX_PREVIEW_SEGMENTS = 6,000`.
- **Decimal grid rounding (`validate.py`):** `clearance_um` is converted to
  integer `clearance_dbu` via exact decimal rational ceiling
  (`Fraction(str(clearance_um)) / Fraction(str(dbu_um))`); `0` stays `0`, any
  strictly positive clearance rounds up to at least `1 DBU`, and no float
  epsilon is subtracted.
- **Per-primitive generation & bounded retry (`engine.py`):** Each
  area-bearing original primitive (`Polygon`, `Box`, and width-bearing `Path`,
  after hierarchy transforms) is expanded individually using KLayout
  `mode=2` sizing with square or miter-limited corners. Sizing uses complete
  primitives before tile clipping and union. For `clearance_dbu > 0`, the
  first attempt uses the rounded target with a `+3 DBU` generation allowance.
  A source-to-fill distance shortfall can trigger bounded retries from the
  unfilled source with additional allowances of `+6` and then `+12 DBU`.
  Each retry preserves the plan, layers, protected zones, and overall
  time, coordinate, and primitive budgets. These allowances guide generation.
  The rounded target and the written GDS determine acceptance.
- **Complete-edge GDS verification (`clearance.py`):** `verify_fill_geometry()`
  checks the staged GDS read from disk. It verifies usable-region containment
  and conservatively rounded `protected_boxes`. Source-to-fill clearance is
  a separate check from tiled coverage accounting. It uses the complete
  uncut outer and hole edges of the selected source and fill geometry. For a
  positive target `d`, exact integer segment intersection and bidirectional
  point-to-segment tests reject Euclidean distances `< d` and allow equality.
  At `d = 0`, legal boundary contact includes shared edges and endpoints.
  Any positive-area intrusion fails, including crossings whose overlap can
  disappear when a Boolean area calculation rounds to the GDS grid.
  `inspect_gds()` and CLI `verify` only read and check the supplied files.
  [The independent export audit](../scripts/audit/check_export.py) checks
  written geometry against the same clearance rules.
- **Atomic staging & clean failure handling:** `process()` rejects identical
  or aliased source/target paths, computes coverage and preview before
  committing, and atomically replaces `target_gds` only after every step
  succeeds. A candidate that fails clearance verification is withheld from
  export. When clearance cannot be met, `FILL_CLEARANCE` reports the target,
  grid, layer, and location. Failure cleans up the temporary staging file and
  preserves the source GDS and any pre-existing target.
- **Inward clip:** The clipping region reserves one DBU along the arc, bottom flat or field edges before rounding fill vertices.
- **Sliver filtering:** Cross-tile boundary polygons are merged first so tile
  seams do not truncate valid pieces. Polygons must have area
  `>= max(1, round(0.25 * width_dbu²))` and, when `erode = width_dbu // 8 >= 1`,
  must intersect their own inward `mode=2` sizing by `-erode`.
- **Empty fill fails explicitly:** If `plan.fill.enabled` is `true` and zero
  fill polygons survive exclusions and sliver filtering, `process()` and
  `inspect_gds()` raise `FillError("FILL_INVALID", ...)` instead of silently
  succeeding with an empty fill layer.
- **Layer independence & scope:** `measure_layers` and `avoid_layers` are
  independent (`null` = all original layers, `[]` = empty selection). Auxiliary
  rings and the fill layer are always excluded; explicit `layer` conflicts
  return `LAYER_CONFLICT`. Keepouts, streets, access corridors, and
  `protect_boxes` are unconditionally protected. Path-to-polygon discretization
  follows KLayout's GDS grid representation; fill patterns are geometric
  layout-density aids and do not replace foundry CMP or DRC sign-off.
- **Measured sample run:** On a 7.5 mm synthetic fixture (`0.5 mm` exclusion,
  `8 µm` horizontal lines, `120 µm` pitch, `12 µm` clearance), fill wrote layer
  `902/0` with `78` preview segments and `1,325,033.752564 µm²` fill area
  (`0` overlap with original layers); choosing existing source layer `2/5`
  correctly returned `LAYER_CONFLICT`.

### Coverage Formulas (`coverage`)

Let `S` (`safe_um2`), `O` = cross-layer union of selected original layers
inside the usable region, and `F` = union of generated fill shapes inside that
region (ratios are `null` when denominator `<= 0`):

| Field | Formula | Meaning |
| --- | --- | --- |
| `safe_um2` | `S` | Usable area |
| `original_um2` | `\|O\|` | Deduplicated cross-layer original geometry area |
| `fill_um2` | `\|F\|` | Generated dummy fill geometry area |
| `overlap_um2` | `\|O ∩ F\|` | Overlap between original and fill shapes |
| `union_um2` | `\|O ∪ F\|` | Combined unique geometry area |
| `original_ratio` | `\|O\| / S` | Original geometry density |
| `fill_ratio` | `\|F\| / S` | Fill geometry density |
| `union_ratio` | `\|O ∪ F\| / S` | Combined geometry density |
| `fill_share` | `\|F\| / \|O ∪ F\|` | Fill share of combined geometry |
| `by_layer` | `[{layer:[L,D], area_um2, ratio}]` | Per-layer deduplicated areas (do **not** sum as `\|O\|`) |

Only area-bearing shapes (`Polygon`, `Box`, `Path`) are counted; `TEXT` and
engine auxiliary rings are excluded.

Use the complete-edge clearance verdict for acceptance even when the grid
area calculation reports `overlap_um2 = 0`.

## 3. Used & Remaining Wafer Area (`stats`)

Computed in `wafer_studio/geometry.py` separately from mask-fill `coverage`:

| Field | Valid Layout (even if `UNPLACED` warnings exist) | Any Blocking Error (`OUTSIDE`, `OVERLAP`, `GAP`, `SOURCE_*`, `KEEPOUT`, etc.) |
| --- | --- | --- |
| `safe_area_um2` | `S` | `S` |
| `used_area_um2` | `min(S, Σ(w × h))` over placed dies | `null` |
| `remaining_area_um2` | `S - used_area_um2` | `null` |
| `utilization` | `used_area_um2 / S` (`0–1`) | `null` |

- Displayed prominently in the bilingual workbench in `mm²` and `%` with a
  two-color bar (empty layout: `0%` / `100%`).
- Remaining area includes inter-die gaps, streets, keepouts, access corridors,
  and unplaceable edge fragments—it does **not** guarantee another die can fit.
- Invalid layouts never show negative remaining area, double-counted overlaps,
  or stale cached values.

## 4. Chip Colors, Full Legend & Tags (Metadata Only)

- **Same-source style (`plan.styles`):** Keyed uniquely by
  `(raw_source, source_sha256)`, defaults to `[]` for older plans.
- **Per-die override (`chip.color`, `chip.tags`):** Optional overrides; unset
  dies inherit same-source style or receive a collision-free deterministic color
  from the 20-color palette (`buildAutoColorMap` in `web/js/geometry.js`,
  verified `14/14` unique on the example catalog).
- **Validation (`wafer_studio/model.py`):** `color` accepts `#RRGGBB`
  (normalized uppercase); `tags` accepts up to **12** deduplicated, non-empty
  printable strings (max **32** characters each). Rendered strictly as plain
  text.
- **Persistence & GDS isolation:** Colors and tags persist across save/reload,
  undo, duplicate, and exported `layout.wafer.json`, and contribute to
  `preview_sha256`. They are **never** written into `wafer.gds`.
- **Interactive legend:** Scrollable strip plus expandable full legend drawer
  (`All (N)`) showing every placed source's swatch, readable name, relative
  path, and exact count; clicking highlights matching dies on the wafer.

See also: [Architecture](architecture.md) · [API & CLI](api-and-cli.md) ·
[中文说明](platforms-and-fill.zh-CN.md)
