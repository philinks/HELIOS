"""Synthetic API fixture server for independent UI & E2E testing of HELIOS.

Implements the frozen contract + PLATFORMS.md + Area/Styles incremental protocol
using strictly synthetic mathematical contours (no private devices or source files).
"""

from __future__ import annotations

import argparse
import errno
import hashlib
import json
import math
import mimetypes
import re
import secrets
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse


ROOT_DIR = Path(__file__).resolve().parents[2]
WEB_DIR = ROOT_DIR / "web"

PROFILES = [
    {"id": "generic", "street_x_um": 0, "street_y_um": 0, "allowed_rots": [0, 1, 2, 3], "optical_um": 0, "probe_um": 0, "keepouts": [], "devices": []},
    {"id": "sin", "street_x_um": 60, "street_y_um": 60, "allowed_rots": [0, 1, 2, 3], "optical_um": 120, "probe_um": 0, "keepouts": [], "devices": []},
    {"id": "sio2", "street_x_um": 140, "street_y_um": 80, "allowed_rots": [0, 2], "optical_um": 200, "probe_um": 0, "keepouts": [], "devices": []},
    {"id": "soi", "street_x_um": 110, "street_y_um": 70, "allowed_rots": [0, 2], "optical_um": 80, "probe_um": 120, "keepouts": [], "devices": []},
    {"id": "inp", "street_x_um": 160, "street_y_um": 90, "allowed_rots": [0], "optical_um": 240, "probe_um": 100, "keepouts": [], "devices": []},
    {"id": "ln", "street_x_um": 80, "street_y_um": 160, "allowed_rots": [0, 2], "optical_um": 100, "probe_um": 220, "keepouts": [], "devices": []},
    {"id": "hybrid", "street_x_um": 180, "street_y_um": 180, "allowed_rots": [0, 1, 2, 3], "optical_um": 250, "probe_um": 250, "keepouts": [], "devices": []},
]


def _sha256_json(obj) -> str:
    raw = json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def _ring_contours(w: float, h: float):
    r = min(w, h) * 0.28
    ring = [[round(r * math.cos(a), 1), round(r * math.sin(a), 1)] for a in (i * math.pi / 12 for i in range(25))]
    bus_top = [[-w * 0.48, r + 220], [w * 0.48, r + 220]]
    bus_bot = [[-w * 0.48, -r - 220], [w * 0.48, -r - 220]]
    return [ring, bus_top, bus_bot]


def _mzi_contours(w: float, h: float):
    hw, hh = w * 0.46, h * 0.34
    upper = [[-hw, 0], [-hw * 0.55, 0], [-hw * 0.35, hh], [hw * 0.35, hh], [hw * 0.55, 0], [hw, 0]]
    lower = [[-hw, 0], [-hw * 0.55, 0], [-hw * 0.35, -hh], [hw * 0.35, -hh], [hw * 0.55, 0], [hw, 0]]
    pad = [[-hw * 0.25, hh + 120], [hw * 0.25, hh + 120], [hw * 0.25, hh + 380], [-hw * 0.25, hh + 380]]
    return [upper, lower, pad]


def _spiral_contours(w: float, h: float):
    pts = []
    rx, ry = w * 0.42, h * 0.42
    for i in range(42):
        t = i / 41.0
        ang = t * 5.0 * math.pi
        rad = 0.2 + 0.8 * t
        pts.append([round(rx * rad * math.cos(ang), 1), round(ry * rad * math.sin(ang), 1)])
    return [pts]


def _awg_contours(w: float, h: float):
    hw, hh = w * 0.46, h * 0.42
    arcs = []
    for k in range(5):
        y = -hh * 0.35 + k * (hh * 0.28)
        arcs.append([[-hw * 0.45, -hh * 0.25], [-hw * 0.2, y], [0, y + hh * 0.22], [hw * 0.2, y], [hw * 0.45, -hh * 0.25]])
    in_wg = [[-hw, -hh * 0.25], [-hw * 0.45, -hh * 0.25]]
    out_wg = [[hw * 0.45, -hh * 0.25], [hw, -hh * 0.25]]
    return arcs + [in_wg, out_wg]


def _modulator_contours(w: float, h: float):
    hw, hh = w * 0.46, h * 0.38
    core = [[-hw, 0], [hw, 0]]
    elec_top = [[-hw * 0.7, hh * 0.35], [hw * 0.7, hh * 0.35], [hw * 0.7, hh * 0.85], [-hw * 0.7, hh * 0.85]]
    elec_bot = [[-hw * 0.7, -hh * 0.85], [hw * 0.7, -hh * 0.85], [hw * 0.7, -hh * 0.35], [-hw * 0.7, -hh * 0.35]]
    return [core, elec_top, elec_bot]


def make_demo_catalog():
    specs = [
        ("SiN/Ring-Sweep.gds", "SiN Ring Sweep", "SiN 微环扫参", 8000, 3200, _ring_contours, [[1, 0], [2, 0]], [{"kind": "optical", "side": "W", "span_um": [-400, 400]}, {"kind": "optical", "side": "E", "span_um": [-400, 400]}], [0, 1, 2, 3], []),
        ("SiN/Spiral-Delay.gds", "SiN Spiral Delay", "SiN 螺旋延迟线", 8000, 4600, _spiral_contours, [[1, 0]], [{"kind": "optical", "side": "W"}], [0, 1, 2, 3], []),
        ("SOI/MZI-Switch.gds", "SOI MZI Switch", "SOI MZI 光开关", 10400, 3400, _mzi_contours, [[1, 0], [10, 0]], [{"kind": "optical", "side": "W", "span_um": [-300, 300]}, {"kind": "probe", "side": "N", "span_um": [-1800, 1800]}], [0, 2], [[-2200, 800, 2200, 1500]]),
        # Intentionally same basename as SiN/Ring-Sweep.gds in a different directory!
        ("SOI/Ring-Sweep.gds", "SOI Ring Sweep", "SOI 微环扫参", 6400, 3000, _ring_contours, [[1, 0], [10, 0]], [{"kind": "optical", "side": "W"}, {"kind": "probe", "side": "N"}], [0, 2], []),
        ("SiO2/AWG-1x8.gds", "SiO2 AWG 1x8", "SiO₂ AWG 1×8", 12000, 4800, _awg_contours, [[1, 0], [3, 0]], [{"kind": "optical", "side": "W"}, {"kind": "optical", "side": "E"}], [0, 2], []),
        ("InP/SOA-Facet.gds", "InP SOA Facet", "InP 有源放大器", 7200, 2800, _modulator_contours, [[1, 0], [11, 0]], [{"kind": "optical", "side": "W"}, {"kind": "optical", "side": "E"}, {"kind": "probe", "side": "N"}], [0], [[-2000, 500, 2000, 1200]]),
        ("Lithium-Niobate/LN-Modulator.gds", "LN EO Modulator", "铌酸锂电光调制器", 11200, 3200, _modulator_contours, [[1, 0], [12, 0]], [{"kind": "optical", "side": "W"}, {"kind": "probe", "side": "N"}], [0, 2], []),
        ("Hybrid/EO-PIC-Tile.gds", "Hybrid EO-PIC Tile", "光电融合测试单元", 9600, 4200, _mzi_contours, [[1, 0], [10, 0], [12, 0]], [{"kind": "optical", "side": "W"}, {"kind": "probe", "side": "N"}], [0, 1, 2, 3], []),
    ]
    devices = []
    for raw_source, name_en, name_zh, w, h, fn, layers, access, rots, pboxes in specs:
        sha = hashlib.sha256(f"synthetic-demo::{raw_source}::{w}x{h}".encode("utf-8")).hexdigest()
        devices.append({
            "raw_source": raw_source,
            "source_sha256": sha,
            "name": name_en,
            "name_en": name_en,
            "name_zh": name_zh,
            "w": w,
            "h": h,
            "contours": fn(w, h),
            "layers": layers,
            "access": access,
            "allowed_rots": rots,
            "protect_boxes": pboxes,
        })
    return devices


def default_plan():
    return {
        "schema_version": 1,
        "wafer": {"diameter_mm": 100, "edge_exclusion_mm": 3, "gap_um": 100},
        "strategy": "family_center",
        "mask_title": "WAFER-STUDIO",
        "chips": [],
        "col_boxes": [],
        "platform": dict(PROFILES[0], keepouts=[], devices=[]),
        "fill": {
            "enabled": False,
            "pattern": "horizontal",
            "width_um": 5,
            "pitch_um": 100,
            "clearance_um": 10,
            "dash_um": 200,
            "duty": 0.6,
            "layer": None,
            "measure_layers": None,
            "avoid_layers": None,
        },
        "styles": [],
    }


class MockWorkspaceState:
    def __init__(self, start_demo: bool = False):
        self.token = secrets.token_hex(16)
        self.catalog = make_demo_catalog() if start_demo else []
        self.plan = default_plan()
        self.base_sha256 = _sha256_json(self.plan)
        self.last_preview_sha256: str | None = None
        self.last_preview_plan_sha: str | None = None
        self.artifacts: dict[str, bytes] = {}
        self.modules = [
            {
                "id": "column_balance",
                "version": "0.1.0",
                "api_version": 1,
                "kind": "diagnostic",
                "requires": ["core.plan"],
                "enabled": True,
                "core": False,
                "entry": "wafer_studio.extensions.column_balance:run",
                "labels": {"en": "Column Balance Check", "zh": "列均衡诊断"},
                "inputs": ["plan", "stats"],
                "outputs": ["rows"],
            },
            {
                "id": "thermal_stub",
                "version": "0.1.0",
                "api_version": 1,
                "kind": "diagnostic",
                "requires": ["core.plan"],
                "enabled": False,
                "core": False,
                "entry": "wafer_studio.extensions.thermal_stub:run",
                "labels": {"en": "Thermal Balance (Disabled)", "zh": "热均衡检查（已停用）"},
                "inputs": ["plan"],
                "outputs": ["rows"],
            },
        ]

    def catalog_map(self):
        return {d["raw_source"]: d for d in self.catalog}

    def validate_plan(self, plan: dict):
        wafer = plan.get("wafer") or {}
        try:
            d = float(wafer.get("diameter_mm", 100))
            e = float(wafer.get("edge_exclusion_mm", 3))
            g = float(wafer.get("gap_um", 100))
        except (TypeError, ValueError):
            return None, ("INVALID_WAFER", "wafer", "Wafer parameters must be numeric.")
        if not (math.isfinite(d) and d > 0):
            return None, ("INVALID_WAFER", "wafer.diameter_mm", "Diameter must be positive.")
        if not (math.isfinite(e) and 0 <= e < d / 2):
            return None, ("INVALID_WAFER", "wafer.edge_exclusion_mm", "Edge exclusion must be in [0, D/2).")
        if not (math.isfinite(g) and g >= 0):
            return None, ("INVALID_WAFER", "wafer.gap_um", "Min gap must be non-negative.")

        fill = plan.get("fill") or {}
        if fill.get("enabled"):
            w = float(fill.get("width_um", 5))
            p = float(fill.get("pitch_um", 100))
            c = float(fill.get("clearance_um", 10))
            if not (w > 0 and p > w and c >= 0):
                return None, ("FILL_INVALID", "fill.width_um", "Require 0 < width < pitch and clearance >= 0.")
            layer = fill.get("layer")
            if layer is not None:
                used_layers = {tuple(pair) for dev in self.catalog for pair in dev.get("layers", [])}
                if tuple(layer) in used_layers:
                    return None, ("LAYER_CONFLICT", "fill.layer", f"Fill layer {layer[0]}/{layer[1]} conflicts with input GDS layer.")

        r_safe = (d / 2.0 - e) * 1000.0
        safe_area = math.pi * r_safe * r_safe
        cmap = self.catalog_map()
        chips = plan.get("chips") or []
        platform = plan.get("platform") or PROFILES[0]
        keepouts = platform.get("keepouts") or []
        sx = float(platform.get("street_x_um", 0) or 0) / 2.0
        sy = float(platform.get("street_y_um", 0) or 0) / 2.0
        plat_rots = set(platform.get("allowed_rots", [0, 1, 2, 3]))

        outside_ids, overlap_ids, gap_ids, missing_ids, plat_ids = set(), set(), set(), set(), set()
        boxes = {}
        sboxes = {}
        used_area = 0.0

        for ch in chips:
            dev = cmap.get(ch.get("raw_source"))
            if not dev or (ch.get("source_sha256") and dev["source_sha256"] != ch["source_sha256"]):
                missing_ids.add(ch["id"])
                continue
            rot = int(ch.get("rot", 0)) % 4
            w, h = (dev["h"], dev["w"]) if rot % 2 == 1 else (dev["w"], dev["h"])
            cx, cy = float(ch["x"]), float(ch["y"])
            b = (cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2)
            sb = (b[0] - sx, b[1] - sy, b[2] + sx, b[3] + sy)
            boxes[ch["id"]] = b
            sboxes[ch["id"]] = sb
            used_area += w * h
            if math.hypot(max(abs(sb[0]), abs(sb[2])), max(abs(sb[1]), abs(sb[3]))) > r_safe + 1e-3:
                outside_ids.add(ch["id"])
            if rot not in plat_rots:
                plat_ids.add(ch["id"])
            for ko in keepouts:
                kb = ko.get("box")
                if kb and sb[0] < kb[2] - 1e-3 and sb[2] > kb[0] + 1e-3 and sb[1] < kb[3] - 1e-3 and sb[3] > kb[1] + 1e-3:
                    plat_ids.add(ch["id"])

        ids_list = list(boxes.keys())
        overlap_pairs, gap_pairs = 0, 0
        for i in range(len(ids_list)):
            a = boxes[ids_list[i]]
            for j in range(i + 1, len(ids_list)):
                b = boxes[ids_list[j]]
                dx = max(0.0, a[0] - b[2], b[0] - a[2])
                dy = max(0.0, a[1] - b[3], b[1] - a[3])
                if dx == 0.0 and dy == 0.0:
                    overlap_ids.add(ids_list[i])
                    overlap_ids.add(ids_list[j])
                    overlap_pairs += 1
                elif g > 0 and math.hypot(dx, dy) < g - 1e-3:
                    gap_ids.add(ids_list[i])
                    gap_ids.add(ids_list[j])
                    gap_pairs += 1

        issues = []
        if missing_ids:
            issues.append({"code": "SOURCE_CHANGED", "ids": sorted(missing_ids), "message": f"Missing/changed source: {', '.join(sorted(missing_ids))}", "field": "chips", "hint": "Rescan inputs"})
        if outside_ids:
            issues.append({"code": "OUTSIDE_SAFE_CIRCLE", "ids": sorted(outside_ids), "message": f"Outside safe circle R={r_safe/1000:.2f} mm", "field": "chips", "hint": "Move inside safe circle"})
        if overlap_pairs:
            issues.append({"code": "CHIP_OVERLAP", "ids": sorted(overlap_ids), "message": f"{overlap_pairs} overlapping die pair(s)", "field": "chips", "hint": "Separate overlapping dies"})
        if gap_pairs:
            issues.append({"code": "GAP_VIOLATION", "ids": sorted(gap_ids), "message": f"{gap_pairs} gap violation(s) < {g} um", "field": "wafer.gap_um", "hint": "Increase die spacing"})
        if plat_ids:
            issues.append({"code": "KEEPOUT", "ids": sorted(plat_ids), "message": f"Platform constraint violation on {', '.join(sorted(plat_ids))}", "field": "platform", "hint": "Check allowed rotations and keepouts"})

        placed_sources = {c.get("raw_source") for c in chips}
        unplaced = sum(1 for dev in self.catalog if dev["raw_source"] not in placed_sources)
        area_ok = not (missing_ids or outside_ids or overlap_pairs) and used_area <= safe_area + 1e-3
        compliant = len(issues) == 0
        stats = {
            "placed": len(chips),
            "unplaced": unplaced,
            "outside": len(outside_ids),
            "overlaps": overlap_pairs,
            "gap_violations": gap_pairs,
            "platform_violations": len(plat_ids),
            "safe_area_um2": round(safe_area, 3),
            "used_area_um2": round(used_area, 3) if area_ok else None,
            "remaining_area_um2": round(max(0.0, safe_area - used_area), 3) if area_ok else None,
            "utilization": round(min(1.0, used_area / safe_area), 6) if (compliant and area_ok and safe_area > 0) else None,
        }
        return (issues, stats), None

    def arrange(self, plan: dict, mode: str):
        wafer = plan["wafer"]
        d = float(wafer["diameter_mm"])
        e = float(wafer["edge_exclusion_mm"])
        g = float(wafer["gap_um"])
        r_safe = (d / 2.0 - e) * 1000.0
        platform = plan.get("platform") or PROFILES[0]
        sx = float(platform.get("street_x_um", 0) or 0)
        sy = float(platform.get("street_y_um", 0) or 0)
        plat_rots = platform.get("allowed_rots", [0, 1, 2, 3])
        keepouts = platform.get("keepouts") or []

        if not self.catalog:
            new_plan = dict(plan, chips=[], col_boxes=[])
            return new_plan

        # Group devices into columns and pack inside safe circle
        ordered = sorted(self.catalog, key=lambda item: (-item["w"], item["raw_source"]))
        if plan.get("strategy") == "wide_center":
            # Wide columns placed near center alternating left/right
            seq = []
            for idx, dev in enumerate(ordered):
                if idx % 2 == 0:
                    seq.append(dev)
                else:
                    seq.insert(0, dev)
            ordered = seq

        chips = []
        col_boxes = []
        col_gap = max(g, sx, 200.0)
        row_gap = max(g, sy, 150.0)
        col_defs = []
        for idx, dev in enumerate(ordered):
            eff_rots = [r for r in dev.get("allowed_rots", [0, 1, 2, 3]) if r in plat_rots]
            if not eff_rots:
                continue
            rot = eff_rots[0]
            w, h = (dev["h"], dev["w"]) if rot % 2 == 1 else (dev["w"], dev["h"])
            col_defs.append((dev, rot, w, h))

        total_w = sum(w for _, _, w, _ in col_defs) + max(0, len(col_defs) - 1) * col_gap
        # Fit within chord width
        while col_defs and total_w > r_safe * 1.85:
            col_defs.pop()
            total_w = sum(w for _, _, w, _ in col_defs) + max(0, len(col_defs) - 1) * col_gap

        cur_x = -total_w / 2.0
        chip_idx = 1
        for c_i, (dev, rot, w, h) in enumerate(col_defs, start=1):
            x0 = round(cur_x, 2)
            x1 = round(cur_x + w, 2)
            cx = round((x0 + x1) / 2.0, 2)
            edge = max(abs(x0), abs(x1)) + sx / 2.0
            if edge >= r_safe:
                cur_x += w + col_gap
                continue
            chord_half = math.sqrt(max(0.0, r_safe * r_safe - edge * edge)) - sy / 2.0 - 150.0
            if chord_half * 2 < h:
                cur_x += w + col_gap
                continue

            max_rows = 1 if mode == "once" else max(1, int((chord_half * 2 + row_gap) // (h + row_gap)))
            col_id = f"COL_{c_i}"
            col_name = chr(64 + c_i) if c_i <= 26 else f"C{c_i}"
            placed_in_col = []
            span_h = max_rows * h + (max_rows - 1) * row_gap
            top_y = span_h / 2.0
            for r_i in range(max_rows):
                cy = round(top_y - r_i * (h + row_gap) - h / 2.0, 2)
                sb = (cx - w / 2 - sx / 2, cy - h / 2 - sy / 2, cx + w / 2 + sx / 2, cy + h / 2 + sy / 2)
                if math.hypot(max(abs(sb[0]), abs(sb[2])), max(abs(sb[1]), abs(sb[3]))) > r_safe:
                    continue
                hit_ko = any(
                    sb[0] < ko["box"][2] and sb[2] > ko["box"][0] and sb[1] < ko["box"][3] and sb[3] > ko["box"][1]
                    for ko in keepouts
                    if isinstance(ko.get("box"), list) and len(ko["box"]) == 4
                )
                if hit_ko:
                    continue
                cid = f"C{chip_idx:03d}"
                chip_idx += 1
                ch = {
                    "id": cid,
                    "raw_source": dev["raw_source"],
                    "source_sha256": dev["source_sha256"],
                    "x": cx,
                    "y": cy,
                    "rot": rot,
                    "col_id": col_id,
                }
                chips.append(ch)
                placed_in_col.append(ch)

            if placed_in_col:
                y0 = round(min(c["y"] - h / 2.0 for c in placed_in_col), 2)
                y1 = round(max(c["y"] + h / 2.0 for c in placed_in_col), 2)
                col_boxes.append({"id": col_id, "name": col_name, "x0": x0, "y0": y0, "x1": x1, "y1": y1})
            cur_x += w + col_gap

        new_plan = dict(plan)
        new_plan["chips"] = chips
        new_plan["col_boxes"] = col_boxes
        return new_plan

    def compute_coverage_and_fill(self, plan: dict):
        wafer = plan["wafer"]
        r_safe = (float(wafer["diameter_mm"]) / 2.0 - float(wafer["edge_exclusion_mm"])) * 1000.0
        safe_um2 = math.pi * r_safe * r_safe
        cmap = self.catalog_map()
        chips = plan.get("chips") or []
        orig_um2 = 0.0
        by_layer_map: dict[tuple[int, int], float] = {}
        for c in chips:
            dev = cmap.get(c["raw_source"])
            if not dev:
                continue
            area = dev["w"] * dev["h"] * 0.24
            orig_um2 += area
            layers = dev.get("layers") or [[1, 0]]
            for lyr in layers:
                key = (int(lyr[0]), int(lyr[1]))
                by_layer_map[key] = by_layer_map.get(key, 0.0) + area / len(layers)

        fill = plan.get("fill") or {}
        fill_enabled = bool(fill.get("enabled"))
        fill_layer = None
        fill_preview = []
        fill_um2 = 0.0
        if fill_enabled:
            used_layers = {tuple(l) for d in self.catalog for l in d.get("layers", [])}
            if fill.get("layer"):
                fill_layer = [int(fill["layer"][0]), int(fill["layer"][1])]
            else:
                cand = 200
                while (cand, 0) in used_layers:
                    cand += 1
                fill_layer = [cand, 0]
            pitch = max(10.0, float(fill.get("pitch_um", 100)))
            width = max(1.0, float(fill.get("width_um", 5)))
            duty = float(fill.get("duty", 0.6)) if fill.get("pattern") == "staggered" else 1.0
            fill_um2 = max(0.0, (safe_um2 - orig_um2) * min(0.5, (width / pitch) * duty))
            # Generate deterministic sample preview segments inside safe circle
            step = max(pitch * 15, r_safe / 8.0)
            y = -r_safe * 0.85
            while y <= r_safe * 0.85 and len(fill_preview) < 120:
                half = math.sqrt(max(0.0, r_safe * r_safe - y * y)) * 0.9
                if fill.get("pattern") == "vertical":
                    fill_preview.append([round(y, 1), round(-half, 1), round(y, 1), round(half, 1)])
                elif fill.get("pattern") == "diagonal":
                    fill_preview.append([round(-half * 0.7, 1), round(y - half * 0.3, 1), round(half * 0.7, 1), round(y + half * 0.3, 1)])
                else:
                    fill_preview.append([round(-half, 1), round(y, 1), round(half, 1), round(y, 1)])
                y += step

        union_um2 = orig_um2 + fill_um2
        coverage = {
            "safe_um2": round(safe_um2, 2),
            "original_um2": round(orig_um2, 2),
            "fill_um2": round(fill_um2, 2),
            "overlap_um2": 0.0,
            "union_um2": round(union_um2, 2),
            "original_ratio": round(orig_um2 / safe_um2, 6) if safe_um2 > 0 else None,
            "fill_ratio": round(fill_um2 / safe_um2, 6) if safe_um2 > 0 else None,
            "union_ratio": round(union_um2 / safe_um2, 6) if safe_um2 > 0 else None,
            "fill_share": round(fill_um2 / union_um2, 6) if union_um2 > 0 else None,
            "by_layer": [
                {"layer": [k[0], k[1]], "area_um2": round(v, 2), "ratio": round(v / safe_um2, 6) if safe_um2 > 0 else None}
                for k, v in sorted(by_layer_map.items())
            ],
        }
        return coverage, fill_layer, fill_preview, bool(fill_enabled and len(fill_preview) >= 12)


def make_handler(ws: MockWorkspaceState):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):
            pass

        def _send(self, code: int, body: bytes, ctype: str):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)

        def _json(self, code: int, obj: dict):
            self._send(code, json.dumps(obj, ensure_ascii=False).encode("utf-8"), "application/json; charset=utf-8")

        def _check_token(self) -> bool:
            if self.headers.get("X-Wafer-Token") != ws.token:
                self._json(403, {"error": "Invalid or missing X-Wafer-Token", "code": "FORBIDDEN"})
                return False
            return True

        def _read_json(self):
            length = int(self.headers.get("Content-Length", "0") or 0)
            raw = self.rfile.read(length) if length > 0 else b"{}"
            return json.loads(raw.decode("utf-8"))

        def do_GET(self):
            path = urlparse(self.path).path
            if path == "/" or path == "/index.html":
                target = WEB_DIR / "index.html"
                self._send(200, target.read_bytes(), "text/html; charset=utf-8")
                return
            if path.startswith("/web/"):
                rel = path[len("/web/"):]
                target = (WEB_DIR / rel).resolve()
                if not str(target).startswith(str(WEB_DIR.resolve())) or not target.is_file():
                    self._json(404, {"error": "Static file not found"})
                    return
                ctype, _ = mimetypes.guess_type(str(target))
                if target.suffix == ".js":
                    ctype = "application/javascript; charset=utf-8"
                elif target.suffix == ".css":
                    ctype = "text/css; charset=utf-8"
                self._send(200, target.read_bytes(), ctype or "application/octet-stream")
                return
            if path == "/api/init":
                self._json(200, {"catalog": ws.catalog, "plan": ws.plan, "base_sha256": ws.base_sha256, "token": ws.token})
                return
            if path == "/api/profiles":
                self._json(200, {"profiles": PROFILES})
                return
            if path == "/api/modules":
                self._json(200, {"ok": True, "api_version": 1, "modules": ws.modules, "result": None, "error": None})
                return
            if path.startswith("/api/artifacts/"):
                name = path[len("/api/artifacts/"):]
                if name in ws.artifacts:
                    self._send(200, ws.artifacts[name], "application/octet-stream")
                    return
                self._json(404, {"error": "Artifact not found"})
                return
            self._json(404, {"error": f"Unknown endpoint {path}"})

        def do_POST(self):
            path = urlparse(self.path).path
            if not self._check_token():
                return

            if path == "/api/demo":
                ws.catalog = make_demo_catalog()
                ws.plan = default_plan()
                ws.base_sha256 = _sha256_json(ws.plan)
                ws.last_preview_sha256 = None
                self._json(200, {"catalog": ws.catalog, "plan": ws.plan, "base_sha256": ws.base_sha256, "token": ws.token})
                return

            if path == "/api/rescan_inputs":
                self._json(200, {"catalog": ws.catalog, "plan": ws.plan, "base_sha256": ws.base_sha256, "token": ws.token})
                return

            if path == "/api/import":
                length = int(self.headers.get("Content-Length", "0") or 0)
                body = self.rfile.read(length)
                # Extract uploaded filenames from multipart body
                names = re.findall(rb'filename="([^"]+)"', body)
                if not names:
                    self._json(422, {"error": "No .gds files found in multipart field files", "code": "INVALID_IMPORT"})
                    return
                for raw_name in names:
                    fname = raw_name.decode("utf-8", errors="replace").replace("\\", "/").split("/")[-1]
                    if not fname.lower().endswith(".gds"):
                        self._json(422, {"error": f"Unsupported file: {fname}", "code": "INVALID_IMPORT"})
                        return
                    rel = f"Imported/{fname}"
                    if any(d["raw_source"] == rel for d in ws.catalog):
                        self._json(409, {"error": f"Duplicate imported file: {rel}", "code": "DUPLICATE_FILE"})
                        return
                    sha = hashlib.sha256(body + fname.encode("utf-8")).hexdigest()
                    ws.catalog.append({
                        "raw_source": rel,
                        "source_sha256": sha,
                        "name": Path(fname).stem,
                        "name_en": Path(fname).stem,
                        "name_zh": Path(fname).stem,
                        "w": 6000,
                        "h": 3000,
                        "contours": _ring_contours(6000, 3000),
                        "layers": [[1, 0]],
                        "access": [],
                        "allowed_rots": [0, 1, 2, 3],
                        "protect_boxes": [],
                    })
                self._json(200, {"catalog": ws.catalog, "plan": ws.plan, "base_sha256": ws.base_sha256, "token": ws.token})
                return

            payload = self._read_json()

            if path == "/api/modules/run":
                mod_id = payload.get("id")
                mod = next((m for m in ws.modules if m["id"] == mod_id), None)
                if not mod:
                    self._json(404, {"ok": False, "api_version": 1, "error": {"code": "MODULE_NOT_FOUND", "message": f"Unknown module {mod_id}", "hint": "Refresh modules list"}})
                    return
                if not mod["enabled"]:
                    self._json(409, {"ok": False, "api_version": 1, "error": {"code": "MODULE_DISABLED", "message": f"Module {mod_id} is disabled", "hint": "Enable via CLI before running"}})
                    return
                plan = payload.get("plan") or ws.plan
                cols = plan.get("col_boxes") or []
                chips = plan.get("chips") or []
                counts = [sum(1 for c in chips if c.get("col_id") == b["id"]) for b in cols]
                heights = [round((b["y1"] - b["y0"]) / 1000.0, 2) for b in cols]
                spread = round((max(heights) - min(heights)), 2) if len(heights) >= 2 else 0.0
                empty_cols = [b["name"] for b, cnt in zip(cols, counts) if cnt == 0]
                self._json(200, {
                    "ok": True,
                    "api_version": 1,
                    "result": {
                        "rows": [
                            {"key": "column_count", "labels": {"en": "Columns", "zh": "列框总数"}, "value": len(cols), "unit": ""},
                            {"key": "placed_chips", "labels": {"en": "Placed Dies", "zh": "已排芯片"}, "value": len(chips), "unit": ""},
                            {"key": "height_spread", "labels": {"en": "Height Spread", "zh": "列高极差"}, "value": spread, "unit": "mm"},
                            {"key": "empty_columns", "labels": {"en": "Empty Columns", "zh": "空列提示"}, "value": ", ".join(empty_cols) if empty_cols else "None", "unit": ""},
                        ]
                    },
                })
                return

            if path in ("/api/plan/arrange", "/api/plan/check", "/api/plan/save", "/api/plan/preview", "/api/plan/export"):
                plan = payload.get("plan")
                base_sha = payload.get("base_sha256")
                if not isinstance(plan, dict):
                    self._json(422, {"error": "Missing plan object", "code": "INVALID_PLAN"})
                    return
                if path in ("/api/plan/save", "/api/plan/export") and base_sha != ws.base_sha256:
                    self._json(409, {"error": "Draft modified elsewhere (base_sha256 mismatch)", "code": "STALE_PLAN", "hint": "Reload latest plan"})
                    return

                if path == "/api/plan/arrange":
                    mode = payload.get("mode", "fill")
                    if mode not in ("once", "fill", "balanced"):
                        self._json(422, {"error": f"Invalid mode: {mode}", "code": "INVALID_MODE"})
                        return
                    arranged = ws.arrange(plan, mode)
                    res, err = ws.validate_plan(arranged)
                    if err:
                        self._json(422, {"error": err[2], "code": err[0], "field": err[1]})
                        return
                    issues, stats = res
                    ws.plan = arranged
                    ws.base_sha256 = _sha256_json(ws.plan)
                    ws.last_preview_sha256 = None
                    self._json(200, {"plan": ws.plan, "base_sha256": ws.base_sha256, "issues": issues, "stats": stats})
                    return

                res, err = ws.validate_plan(plan)
                if err:
                    self._json(422, {"error": err[2], "code": err[0], "field": err[1]})
                    return
                issues, stats = res

                if path == "/api/plan/check":
                    self._json(200, {"plan": plan, "base_sha256": ws.base_sha256, "issues": issues, "stats": stats})
                    return

                if path == "/api/plan/save":
                    ws.plan = plan
                    ws.base_sha256 = _sha256_json(ws.plan)
                    self._json(200, {"plan": ws.plan, "base_sha256": ws.base_sha256, "issues": issues, "stats": stats})
                    return

                if path == "/api/plan/preview":
                    plan_sha = _sha256_json(plan)
                    cov, fill_layer, fill_preview, truncated = ws.compute_coverage_and_fill(plan)
                    preview_sha = _sha256_json({"plan_sha": plan_sha, "catalog": [d["source_sha256"] for d in ws.catalog], "engine": "0.1.0-mock"})
                    ws.last_preview_sha256 = preview_sha
                    ws.last_preview_plan_sha = plan_sha
                    self._json(200, {
                        "plan": plan,
                        "base_sha256": ws.base_sha256,
                        "issues": issues,
                        "stats": stats,
                        "preview_sha256": preview_sha,
                        "coverage": cov,
                        "fill_layer": fill_layer,
                        "fill_preview": fill_preview,
                        "fill_preview_truncated": truncated,
                    })
                    return

                if path == "/api/plan/export":
                    req_preview = payload.get("preview_sha256")
                    plan_sha = _sha256_json(plan)
                    if not req_preview or req_preview != ws.last_preview_sha256 or plan_sha != ws.last_preview_plan_sha:
                        self._json(409, {"error": "Stale or missing preview_sha256", "code": "STALE_PREVIEW", "hint": "Run Preview again before export"})
                        return
                    blocking = [iss for iss in issues if iss.get("code") != "UNPLACED"]
                    if blocking:
                        self._json(422, {"error": "Layout has blocking validation issues", "code": "EXPORT_BLOCKED", "issues": blocking})
                        return
                    if not plan.get("chips"):
                        self._json(422, {"error": "Cannot export an empty wafer", "code": "EMPTY_WAFER"})
                        return
                    cov, fill_layer, _, _ = ws.compute_coverage_and_fill(plan)
                    ws.plan = plan
                    ws.base_sha256 = _sha256_json(ws.plan)
                    ws.artifacts = {
                        "wafer.gds": b"\x00\x06\x00\x02\x02\x58",
                        "layout.wafer.json": json.dumps(plan, indent=2, ensure_ascii=False).encode("utf-8"),
                        "placements.csv": ("id,raw_source,x,y,rot,col_id\n" + "\n".join(
                            f"{c['id']},{c['raw_source']},{c['x']},{c['y']},{c['rot']},{c.get('col_id') or ''}" for c in plan.get("chips", [])
                        )).encode("utf-8"),
                        "manifest.json": json.dumps({"preview_sha256": req_preview, "stats": stats, "coverage": cov}, indent=2).encode("utf-8"),
                    }
                    artifacts_list = [{"name": k, "url": f"/api/artifacts/{k}"} for k in ("wafer.gds", "layout.wafer.json", "placements.csv", "manifest.json")]
                    self._json(200, {
                        "plan": ws.plan,
                        "base_sha256": ws.base_sha256,
                        "issues": issues,
                        "stats": stats,
                        "coverage": cov,
                        "fill_layer": fill_layer,
                        "artifacts": artifacts_list,
                    })
                    return

            self._json(404, {"error": f"Unknown POST endpoint {path}"})

    return Handler


def bind_fixture(port: int, handler) -> ThreadingHTTPServer:
    host = "127.0.0.1"
    if port != 0:
        return ThreadingHTTPServer((host, port), handler)

    # An OS-selected ephemeral port can be unsafe for Chromium navigation.
    attempts = 32
    ports = secrets.SystemRandom().sample(range(49152, 65536), attempts)
    last_error = None
    for candidate in ports:
        try:
            return ThreadingHTTPServer((host, candidate), handler)
        except OSError as error:
            # TCPServer closes the socket if its constructor fails to bind.
            if (error.errno not in {errno.EADDRINUSE, errno.EACCES, errno.EPERM}
                    and getattr(error, "winerror", None) not in {10013, 10048}):
                raise
            last_error = error
    raise RuntimeError(f"Could not bind fixture after {attempts} loopback port attempts") from last_error


def main():
    parser = argparse.ArgumentParser(description="HELIOS synthetic API fixture server")
    parser.add_argument("--port", type=int, default=0)
    parser.add_argument("--demo", action="store_true")
    args = parser.parse_args()

    ws = MockWorkspaceState(start_demo=args.demo)
    server = bind_fixture(args.port, make_handler(ws))
    host, port = server.server_address
    print(f"http://{host}:{port}/", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
