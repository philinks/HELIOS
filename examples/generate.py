"""Create original GDS dies for wafer-placement demonstrations."""

import argparse
import hashlib
import json
import math
import struct
from pathlib import Path

import klayout.db as kdb

from awg_geometry import SOI, capsule_contour, closed_ring, easing, insert_array


ROOT = Path(__file__).resolve().parent


DBU = 0.001


def box(cell, layer, x0, y0, x1, y1):
    cell.shapes(layer).insert(kdb.Box(*(round(v / DBU) for v in (x0, y0, x1, y1))))


def path(cell, layer, points, width=3):
    grid = [kdb.Point(round(x / DBU), round(y / DBU)) for x, y in points]
    cell.shapes(layer).insert(kdb.Path(grid, round(width / DBU)))


def polygon(cell, layer, points, hole=()):
    def grid(contour):
        return [kdb.Point(round(x / DBU), round(y / DBU)) for x, y in contour]

    shape = kdb.Polygon(grid(points))
    if hole:
        shape.insert_hole(grid(hole))
    cell.shapes(layer).insert(shape)


def line(cell, layer, a, b, width=3):
    path(cell, layer, [a, b], width)


def transition(x0, x1, y0, y1, count=44):
    return [(x0 + (x1 - x0) * i / count, y0 + (y1 - y0) * easing(i / count))
            for i in range(count + 1)]


def ring(cell, layer):
    for y in (-28, 28):
        line(cell, layer, (-100, y), (100, y))
    for x in (-46, 46):
        closed_ring(cell, layer, x, 0, 23, 3)


def mzi(cell, layer):
    # Constant-width straight stems and rounded splitter/combiner openings.
    nose_x, nose_r = 51, 1.6
    upper = [(-110, 1.5), *transition(-80, -nose_x, 1.5, nose_r + 3),
             *transition(-nose_x, -22, nose_r + 3, 23)[1:], (22, 23),
             *transition(22, nose_x, 23, nose_r + 3)[1:],
             *transition(nose_x, 80, nose_r + 3, 1.5)[1:], (110, 1.5)]
    inner_top = transition(-nose_x, -22, nose_r, 20) + transition(22, nose_x, 20, nose_r)
    inner_right = [(nose_x + nose_r * math.sin(math.pi * i / 32),
                    nose_r * math.cos(math.pi * i / 32)) for i in range(1, 32)]
    inner_bottom = [(x, -y) for x, y in reversed(inner_top)]
    inner_left = [(-x, -y) for x, y in inner_right]
    polygon(cell, layer, upper + [(x, -y) for x, y in reversed(upper)],
            inner_top + inner_right + inner_bottom + inner_left)


def coupler(cell, layer):
    for sign in (-1, 1):
        route = [(-100, 25), *transition(-75, -25, 25, 6), (25, 6),
                 *transition(25, 75, 6, 25)[1:], (100, 25)]
        path(cell, layer, [(x, sign * y) for x, y in route])


def spiral(cell, layer):
    radius = 13
    route = [(-105, -52)]
    for lane in range(5):
        y = -52 + 2 * radius * lane
        side = 1 if lane % 2 == 0 else -1
        target = side * (105 if lane == 4 else 78)
        route.append((target, y))
        if lane < 4:
            for index in range(1, 65):
                angle = math.pi * index / 64
                route.append((target + side * radius * math.sin(angle),
                              y + radius * (1 - math.cos(angle))))
    path(cell, layer, route, 4)


def grating(cell, layer):
    line(cell, layer, (-100, 0), (100, 0), 4)
    for x in range(-80, 81, 10):
        line(cell, layer, (x, -28), (x, 28), 2)


def awg(cell, layer):
    insert_array(cell, layer, SOI, 1, 3)


def disk(cell, layer):
    line(cell, layer, (-100, -22.5), (100, -22.5))
    cell.shapes(layer).insert(kdb.Polygon(capsule_contour(0, 17, 0, 34, 96)))


def crossing(cell, layer):
    for sign in (-1, 1):
        route = [(-126, -50), *transition(-96, 96, -50, 50), (126, 50)]
        path(cell, layer, [(x, sign * y) for x, y in route], 5)


def racetrack(cell, layer):
    closed_ring(cell, layer, 0, 0, 28, 3, half_run=45)
    for y in (-40, 40):
        line(cell, layer, (-110, y), (110, y))


def hybrid(cell, layer):
    electrode = cell.layout().layer(10, 0)
    marker = cell.layout().layer(20, 0)
    for sign in (-1, 1):
        line(cell, layer, (-120, sign * 22), (120, sign * 22))
        for x in (-90, -45, 0, 45, 90):
            y0, y1 = sorted((sign * 78, sign * 98))
            box(cell, electrode, x - 10, y0, x + 10, y1)
            line(cell, electrode, (x, sign * 34), (x, sign * 80), 3)
        y0, y1 = sorted((sign * 62, sign * 68))
        for a, b in ((-120, -106), (106, 120)):
            box(cell, marker, a, y0, b, y1)


def facet(cell, layer):
    electrode = cell.layout().layer(10, 0)
    marker = cell.layout().layer(20, 0)
    for y in (-36, -18, 0, 18, 36):
        line(cell, layer, (-115, y), (115, y), 2)
    for x in (-85, -45, 0, 45, 85):
        box(cell, electrode, x - 8, 72, x + 8, 88)
    for a, b in ((-65, -49), (49, 65)):
        box(cell, marker, -125, a, -117, b)
    box(cell, marker, -18, -80, 18, -72)


def hierarchical(cell, layer):
    child = cell.layout().create_cell('REUSED_TEST_SITE')
    marker = cell.layout().layer(20, 0)
    box(child, marker, -24, -16, 24, -14)
    box(child, marker, -24, 14, 24, 16)
    box(child, marker, -24, -14, -22, 14)
    box(child, marker, 22, -14, 24, 14)
    closed_ring(child, layer, 0, 0, 8, 2)
    cell.insert(kdb.CellInstArray(child.cell_index(), kdb.Trans(140000, 0)))
    cell.insert(kdb.CellInstArray(child.cell_index(), kdb.Trans(0, 130000)))


# Principal west access of each repeated unit. The reuse coupon has an
# annotation stopping 10 um ahead of its passive marker frame.
WEST_ACCESS = {
    ring: (-100, -28), spiral: (-105, -52), grating: (-100, 0), mzi: (-110, 0),
    crossing: (-126, -50), awg: (-SOI.facet_x, SOI.focus[1]), disk: (-100, -22.5),
    coupler: (-100, -25), racetrack: (-110, -40), facet: (-115, 0),
    hybrid: (-120, 22), hierarchical: (-34, 130),
}


def protected_sites(draw):
    if draw is facet:
        return ([(x - 8, 72, x + 8, 88) for x in (-85, -45, 0, 45, 85)]
                + [(-125, -65, -117, -49), (-125, 49, -117, 65), (-18, -80, 18, -72)])
    if draw is hybrid:
        return [(x - 10, y - 10, x + 10, y + 10)
                for x in (-90, -45, 0, 45, 90) for y in (-88, 88)]
    if draw is hierarchical:
        return [(-24, 114, 24, 146), (116, -16, 164, 16)]
    return []



def normalize_timestamps(p):
    data = bytearray(p.read_bytes())
    i = 0
    fixed = struct.pack('>12h', 2026, 1, 1, 0, 0, 0, 2026, 1, 1, 0, 0, 0)
    while i + 4 <= len(data):
        n = int.from_bytes(data[i:i + 2], 'big')
        typ = data[i + 2]
        if n < 4 or i + n > len(data):
            raise ValueError(f'invalid GDS record at {i}')
        if typ in (1, 5) and n == 28:
            data[i + 4:i + 28] = fixed
        i += n
    p.write_bytes(data)

def build(output, rel, name, draw, optical, probe):
    ly = kdb.Layout()
    ly.dbu = DBU
    top = ly.create_cell(name.upper().replace(' ', '_').replace('-', '_'))
    unit = ly.create_cell('TEST_UNIT')
    draw(unit, ly.layer(1, 0))
    nx, ny = (7, 5)
    px, py = (900000, 600000)
    top.insert(kdb.CellInstArray(unit.cell_index(), kdb.Trans(-3 * px, -2 * py),
                                kdb.Vector(px, 0), kdb.Vector(0, py), nx, ny))
    raw = top.bbox()
    routes = ly.layer(30, 0)
    pads = ly.layer(40, 0)
    optical_y = []
    probe_x = []
    pad_boxes = []
    access = []
    if optical:
        port_x, port_y = WEST_ACCESS[draw]
        west = min(raw.left * DBU, port_x - 3 * px * DBU) - 95
        for j in range(ny):
            y = (-2 + j) * py * DBU + port_y
            line(top, routes, (west, y), (port_x - 3 * px * DBU, y), 6)
            optical_y.append(y)
    if probe:
        edge = raw.top * DBU
        # Only the two electrode coupons have a 10/0 terminal at this x.
        lead_start = edge - 1 if draw in (facet, hybrid) else edge + 20
        for i in range(nx):
            x = (-3 + i) * px * DBU
            box(top, pads, x - 40, edge + 100, x + 40, edge + 180)
            line(top, pads, (x, lead_start), (x, edge + 101), 8)
            probe_x.append(x)
            pad_boxes.append([x - 40, edge + 100, x + 40, edge + 180])
    sites = protected_sites(draw)
    for yy in range(ny):
        for xx in range(nx):
            ux = (-3 + xx) * px * DBU
            uy = (-2 + yy) * py * DBU
            for x0, y0, x1, y1 in sites:
                pad_boxes.append([ux + x0, uy + y0, ux + x1, uy + y1])

    p = output / 'gds' / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    ly.write(str(p))
    normalize_timestamps(p)
    readback = kdb.Layout()
    readback.read(str(p))
    bbox = readback.top_cell().bbox()
    cx = (bbox.left + bbox.right) * DBU / 2
    cy = (bbox.bottom + bbox.top) * DBU / 2
    for y in optical_y:
        access.append({'kind': 'optical', 'side': 'W', 'span_um': [round(y - cy - 3, 4), round(y - cy + 3, 4)]})
    for x in probe_x:
        access.append({'kind': 'probe', 'side': 'N', 'span_um': [round(x - 40 - cx, 4), round(x + 40 - cx, 4)]})
    protects = [[round(x0 - cx, 4), round(y0 - cy, 4), round(x1 - cx, 4), round(y1 - cy, 4)]
                for x0, y0, x1, y1 in pad_boxes]
    return p, readback, bbox, access, protects


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=ROOT)
    output = parser.parse_args().output

    specs = [
        ('SiN/ring-bank.gds', 'SiN ring resonator bank', ring),
        ('SiN/spiral-delay-line.gds', 'SiN spiral delay test die', spiral),
        ('SiO2/grating-test-array.gds', 'SiO2 grating test array', grating),
        ('SiO2/mach-zehnder.gds', 'SiO2 Mach-Zehnder test circuit', mzi),
        ('SOI/waveguide-crossings.gds', 'SOI crossing and route test', crossing),
        ('SOI/awg-schematic.gds', 'SOI schematic AWG test die', awg),
        ('InP/disk-resonator.gds', 'InP disk resonator test die', disk),
        ('InP/directional-coupler.gds', 'InP directional coupler test', coupler),
        ('Lithium-Niobate/racetrack-filter.gds', 'Lithium niobate racetrack filter', racetrack),
        ('Lithium-Niobate/facet-test-coupon.gds', 'Lithium niobate facet and electrode coupon', facet),
        ('Hybrid/photonic-electrical-test.gds', 'Hybrid photonic electrical test die', hybrid),
        ('Hybrid/reused-test-sites.gds', 'Hybrid reused hierarchical test sites', hierarchical),
        ('SiN/test-die.gds', 'SiN test die alternate A', ring),
        ('SOI/test-die.gds', 'SOI test die alternate B', crossing),
    ]
    profiles = {
        'SiN': (True, False, [0, 1, 2, 3]),
        'SiO2': (True, False, [0, 2]),
        'SOI': (True, True, [0, 2]),
        'InP': (True, True, [0]),
        'Lithium-Niobate': (True, True, [0, 2]),
        'Hybrid': (True, True, [0, 1, 2, 3]),
    }
    names_zh = {
        'SiN/ring-bank.gds': '\u6c2e\u5316\u7845\u8c10\u632f\u5668\u9635\u5217',
        'SiN/spiral-delay-line.gds': '\u6c2e\u5316\u7845\u5ef6\u8fdf\u7ebf',
        'SiO2/grating-test-array.gds': '\u4e8c\u6c27\u5316\u7845\u5149\u6805\u6d4b\u8bd5\u9635\u5217',
        'SiO2/mach-zehnder.gds': '\u4e8c\u6c27\u5316\u7845\u9a6c\u8d6b-\u66fe\u5fb7\u5c14\u5e72\u6d89\u4eea',
        'SOI/waveguide-crossings.gds': 'SOI \u6ce2\u5bfc\u4ea4\u53c9\u6d4b\u8bd5\u7247',
        'SOI/awg-schematic.gds': 'SOI \u9635\u5217\u6ce2\u5bfc\u5149\u6805\u6d4b\u8bd5\u7247',
        'InP/disk-resonator.gds': '\u78f7\u5316\u94df\u5fae\u76d8\u8c10\u632f\u5668',
        'InP/directional-coupler.gds': '\u78f7\u5316\u94df\u5b9a\u5411\u8026\u5408\u5668',
        'Lithium-Niobate/racetrack-filter.gds': '\u94cc\u9178\u9502\u8dd1\u9053\u8c10\u632f\u5668',
        'Lithium-Niobate/facet-test-coupon.gds': '\u94cc\u9178\u9502\u7aef\u9762\u7535\u6781\u6d4b\u8bd5\u7247',
        'Hybrid/photonic-electrical-test.gds': '\u5149\u7535\u878d\u5408\u6d4b\u8bd5\u82af\u7247',
        'Hybrid/reused-test-sites.gds': '\u5c42\u7ea7\u590d\u7528\u6d4b\u8bd5\u5355\u5143',
        'SiN/test-die.gds': '\u6c2e\u5316\u7845\u6d4b\u8bd5\u82af\u7247',
        'SOI/test-die.gds': 'SOI \u6d4b\u8bd5\u82af\u7247',
    }
    items = []
    for relative, name, draw in specs:
        platform = relative.split('/')[0]
        optical, probe, allowed_rots = profiles[platform]
        source, layout, bbox, access, protect = build(output, relative, name, draw, optical, probe)
        layers = [[layout.get_info(i).layer, layout.get_info(i).datatype]
                  for i in layout.layer_indexes()]
        items.append({
            'raw_source': relative,
            'source_sha256': hashlib.sha256(source.read_bytes()).hexdigest(),
            'name': name,
            'name_en': name,
            'name_zh': names_zh[relative],
            'purpose': 'Synthetic geometry and topology for wafer placement teaching.',
            'platform_examples': [platform],
            'layers': layers,
            'access': access,
            'allowed_rots': allowed_rots,
            'protect_boxes': protect,
            'w_um': bbox.width() * layout.dbu,
            'h_um': bbox.height() * layout.dbu,
            'qualification': 'Geometry, topology and placement illustration only.',
        })
    catalog = {'schema_version': 1, 'devices': items}
    (output / 'catalog.json').write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + '\n', encoding='utf-8', newline='\r\n')

if __name__ == '__main__':
    main()
