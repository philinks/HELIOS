"""Build the HELIOS desktop and engine in an isolated external staging directory."""

import argparse
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
from tempfile import NamedTemporaryFile, TemporaryDirectory
import tomllib

ROOT = Path(__file__).resolve().parents[1]
META = runpy.run_path(str(ROOT / "wafer_studio/__init__.py"))
PRODUCT = META["PRODUCT_NAME"]
VERSION = META["__version__"]
BRAND_FILES = ("helios-icon.svg", "helios-icon-16.svg", "helios-wordmark.svg")


def staged_sources(stage):

    for folder in ("wafer_studio", "web", "desktop"):
        origin = ROOT / folder
        target = stage / folder
        if folder == "desktop":
            for name in ("Cargo.toml", "Cargo.lock", "tauri.conf.json", "build.rs", "windows.py",
                         "src/main.rs", "startup/index.html", "icons/icon.png", "icons/icon.ico"):
                destination = target / name
                destination.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(origin / name, destination)
        else:
            files = sorted(origin.rglob("*"))
            for path in files:
                rel = path.relative_to(origin)
                if "__pycache__" in rel.parts or any(part.startswith(".") for part in rel.parts):
                    continue
                if folder == "wafer_studio" and path.suffix not in (".py", ".json"):
                    continue
                if folder == "web" and path.suffix not in (".js", ".html", ".css", ".svg", ".png", ".ico", ".woff2", ".json"):
                    continue
                if any(parent.is_symlink() or parent.is_junction() for parent in (path, *path.parents) if parent != ROOT.parent):
                    raise ValueError(f"A build input must not be a link: {rel}")
                if path.is_file():
                    destination = target / rel
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(path, destination)
    for subdir in ("", "silicon", "mpw"):
        origin = ROOT / "examples" / subdir
        target = stage / "examples" / subdir
        target.mkdir(parents=True, exist_ok=True)
        catalog = origin / "catalog.json"
        shutil.copyfile(catalog, target / catalog.name)
        for row in json.loads(catalog.read_text(encoding="utf-8"))["devices"]:
            relative = Path(row["raw_source"])
            if (relative.is_absolute() or relative.drive or ".." in relative.parts
                    or relative.suffix.lower() != ".gds"):
                raise ValueError("Example catalog contains an invalid relative GDS path.")
            example = origin / "gds" / relative
            if any(parent.is_symlink() or parent.is_junction() for parent in (example, *example.parents)):
                raise ValueError(f"Example must not use a link: {relative}")
            data = example.read_bytes()
            if hashlib.sha256(data).hexdigest() != row["source_sha256"]:
                raise ValueError(f"Example GDS differs from the public catalog: {relative}")
            destination = target / "gds" / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(data)
    showcase = stage / "examples/showcase"
    showcase.mkdir()
    for name in ("AWG.gds", "AWGR.gds", "DC.gds", "Delay.gds", "Ring.gds", "Y-branch.gds"):
        shutil.copyfile(ROOT / "examples/showcase" / name, showcase / name)
    # Preserve the legally required notices in the bundled engine.
    for name in ("LICENSE", "THIRD_PARTY_NOTICES.md"):
        shutil.copyfile(ROOT / name, stage / name)
    brand = stage / "desktop/startup/brand"
    brand.mkdir()
    for name in BRAND_FILES:
        shutil.copyfile(stage / "web/brand" / name, brand / name)


def cargo_env(stage, build_root, engine, timestamp, cargo):
    env = os.environ.copy()
    cargo_home = Path(env.get("CARGO_HOME") or Path.home() / ".cargo").resolve()
    env["PATH"] = os.pathsep.join([str(cargo.parent), env["PATH"]])
    env["WAFER_ENGINE_FILE"] = str(engine)
    env["WAFER_ENGINE_ID"] = hashlib.sha256(engine.read_bytes()).hexdigest()[:24]
    env["HELIOS_BUILD_TIME"] = timestamp
    env["HELIOS_BUILD_VERSION"] = VERSION
    env["HELIOS_REMAPPED_BUILD"] = "1"
    env["CARGO_TARGET_DIR"] = str(stage / "target")
    env["CARGO_INCREMENTAL"] = "0"
    env["TEMP"] = env["TMP"] = str(stage / "tmp")

    prefixes = [(Path.home(), "/_local"), (ROOT, "/_source"), (build_root, "/_build"),
                (stage, "/_helios"), (cargo_home, "/_cargo"), (cargo_home / "registry", "/_registry")]
    flags = []
    for path, neutral in sorted(prefixes, key=lambda pair: len(str(pair[0]))):
        native = str(path)
        for spelling in dict.fromkeys([native, path.as_posix(), "\\\\?\\" + native]):
            flags.append(f"--remap-path-prefix={spelling}={neutral}")
    # Cargo applies these arguments to dependencies, build scripts and the application.
    flags.append("-Clink-arg=/PDBALTPATH:%_PDB%")
    env["CARGO_ENCODED_RUSTFLAGS"] = "\x1f".join(flags)
    return env


def stamp_version(executable, timestamp):
    """Write the same version and timestamp displayed by the bundled engine."""
    import ctypes as ct
    from ctypes import wintypes as wt
    import struct

    def unicode(value):
        return (value + "\0").encode("utf-16-le")

    def block(key, value=b"", children=(), *, text=False):
        header_size = 6
        key_data = unicode(key)
        padding = bytes(-(header_size + len(key_data)) % 4)
        body = key_data + padding + value
        for child in children:
            body += bytes(-(header_size + len(body)) % 4) + child
        count = len(value) // 2 if text else len(value)
        return struct.pack("<HHH", header_size + len(body), count, int(text)) + body

    major, minor, patch = map(int, VERSION.split("."))
    high, low = (major << 16) | minor, patch << 16
    fixed = struct.pack("<13I", 0xFEEF04BD, 0x10000, high, low, high, low, 0x3F, 0,
                        0x40004, 1, 0, 0, 0)
    strings = {
        "FileDescription": PRODUCT,
        "FileVersion": VERSION,
        "ProductName": PRODUCT,
        "ProductVersion": VERSION,
        "InternalName": PRODUCT,
        "OriginalFilename": PRODUCT + ".exe",
        "BuildTime": timestamp,
    }
    values = [block(key, unicode(value), text=True) for key, value in strings.items()]
    languages = block("VarFileInfo", children=[block("Translation", struct.pack("<HH", 0x409, 1200))])
    resource = block("VS_VERSION_INFO", fixed, [
        block("StringFileInfo", children=[block("040904b0", children=values, text=True)], text=True),
        languages,
    ])
    kernel = ct.WinDLL("kernel32", use_last_error=True)
    begin = kernel.BeginUpdateResourceW
    begin.argtypes, begin.restype = (wt.LPCWSTR, wt.BOOL), wt.HANDLE
    update = kernel.UpdateResourceW
    update.argtypes = (wt.HANDLE, ct.c_void_p, ct.c_void_p, wt.WORD, ct.c_void_p, wt.DWORD)
    update.restype = wt.BOOL
    end = kernel.EndUpdateResourceW
    end.argtypes, end.restype = (wt.HANDLE, wt.BOOL), wt.BOOL
    handle = begin(str(executable), False)
    if not handle:
        raise ct.WinError(ct.get_last_error())
    try:
        # Tauri's Windows resource generator uses neutral language. Update the
        # existing slot and retain the English/Unicode string-table translation.
        buffer = ct.create_string_buffer(resource)
        if not update(handle, 16, 1, 0, buffer, len(resource)):
            raise ct.WinError(ct.get_last_error())
    except BaseException:
        end(handle, True)
        raise
    if not end(handle, False):
        raise ct.WinError(ct.get_last_error())


def reject_embedded_paths(executable, stage, build_root):
    data = executable.read_bytes().lower()
    cargo = Path(os.environ.get("CARGO_HOME") or Path.home() / ".cargo")
    for path in (Path.home(), cargo / "registry", ROOT, stage, build_root):
        for snippet in {str(path), path.as_posix()}:
            for encoding in ("utf-8", "utf-16-le"):
                if snippet.encode(encoding).lower() in data:
                    raise ValueError("A local build path survived in the executable.")


def build(stage, build_root, engine_only, cargo, output):
    staged_sources(stage)
    manifest = stage / "desktop/Cargo.toml"
    config = stage / "desktop/tauri.conf.json"
    if (tomllib.loads(manifest.read_text(encoding="utf-8"))["package"]["version"] != VERSION
            or json.loads(config.read_text(encoding="utf-8"))["version"] != VERSION):
        raise ValueError("Desktop version metadata differs from wafer_studio.__version__.")
    timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    (stage / "wafer_studio/_build_time.txt").write_text(timestamp, encoding="ascii")
    startup = stage / "desktop/startup/index.html"
    startup.write_text(startup.read_text(encoding="utf-8").replace(
        "<small id=\"buildMetadata\"></small>", f"<small id=\"buildMetadata\">v{VERSION} · {timestamp}</small>"),
        encoding="utf-8")
    engine = stage / "dist/wafer-engine.exe"
    tmp = stage / "tmp"
    tmp.mkdir()
    env = os.environ.copy()
    env["TEMP"] = env["TMP"] = str(tmp)
    env["PYTHONDONTWRITEBYTECODE"] = "1"
    subprocess.run([
        sys.executable, "-B", "-m", "PyInstaller", "--noconfirm", "--console",
        "--name", "wafer-engine", "--onefile", "--noupx",
        "--distpath", str(engine.parent), "--workpath", str(stage / "pyi-work"),
        "--paths", str(stage), "--icon", str(stage / "desktop/icons/icon.ico"),
        "--specpath", str(stage), "--hidden-import", "wafer_studio.extensions",
        "--hidden-import", "wafer_studio.fill", "--collect-binaries", "klayout",
        "--add-data", str(stage / "wafer_studio/_build_time.txt") + ";wafer_studio",
        "--add-data", str(stage / "wafer_studio/extensions/registry.json") + ";wafer_studio/extensions",
        "--add-data", str(stage / "web") + ";web",
        "--add-data", str(stage / "examples") + ";examples",
        "--add-data", str(stage / "LICENSE") + ";.",
        "--add-data", str(stage / "THIRD_PARTY_NOTICES.md") + ";.",
        "--exclude-module", "numpy", "--exclude-module", "matplotlib", "--exclude-module", "scipy",
        str(stage / "desktop/windows.py"),
    ], cwd=stage, env=env, check=True)
    if not engine_only:
        subprocess.run([str(cargo), "build", "--release", "--locked", "--jobs", "1", "--features", "bundled",
                        "--manifest-path", str(manifest)], cwd=stage,
                       env=cargo_env(stage, build_root, engine, timestamp, cargo), check=True)
    source = engine if engine_only else stage / "target/release/HELIOS.exe"
    output.mkdir(parents=True, exist_ok=True)
    result = output / source.name
    with NamedTemporaryFile(prefix=".helios-", suffix=".exe", dir=output, delete=False) as stream:
        staged_output = Path(stream.name)
    try:
        shutil.copy2(source, staged_output)
        if not engine_only:
            stamp_version(staged_output, timestamp)
            reject_embedded_paths(staged_output, stage, build_root)
        os.replace(staged_output, result)
    finally:
        staged_output.unlink(missing_ok=True)
    print(result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine-only", action="store_true")
    public = Path(os.environ.get("PUBLIC", str(Path.home().parent / "Public")))
    parser.add_argument("--build-root", type=Path, default=public / "helios-build")
    parser.add_argument("--output-dir", type=Path, default=ROOT / "dist")
    parser.add_argument("--cargo", type=Path)
    args = parser.parse_args()
    if sys.platform != "win32":
        parser.error("The desktop release build requires Windows.")
    build_root = args.build_root.resolve()
    if build_root.is_relative_to(ROOT):
        parser.error("Choose an external build root.")
    cargo = args.cargo or Path(shutil.which("cargo") or Path.home() / ".cargo/bin/cargo.exe")
    build_root.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="build-", dir=build_root) as workspace:
        build(Path(workspace), build_root, args.engine_only, cargo.resolve(), args.output_dir.resolve())


if __name__ == "__main__":
    main()
