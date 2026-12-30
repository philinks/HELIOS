import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const WAVEGUIDE_LAYER_TEXT = '1/0';
const upperSource = 'MPW/folded-delay.gds';
const lowerSource = 'MPW/mzi.gds';

export function selectWaveguidePair(plan) {
  const column = plan.col_boxes[0];
  assert(column?.name === '1', 'Expected the first MPW column named 1');
  const members = plan.chips.filter(chip => chip.col_id === column.id).sort((a, b) => a.y - b.y);
  const candidates = members.slice(1).flatMap((upper, i) => {
    const lower = members[i];
    return upper.raw_source === upperSource && lower.raw_source === lowerSource ? [{ upper, lower }] : [];
  });
  assert.equal(candidates.length, 1, 'Expected one adjacent lower MZI / upper folded-delay pair in MPW column 1');
  const { upper, lower } = candidates[0];
  assert(Number.isFinite(upper.y) && Number.isFinite(lower.y) && upper.y > lower.y, 'Invalid pair vertical order');
  for (const chip of [lower, upper]) {
    assert(chip.id && /^[a-f0-9]{64}$/.test(chip.source_sha256), 'Missing waveguide chip or source identity');
  }
  const identity = ({ id, raw_source, source_sha256, col_id, x, y, rot }) =>
    ({ id, raw_source, source_sha256, col_id, x, y, rot });
  return { column: { id: column.id, name: column.name }, upper: identity(upper), lower: identity(lower) };
}

const inspectBundle = String.raw`
import csv
import hashlib
from fractions import Fraction
from itertools import pairwise
import json
import math
from pathlib import Path
import sys

import klayout.db as db

bundle, spacing_csv = map(Path, sys.argv[1:3])
selection = json.loads(sys.argv[3])
layer = [1, 0]
files = {name: (bundle / name).read_bytes()
         for name in ("manifest.json", "layout.wafer.json", "placements.csv", "wafer.gds")}
manifest = json.loads(files["manifest.json"])
plan = json.loads(files["layout.wafer.json"])

def require(condition, message):
    if not condition:
        raise ValueError(message)

def sha(data):
    return hashlib.sha256(data).hexdigest()

def digest(data):
    encoded = json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return sha(encoded.encode("utf-8"))

def close(a, b, tolerance=1e-8):
    return math.isclose(a, b, rel_tol=0, abs_tol=tolerance)

claimed = manifest.pop("manifest_sha256")
require(digest(manifest) == claimed, "Manifest identity mismatch")
require(digest(plan) == manifest["plan_sha256"], "Exported plan identity mismatch")
require(digest({"engine_version": manifest["engine_version"], "plan": plan}) == manifest["preview_sha256"],
        "Preview identity mismatch")
require(manifest["artifacts"] == {name: sha(data) for name, data in files.items() if name != "manifest.json"},
        "Bundle file hashes differ from manifest")
spacing = manifest["readback"]["column_spacing"]
require(spacing["layers"] == [layer] and plan.get("column_spacing_layers") == [layer]
        and manifest.get("column_spacing_layers") == [layer], "Layer must be exactly 1/0 (waveguide)")

spacing_fields = ["center_pitch_um", "bbox_gap_um", "same_x_clearance_um"]
spacing_header = ["col_id", "column", "lower_chip_id", "upper_chip_id", *spacing_fields, "reason"]
def safe_csv(value):
    return "'" + value if value and value[0] in "=+@-" else value or ""

csv_bytes = spacing_csv.read_bytes()
csv_table = csv.DictReader(csv_bytes.decode("utf-8-sig").splitlines(keepends=True), strict=True)
require(csv_table.fieldnames == spacing_header, "Spacing CSV header mismatch")
csv_rows = list(csv_table)
expected = [(col, row) for col in spacing["columns"] for row in (col["pairs"] or [{}])]
require(len(csv_rows) == len(expected), "Spacing CSV row count differs from manifest")
for actual, (col, row) in zip(csv_rows, expected):
    values = [col["col_id"], col["name"], row.get("lower_chip_id"), row.get("upper_chip_id")]
    expected_fields = dict(zip(spacing_header[:4], (safe_csv(value) for value in values)))
    expected_fields["reason"] = safe_csv(row.get("reason") or col.get("reason"))
    require(all(actual[key] == value for key, value in expected_fields.items()), "Spacing CSV pair or reason mismatch")
    for key in spacing_fields:
        value = row.get(key)
        require(actual[key] == "" if value is None else actual[key] and close(float(actual[key]), value),
                "Spacing CSV number differs from manifest: " + key)

selected_column = selection["column"]
columns = [col for col in spacing["columns"] if col["col_id"] == selected_column["id"]]
require(len(columns) == 1 and columns[0]["name"] == selected_column["name"], "Wrong readback column")
column = columns[0]
upper_id, lower_id = (selection[key]["id"] for key in ("upper", "lower"))
rows = [row for row in column["pairs"]
        if row["upper_chip_id"] == upper_id and row["lower_chip_id"] == lower_id]
require(len(rows) == 1, "Wrong readback pair or adjacency")
row = rows[0]
require(row["reason"] is None and math.isfinite(row["same_x_clearance_um"]) and row["same_x_clearance_um"] > 0,
        "Selected waveguide row lacks a positive measurement")

placements = {item["id"]: item for item in manifest["placements"]}
require(len(placements) == len(manifest["placements"]), "Duplicate exported placement ID")
ordered = sorted((p for p in placements.values() if p["col_id"] == column["col_id"]),
                 key=lambda p: (p["bbox_um"][1] + p["bbox_um"][3], p["id"]))
require((lower_id, upper_id) in [(lo["id"], hi["id"]) for lo, hi in pairwise(ordered)],
        "Exported pair is not adjacent in physical Y order")
plan_chips = {chip["id"]: chip for chip in plan["chips"]}
table = list(csv.DictReader(files["placements.csv"].decode("utf-8-sig").splitlines(keepends=True), strict=True))
for role in ("upper", "lower"):
    chosen = selection[role]
    item, chip = placements[chosen["id"]], plan_chips[chosen["id"]]
    matching = [record for record in table if record["id"] == safe_csv(chosen["id"])]
    require(len(matching) == 1, "Placement CSV pair is missing or duplicated")
    csv_chip = matching[0]
    for key in ("raw_source", "source_sha256", "col_id", "x", "y", "rot"):
        require(chosen[key] == item[key] == chip[key], "Waveguide placement mismatch: " + key)
        check = float(csv_chip[key]) if key in ("x", "y", "rot") else csv_chip[key]
        require(check == (safe_csv(item[key]) if isinstance(item[key], str) else item[key]),
                "Placement CSV mismatch: " + key)
    require(csv_chip["cell"] == item["cell"], "Placement CSV wrapper mismatch")
    sources = [src for src in manifest["inputs"] if src["raw_source"] == item["raw_source"]
               and src["source_sha256"] == item["source_sha256"]]
    require(len(sources) == 1 and layer in sources[0]["layers"], "Waveguide input source or layer mismatch")

layout = db.Layout()
layout.read(str(bundle / "wafer.gds"))
require(close(layout.dbu, spacing["dbu_um"], 1e-12), "GDS/manifest DBU mismatch")
layer_index = layout.find_layer(*layer)
require(layer_index is not None, "GDS waveguide layer 1/0 is absent")
top = layout.top_cell()
def placed_wrapper(item):
    matches = [inst for inst in top.each_inst() if inst.cell.name == item["cell"]]
    require(len(matches) == 1, "Waveguide wrapper is missing or duplicated in actual GDS")
    wrapper = matches[0]
    require(not wrapper.is_regular_array() and not wrapper.is_complex() and wrapper.trans == db.Trans(),
            "Unexpected wafer-to-wrapper transform")
    members = list(wrapper.cell.each_inst())
    expected_transform = db.Trans(item["rot"], False, *item["offset_dbu"])
    require(len(members) == 1 and not members[0].is_regular_array() and not members[0].is_complex()
            and members[0].trans == expected_transform, "Actual chip transform differs from placement")
    require(all(close(value * layout.dbu, item[key]) for value, key in zip(item["offset_dbu"], ("x", "y"))),
            "Incorrect DBU-to-world placement")
    return wrapper.cell, members[0]

def layer_edges(chip_id):
    wrapper, _ = placed_wrapper(placements[chip_id])
    region = db.Region(wrapper.begin_shapes_rec(layer_index))
    edges = [edge for polygon in region.each_merged() for edge in polygon.each_edge()]
    require(bool(edges), "Empty 1/0 waveguide geometry")
    return edges

upper_edges, lower_edges = layer_edges(upper_id), layer_edges(lower_id)
# A candidate at or below the reported gap can only use these Y bands.
# Sweep their actual nonvertical edges, evaluating the signed difference at
# both endpoints of each common X interval. The difference is affine there.
upper_min = min(min(e.p1.y, e.p2.y) for e in upper_edges)
lower_max = max(max(e.p1.y, e.p2.y) for e in lower_edges)
require(upper_min > lower_max, "Waveguide members are not vertically separated")
limit_dbu = (row["same_x_clearance_um"] + 1e-8) / layout.dbu
def candidate_edges(edges, side):
    for edge in edges:
        a, b = sorted((edge.p1, edge.p2), key=lambda p: p.x)
        if a.x == b.x:
            continue
        if side == 0 and min(a.y, b.y) - lower_max > limit_dbu:
            continue
        if side == 1 and upper_min - max(a.y, b.y) > limit_dbu:
            continue
        yield (a, b)

def y_at(edge, x):
    a, b = edge
    return a.y + Fraction((x - a.x) * (b.y - a.y), b.x - a.x)

events = sorted((edge[0].x, side, idx, edge)
                for side, edges in enumerate((upper_edges, lower_edges))
                for idx, edge in enumerate(candidate_edges(edges, side)))
active = [[], []]
best = None
flats = []
for x, side, _, edge in events:
    others = active[1 - side]
    others[:] = [other for other in others if other[1].x > x]
    for other in others:
        end = min(edge[1].x, other[1].x)
        if end <= x:
            continue
        up, lo = (edge, other) if side == 0 else (other, edge)
        distance = min(y_at(up, v) - y_at(lo, v) for v in (x, end))
        if best is None or distance < best:
            best, flats = distance, []
        if distance == best and up[0].y == up[1].y and lo[0].y == lo[1].y:
            flats.append((up[0].y, lo[0].y, x, end))
    active[side].append(edge)

require(best is not None and best > 0 and close(float(best) * layout.dbu, row["same_x_clearance_um"]),
        "Actual 1/0 edge clearance does not match the manifest and spacing CSV")
require(bool(flats), "No positive common horizontal interval at the actual 1/0 minimum")
intervals = []
for uy, ly, start, end in sorted(flats):
    if intervals and intervals[-1][:2] == (uy, ly) and start <= intervals[-1][3]:
        last = intervals.pop()
        intervals.append((uy, ly, last[2], max(last[3], end)))
    else:
        intervals.append((uy, ly, start, end))
upper_bottom, lower_top, left, right = min(intervals, key=lambda span: (-(span[3] - span[2]), span[2], span[1]))
gap = (upper_bottom - lower_top) * layout.dbu
x = ((left + right) / 2) * layout.dbu
# A separate real unit locator, not the measured spacing pair. Choose one
# physical copy within a dual-ring placement from the same wafer.
ring = max((item for item in ordered if item["raw_source"] == "MPW/dual-ring.gds"),
           key=lambda item: item["y"], default=None)
require(ring is not None, "Missing dual-ring context placement")
_, placed_ring = placed_wrapper(ring)
unit_steps = [inst for inst in placed_ring.cell.each_inst() if not inst.is_regular_array()
              and not inst.is_complex() and inst.cell.name.startswith("SIPH_DUAL_RING")]
require(bool(unit_steps), "Missing explicit dual-ring unit copies in the actual exported die")
unit_bounds = []
for step in unit_steps:
    unit = db.Region(step.cell.begin_shapes_rec(layer_index))
    require(not unit.is_empty(), "The dual-ring unit has no 1/0")
    unit.transform(placed_ring.trans * step.trans)
    box = unit.bbox()
    unit_bounds.append([box.left * layout.dbu, box.bottom * layout.dbu,
                        box.right * layout.dbu, box.top * layout.dbu])
loc = min(unit_bounds, key=lambda b: (abs((b[1] + b[3]) / 2 - ring["y"]), b[1]))
unit = dict(chipId=ring["id"], raw_source=ring["raw_source"], source_sha256=ring["source_sha256"],
            layer=layer, bboxUm=loc, centerUm=[(loc[0]+loc[2])/2, (loc[1]+loc[3])/2],
            unitCopies=len(unit_bounds), sourceSha256=sha(files["wafer.gds"]))
print(json.dumps({
    "schemaVersion": spacing["schema_version"], "dbuUm": layout.dbu, "layers": spacing["layers"],
    "column": selected_column, "row": row, "spacingRowsChecked": len(csv_rows), "deviceUnit": unit,
    "manifestSha256": claimed, "previewSha256": manifest["preview_sha256"], "planSha256": manifest["plan_sha256"],
    "files": [{"name": name, "sha256": sha(data), "bytes": len(data)} for name, data in files.items()],
    "spacingCsv": {"sha256": sha(csv_bytes), "bytes": len(csv_bytes)},
    "endpoints": {"method": "shared-horizontal-waveguide-boundary-midpoint", "coordinateSpace": "wafer-world-um-y-up",
                  "upperUm": [x, upper_bottom * layout.dbu], "lowerUm": [x, lower_top * layout.dbu],
                  "sharedXUm": [left * layout.dbu, right * layout.dbu], "sameXClearanceUm": gap,
                  "dbuUm": layout.dbu, "layer": layer, "upperId": upper_id, "lowerId": lower_id,
                  "sourceSha256": sha(files["wafer.gds"])}
}, allow_nan=False))
`;

export function readWaveguideBundle(python, bundleDir, spacingCsv) {
  const plan = JSON.parse(fs.readFileSync(path.join(bundleDir, 'layout.wafer.json'), 'utf8'));
  const pair = selectWaveguidePair(plan);
  const result = spawnSync(python, ['-I', '-B', '-X', 'utf8', '-c', inspectBundle,
    bundleDir, spacingCsv, JSON.stringify(pair)], { encoding: 'utf8', timeout: 30000, windowsHide: true });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr.trim().split(/\r?\n/).at(-1) || 'Waveguide inspection failed');
  return { ...JSON.parse(result.stdout), upper: pair.upper, lower: pair.lower };
}

export function assertLiveWaveguidePair(live, exported) {
  assert.deepEqual(live.column, exported.column, 'Live and exported columns differ');
  for (const role of ['upper', 'lower']) {
    const screen = live[role];
    assert(screen.label?.trim(), 'Missing visible live label for ' + role);
    const saved = exported[role];
    assert.equal(screen.label.trim(), saved.id, 'Live displayed label does not match the report member');
    for (const key of ['id', 'raw_source', 'source_sha256', 'col_id', 'x', 'y', 'rot']) {
      assert.equal(screen[key], saved[key], 'Live and exported waveguide member differ: ' + role + ' ' + key);
    }
  }
  assert.notEqual(live.upper.label, live.lower.label, 'Ambiguous visible waveguide labels');
}

export function projectWaveguideRuler(endpoints, plate) {
  const { upperUm, lowerUm, sharedXUm, sameXClearanceUm, layer, coordinateSpace } = endpoints;
  assert.deepEqual(layer, [1, 0], 'Wrong ruler layer');
  assert.equal(coordinateSpace, 'wafer-world-um-y-up');
  assert([...upperUm, ...lowerUm, ...sharedXUm, sameXClearanceUm].every(Number.isFinite));
  const [left, right] = sharedXUm;
  assert(right > left && Math.abs((left + right) / 2 - upperUm[0]) < 1e-8, 'Invalid midpoint');
  assert(upperUm[0] === lowerUm[0] && sameXClearanceUm > 0 &&
    Math.abs(upperUm[1] - lowerUm[1] - sameXClearanceUm) < 1e-8, 'Invalid world-coordinate endpoints');
  const { svgToCss, sourceCss, cropCss, viewportCss, pixels, dpr } = plate;
  assert(svgToCss?.length === 6 && svgToCss.every(Number.isFinite), 'Missing same-frame canvas transform');
  const [a, b, c, d, e, f] = svgToCss;
  assert(a > 0 && d > 0 && Math.abs(a - d) < 1e-9 && Math.abs(b) < 1e-9 && Math.abs(c) < 1e-9,
    'Expected an axis-aligned, uniform, Y-down SVG canvas scale');
  assert.deepEqual(sourceCss, [0, 0, ...viewportCss], 'Expected the full viewport PNG source');
  assert(Number.isFinite(dpr) && dpr > 0);
  assert.deepEqual(pixels, viewportCss.map(value => Math.round(value * dpr)), 'PNG scale differs from viewport DPR');
  const css = [upperUm, lowerUm].map(([x, y]) => [a * x - c * y + e, b * x - d * y + f]);
  const [l, t, w, h] = cropCss;
  assert(css.every(([x, y]) => x >= l && x <= l + w && y >= t && y <= t + h &&
    x >= 0 && x < viewportCss[0] && y >= 0 && y < viewportCss[1]), 'Projected ruler is outside its same-frame crop');
  return { css, pngPixels: css.map(([x, y]) => [x * pixels[0] / viewportCss[0], y * pixels[1] / viewportCss[1]]),
    cssPxPerUm: d, dpr, svgToCss: [...svgToCss] };
}
