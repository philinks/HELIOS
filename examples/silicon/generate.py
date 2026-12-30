"""Deterministic, original Si photonics placement coupons. Dimensions in micrometres."""
import hashlib
import json
import math
from pathlib import Path

import klayout.db as db

ROOT = Path(__file__).resolve().parent
# Bottom-left and top-right corners are set by four L-shaped registration marks.
# All optical sketches use 1/0. No process layers or imported geometry are needed.
DESIGNS = (
    ("dual-ring", "Dual ring", "双微环", 400, 150),
    ("mzi", "MZI", "马赫-曾德尔干涉仪", 600, 180),
    ("mmi-tree", "1 × 4 MMI", "1 × 4 多模干涉分束器", 800, 240),
    ("coupler-bank", "Coupler bank", "定向耦合器组", 900, 420),
    ("folded-delay", "Folded delay", "折返延迟线", 1200, 540),
    ("ring-bank", "Ring bank", "微环阵列", 1500, 640),
)


def points(coords):
    return [db.Point(round(x*1000), round(y*1000)) for x, y in coords]


def build(name, width, height, target):
    layout = db.Layout()
    layout.dbu = .001
    top = layout.create_cell("SIPH_" + name.upper().replace("-", "_"))
    core, marks = layout.layer(1, 0), layout.layer(10, 0)
    x, y = width / 2, height / 2
    for sx in [-1, 1]:
        for sy in [-1, 1]:
            top.shapes(marks).insert(db.Path(points([
                (sx*(x-13), sy*(y-1)), (sx*(x-1), sy*(y-1)), (sx*(x-1), sy*(y-13))
            ]), 2000))

    def guide(*coords):
        top.shapes(core).insert(db.Path(points(coords), 500))

    def arc(cx, cy, r, start=0, sweep=math.tau, n=80):
        return [(cx + r*math.cos(start+sweep*i/n), cy + r*math.sin(start+sweep*i/n))
                for i in range(n+1)]

    def ring(cx, cy, radius):
        # An annulus has a single continuous outer edge and a closed inner edge.
        # Repeating the first point of an open PATH would leave a cap seam.
        hull = arc(cx, cy, radius + .25)[:-1]
        hole = arc(cx, cy, radius - .25)[:-1]
        polygon = db.Polygon(points(hull))
        polygon.insert_hole(points(hole))
        top.shapes(core).insert(polygon)

    def bend(x0, y0, x1, y1):
        return [(x0+(x1-x0)*i/40, y0+(y1-y0)*(.5-.5*math.cos(math.pi*i/40))) for i in range(41)]

    def mmi_bend(x0, y0, x1, y1, *, from_mmi=False, into_mmi=False):
        # The guide is horizontal from 1 µm inside each MMI wall to 1 µm
        # outside it. Keep the remaining cosine samples in their old positions.
        route = bend(x0, y0, x1, y1)
        if from_mmi:
            route[:1] = [(x0 - 1, y0), (x0 + 1, y0)]
        if into_mmi:
            route[-1:] = [(x1 - 1, y1), (x1 + 1, y1)]
        return route

    def mmi(cx, cy):
        top.shapes(core).insert(db.Box(*points([(cx-15,cy-3),(cx+15,cy+3)])))

    if name == "dual-ring":
        for polarity in (-1, 1):
            guide((-x, polarity*29.75), (x, polarity*29.75))
        for cx in (-54, 54):
            ring(cx, 0, 29)
    elif name == "mzi":
        guide((-x, 0), (-217, 0))
        guide((217, 0), (x, 0))
        mmi(-203, 0)
        mmi(203, 0)
        for side, h in ((1, 57), (-1, -45)):
            guide(*mmi_bend(-188, 1.6*side, -76, h, from_mmi=True),
                  *mmi_bend(76, h, 188, 1.6*side, into_mmi=True))
    elif name == "mmi-tree":
        guide((-x, 0), (-273, 0))
        mmi(-259, 0)
        for side in (-1, 1):
            cy = side*60
            guide(*mmi_bend(-244, side*1.6, -84, cy, from_mmi=True), (68, cy))
            mmi(82, cy)
            for branch in (-1, 1):
                h = cy + branch*31
                guide(*mmi_bend(97, cy+1.6*branch, 258, h, from_mmi=True), (x, h))
    elif name == "coupler-bank":
        for i, cy in enumerate((-147, -49, 49, 147)):
            a = 24 + i*32
            for s in (-1, 1):
                h = cy + s*29
                guide((-x,h), *bend(-260,h,-a,cy+.38*s), *bend(a,cy+.38*s,260,h), (x,h))
    elif name == "folded-delay":
        pts = [(-x,-256)]
        for i in range(8):
            side = 1 if i % 2 == 0 else -1
            pts.extend(arc(side*472, -224+i*64, 32, -math.pi/2, side*math.pi, 48))
        guide(*pts, (x,256))
    elif name == "ring-bank":
        for j, cy in enumerate([-222,-74,74,222]):
            guide((-x,cy-39), (x,cy-39))
            for i in range(8):
                r = 29 + j*2 + i
                ring((i-3.5)*164, cy-39+.75+r, r)
    else:
        raise ValueError(name)

    assert top.bbox() == db.Box(-width*500,-height*500,width*500,height*500)
    opt = db.SaveLayoutOptions()
    opt.gds2_libname = "SIPH_PLACEMENT"
    opt.gds2_write_timestamps = False
    target.parent.mkdir(parents=True, exist_ok=True)
    layout.write(str(target), opt)


def generate(root):
    devices = []
    for name, en, zh, w, h in DESIGNS:
        raw = f"SiPh/{name}.gds"
        target = root / "gds" / raw
        build(name, w, h, target)
        check = db.Layout()
        check.read(str(target))
        assert check.top_cell().bbox() == db.Box(-w*500,-h*500,w*500,h*500)
        devices.append(dict(raw_source=raw, name=en, name_en=en, name_zh=zh, width_um=w, height_um=h,
                            source_sha256=hashlib.sha256(target.read_bytes()).hexdigest(), allowed_rots=[0, 2]))
    (root / "catalog.json").write_text(json.dumps(dict(devices=devices), indent=2, ensure_ascii=False)+"\n",
                                       encoding="utf-8", newline="\n")


if __name__ == "__main__":
    generate(ROOT)
