"""Rebuild original placement blocks using the public SiPh sketches at 1:1."""
import hashlib
import json
from pathlib import Path

from klayout import db

ROOT = Path(__file__).resolve().parent
# Name, width, height (µm), row count, left and right caps per row.
BLOCKS = (
    ("dual-ring", 2500, 2500, 6, 2, 2),
    ("mzi", 5150, 2500, 6, 1, 1),
    ("mmi-tree", 10450, 5150, 10, 1, 4),
    ("coupler-bank", 2500, 5150, 8, 8, 8),
    ("folded-delay", 5150, 5150, 7, 1, 1),
    ("ring-bank", 10450, 10450, 12, 4, 4),
)


def generate(root=ROOT):
    coupons = ROOT.parent / "silicon"
    info = json.loads((coupons / "catalog.json").read_text("utf-8"))
    rows = {Path(r["raw_source"]).stem: r for r in info["devices"]}
    devices = []
    for name, width, height, count, left_caps, right_caps in BLOCKS:
        data = rows[name]
        path = coupons / "gds" / data["raw_source"]
        coupon_bytes = path.read_bytes()
        coupon_sha256 = hashlib.sha256(coupon_bytes).hexdigest()
        if coupon_sha256 != data["source_sha256"]:
            raise ValueError(f"SiPh catalog SHA-256 mismatch: {data['raw_source']}")
        layout = db.Layout()
        layout.read_bytes(coupon_bytes)
        if layout.dbu != .001:
            raise ValueError(f"Unexpected SiPh grid: {data['raw_source']}")
        coupon = layout.top_cell()
        core, marks, port = layout.layer(1, 0), layout.layer(10, 0), layout.layer(2, 0)
        coupon.shapes(marks).clear()
        x, y = width * 500, height * 500
        old_x = data["width_um"] * 500
        # Keep the 500 nm paths and annuli unchanged. Every exposed cap
        # must be centred on the continuation and face the outside of the die.
        ends = set()
        for shape in coupon.shapes(core).each():
            if not shape.is_path():
                continue
            path = shape.path
            pts = list(path.each_point())
            for end, neighbor, extension in ((pts[0], pts[1], path.bgn_ext),
                                             (pts[-1], pts[-2], path.end_ext)):
                if abs(end.x) != old_x:
                    continue
                side = 1 if end.x > 0 else -1
                if (path.width != 500 or extension or path.round or
                        neighbor.y != end.y or side * (end.x - neighbor.x) <= 0 or
                        (end.x, end.y) in ends):
                    raise ValueError(f"Invalid SiPh edge cap: {name} at {end}")
                ends.add((end.x, end.y))
        measured_left = sum(px < 0 for px, _ in ends)
        measured_right = len(ends) - measured_left
        if (measured_left, measured_right) != (left_caps, right_caps):
            raise ValueError(f"Unexpected SiPh edge cap count: {name} (left {measured_left}, right {measured_right})")
        for px, py in sorted(ends):
            s = 1 if px > 0 else -1
            tip = s * (x - 250000)
            coupon.shapes(core).insert(db.Path([db.Point(px, py), db.Point(tip, py)], 500))
            coupon.shapes(core).insert(db.Polygon([
                db.Point(tip, py-250), db.Point(tip+s*130000, py-6000),
                db.Point(tip+s*130000, py+6000), db.Point(tip, py+250)]))
            for i in range(20):
                a = tip + s*(130000+i*630)
                coupon.shapes(port).insert(db.Box(a, py-6000, a+s*320, py+6000))
        top = layout.create_cell("BLOCK_" + name.upper().replace("-", "_"))
        for i in range(count):
            cy = round((i + .5) * height * 1000 / count) - y
            top.insert(db.CellInstArray(coupon.cell_index(), db.Trans(0, cy)))
        for sx in (-1, 1):
            for sy in (-1, 1):
                top.shapes(marks).insert(db.Path([db.Point(sx*(x-65000), sy*(y-2000)),
                    db.Point(sx*(x-2000), sy*(y-2000)), db.Point(sx*(x-2000), sy*(y-65000))], 4000))
        target = root / "gds" / "MPW" / (name + ".gds")
        target.parent.mkdir(exist_ok=True, parents=True)
        opt = db.SaveLayoutOptions()
        opt.gds2_libname = "MPW_PLACEMENT"
        opt.gds2_write_timestamps = False
        layout.write(str(target), opt)
        check = db.Layout()
        check.read(str(target))
        assert check.top_cell().bbox() == db.Box(-x, -y, x, y)
        devices.append(dict(data, width_um=width, height_um=height,
                            raw_source="MPW/" + target.name, test_rows=count,
                            coupon_source_sha256=coupon_sha256, source_sha256=hashlib.sha256(target.read_bytes()).hexdigest()))
    (root / "catalog.json").write_text(json.dumps(dict(devices=devices), indent=2, ensure_ascii=False)+"\n",
                                       encoding="utf-8", newline="\n")


if __name__ == "__main__":
    generate()
