"""Open the public demo dies as an editable layout in a fresh workspace."""

import argparse
import json
from pathlib import Path
from tempfile import mkdtemp

from wafer_studio.__main__ import serve
from wafer_studio.model import DEFAULT_WAFER, ValidationError, validate_wafer
from wafer_studio.sources import is_link
from wafer_studio.workspace import Workspace
from wafer_studio.presets import prepare


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("diameter", type=float, default=None, nargs="?", help="Wafer diameter in millimetres, e.g. 127.5.")
    sets = parser.add_mutually_exclusive_group()
    sets.add_argument("--silicon", action="store_true", help="Six compact silicon photonics dies. Defaults to a 22 x 33 mm field.")
    sets.add_argument("--mpw", action="store_true", help="200 mm silicon photonics, one 26 x 33 mm field.")
    sets.add_argument("--mixed", action="store_true", help="Combine the 20 original and six compact example dies.")
    parser.add_argument("--flat", type=float, default=0, metavar="MM", help="Bottom chord length in mm.")
    parser.add_argument("--field", type=float, nargs=2, metavar=("WIDTH", "HEIGHT"),
                        help="Use one centred rectangular exposure field in mm.")
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--prepare-only", action="store_true", help="Save a new workspace and exit.")
    args = parser.parse_args()
    if args.diameter is None:
        args.diameter = 200 if args.mpw or args.silicon else 100
    config = dict(DEFAULT_WAFER, diameter_mm=args.diameter, flat_length_mm=args.flat)
    if args.mpw:
        config["gap_um"] = 150
        args.field = args.field or (26, 33)
    if args.silicon and not args.field:
        args.field = (22, 33)
    if args.field:
        if min(args.field) <= 0:
            parser.error("Field width and height must both be positive.")
        config.update(field_width_mm=args.field[0], field_height_mm=args.field[1])
    try:
        wafer = validate_wafer(config)
    except ValidationError as error:
        parser.error(str(error))
    root = Path(__file__).resolve().parents[1]
    parent = root / "showcase workspaces"
    if is_link(parent):
        parser.error("The showcase directory cannot be a link or junction.")
    parent.mkdir(exist_ok=True)
    args.workspace = Path(mkdtemp(prefix=f"{args.diameter}mm-", dir=parent))
    ws = Workspace(args.workspace, root)
    family = "mpw" if args.mpw else "coupons" if args.silicon else "mixed" if args.mixed else "gallery"
    with ws.locked():
        try:
            saved = prepare(ws, family, wafer)
        except ValidationError as error:
            parser.error(str(error))
        print(json.dumps(dict(workspace=str(ws.root), sources=len(ws.catalog()[0]), stats=saved["stats"])), flush=True)
    if not args.prepare_only:
        args.demo = False
        serve(args)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
