"""Smoke-test an installed checkout with the supplied synthetic examples."""

import json
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory

ROOT = Path(__file__).resolve().parents[1]


def run(*args):
    result = subprocess.run(
        [sys.executable, "-I", "-B", "-X", "utf8", *args],
        cwd=ROOT, stdout=subprocess.PIPE, encoding="utf-8",
    )
    if result.returncode:
        if result.stdout:
            print(result.stdout, file=sys.stderr)
        raise SystemExit(result.returncode)
    return result.stdout


def receipt(*args):
    result = json.loads(run(*args))
    if result.get("ok") is not True:
        raise SystemExit("The command did not confirm success.")
    return result


def main():
    try:
        import wafer_studio
        import klayout.db
    except ImportError as exc:
        raise SystemExit(f"Run install.cmd in this checkout first. {exc}") from exc
    if Path(wafer_studio.__file__).resolve().parent != ROOT / "wafer_studio":
        raise SystemExit("This Python environment is linked to a different checkout. Run install.cmd again.")

    print(f"HELIOS {wafer_studio.__version__} | checking the example library", flush=True)
    run("scripts/audit/check_examples.py")
    run("scripts/audit/check_device_geometry.py", "--preview")
    print("Examples and previews passed. Exporting a temporary demo...", flush=True)
    with TemporaryDirectory(prefix="helios-check-") as folder:
        demo = Path(folder)
        manifest = demo / "manifest.json"
        export = receipt("-m", "wafer_studio", "demo", "--mode", "once",
                         "--strategy", "wide_center", "--out", demo)
        stats = export["stats"]
        if stats["placed"] != 14 or any(stats[key] for key in (
            "outside", "overlaps", "unplaced", "gap_violations", "platform_violations"
        )):
            raise SystemExit(f"Unexpected demo layout. {stats}")
        original = manifest.read_bytes()
        digest = json.loads(original)["manifest_sha256"]
        verified = receipt("-m", "wafer_studio", "verify", manifest)
        audit = receipt("scripts/audit/check_export.py", manifest, "--inputs",
                        demo / "inputs", "--require-all")
        if not (original == manifest.read_bytes()
                and digest == verified["manifest_sha256"] == audit["manifest_sha256"]
                and verified["instances"] == audit["placements"] == stats["placed"]
                and audit["sources"] == stats["placed"] and audit["unplaced"] == 0
                and verified["column_spacing"] == audit["column_spacing"]):
            raise SystemExit("The export and its two readbacks disagree.")
    print("PASS | 14 sources, 14 placements, full coverage, matching GDS readbacks.")


if __name__ == "__main__":
    main()
