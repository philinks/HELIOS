"""Build six deterministic original dies for wafer-placement demonstrations."""

from __future__ import annotations

import argparse
import math
from pathlib import Path
import struct
import sys

import klayout.db as kdb

ROOT = Path(__file__).resolve().parent
# Keep the showcase script directly runnable from any working directory.
sys.path.insert(0, str(ROOT.parent))
from awg_geometry import SHOWCASE, closed_ring, easing, insert_array

DBU_UM = 0.001
LAYER = (1, 0)
FIXED_GDS_TIME = [2026, 12, 24, 0, 0, 0] * 2
DC_GDS_TIME = [2026, 12, 24, 17, 41, 28] * 2  # Preserve the public DC file identity.


def p(x: float, y: float) -> kdb.Point:
    return kdb.Point(round(x / DBU_UM), round(y / DBU_UM))


def new_cell(name: str) -> tuple[kdb.Layout, kdb.Cell]:
    layout = kdb.Layout()
    layout.dbu = DBU_UM
    return layout, layout.create_cell(name)


def add_path(cell: kdb.Cell, points: list[tuple[float, float]], width: float) -> None:
    if len(points) < 2:
        raise ValueError("A waveguide needs at least two points")
    cell.shapes(cell.layout().layer(*LAYER)).insert(kdb.Path([p(x, y) for x, y in points], round(width / DBU_UM)))


def add_polygon(cell: kdb.Cell, points: list[tuple[float, float]]) -> None:
    cell.shapes(cell.layout().layer(*LAYER)).insert(kdb.Polygon([p(x, y) for x, y in points]))



def build_awgr() -> kdb.Layout:
    layout, cell = new_cell("AWGR_4x4_Layout_Teaching")
    insert_array(cell, layout.layer(*LAYER), SHOWCASE, 4, 4, x_shift=3000)
    return layout


def build_awg() -> kdb.Layout:
    layout, cell = new_cell("AWG_1x4_Layout_Teaching")
    insert_array(cell, layout.layer(*LAYER), SHOWCASE, 1, 4, x_shift=3000)
    return layout


def build_ring() -> kdb.Layout:
    layout, cell = new_cell("Ring_Through_Drop_Layout_Teaching")
    cx, cy, radius, width = 3000.0, 1100.0, 700.0, 34.0
    closed_ring(cell, layout.layer(*LAYER), cx, cy, radius, width, segments=180)
    add_path(cell, [(0, 1855), (6000, 1855)], width)
    add_path(cell, [(0, 345), (6000, 345)], width)
    return layout


def build_delay() -> kdb.Layout:
    layout, cell = new_cell("Delay_Smooth_Serpentine_Layout_Teaching")
    left, right, radius = 400.0, 5600.0, 150.0
    spacing = 300.0
    points = [(left, 200.0)]
    for lane in range(6):
        y = 200.0 + lane * spacing
        target_x = right if lane % 2 == 0 else left
        if points[-1] != (target_x, y):
            points.append((target_x, y))
        if lane == 5:
            break
        center_x = target_x
        center_y = y + radius
        for step in range(1, 61):
            sweep = 180 * step / 60
            angle = math.radians(-90 + sweep if lane % 2 == 0 else -90 - sweep)
            points.append((center_x + radius * math.cos(angle), center_y + radius * math.sin(angle)))
    add_path(cell, points, 30.0)
    return layout


def build_dc() -> kdb.Layout:
    """Build the symmetric directional coupler with 300 um straight ends."""
    layout, cell = new_cell("DC_S_Bend_Teaching")
    length, samples = 6000.0, 160
    for sign in (-1, 1):
        route = []
        for index in range(samples + 1):
            x = length * index / samples
            if x <= 300:
                magnitude = 850.0
            elif x < 1800:
                t = (x - 300) / 1500
                magnitude = 850 - 700 * (3 * t * t - 2 * t**3)
            elif x <= 4200:
                magnitude = 150.0
            elif x < 5700:
                t = (x - 4200) / 1500
                magnitude = 150 + 700 * (3 * t * t - 2 * t**3)
            else:
                magnitude = 850.0
            route.append((x, sign * magnitude))
        add_path(cell, route, 38.0)
    return layout



def build_y_branch() -> kdb.Layout:
    layout, cell = new_cell("Y_Branch_Teaching")
    split_x, radius, end_x = 2690, 17, 6000
    blend_start = 1800
    join_x = split_x + radius
    upper = [(0, 21)]
    for i in range(61):
        t = i / 60
        upper.append((blend_start + (join_x - blend_start) * t,
                      21 + (radius + 38 - 21) * easing(t)))
    inner = [(join_x + (end_x - join_x) * i / 140, radius + (731 - radius) * easing(i / 140))
             for i in range(141)]
    upper.extend((x, y + 38) for x, y in inner[1:])
    round_nose = [(join_x - radius * math.sin(math.pi * i / 64),
                   radius * math.cos(math.pi * i / 64)) for i in range(1, 64)]
    add_polygon(cell, upper + inner[::-1] + round_nose
                + [(x, -y) for x, y in inner] + [(x, -y) for x, y in reversed(upper)])
    return layout


def normalize_gds_timestamps(path: Path, timestamp: list[int]) -> None:
    """Fix BGNLIB and BGNSTR date records so byte-for-byte rebuilds are stable."""
    data = bytearray(path.read_bytes())
    stamp = struct.pack(">12h", *timestamp)
    offset = 0
    while offset < len(data):
        size = int.from_bytes(data[offset:offset + 2], "big")
        if size < 4 or offset + size > len(data):
            raise ValueError(f"Malformed GDS record at byte {offset}")
        record_type = data[offset + 2]
        if record_type in (0x01, 0x05) and size == 28:
            data[offset + 4:offset + 28] = stamp
        offset += size
    path.write_bytes(data)



def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=ROOT)
    output = parser.parse_args().output
    output.mkdir(parents=True, exist_ok=True)
    devices = (("AWGR.gds", build_awgr), ("AWG.gds", build_awg),
               ("Ring.gds", build_ring), ("Delay.gds", build_delay),
               ("DC.gds", build_dc), ("Y-branch.gds", build_y_branch))
    for filename, build in devices:
        target = output / filename
        build().write(str(target))
        normalize_gds_timestamps(target, DC_GDS_TIME if filename == "DC.gds" else FIXED_GDS_TIME)


if __name__ == "__main__":
    main()
