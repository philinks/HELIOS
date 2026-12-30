"""Portable, low-concurrency media encoder for HELIOS 0.3.2 recordings.

Reads a recorded frame directory containing PNG frames and `timing.json`
(`[[filename, hold_ticks], ...]`) and encodes clean, metadata-stripped
H.264 MP4 and/or two-pass palette GIF deliverables with decode verification.
"""

from __future__ import annotations

import argparse
from hashlib import file_digest, sha256
import json
import os
import re
import stat
import struct
import shutil
import subprocess as sp
import tempfile
from itertools import groupby
from pathlib import Path


VERSION = "0.3.2"
HIDDEN_PROCESS = getattr(sp, "CREATE_NO_WINDOW", 0)


def resolve_ffmpeg(explicit: str | None = None) -> str:
    if explicit:
        p = Path(explicit)
        if p.is_file():
            return str(p)
        raise FileNotFoundError(f"Specified --ffmpeg binary not found: {explicit}")
    env_bin = os.environ.get("FFMPEG_BIN")
    if env_bin and Path(env_bin).is_file():
        return env_bin
    which = shutil.which("ffmpeg")
    if which:
        return which
    try:
        import imageio_ffmpeg  # type: ignore

        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception as exc:
        raise FileNotFoundError(
            "ffmpeg not found. Install ffmpeg on PATH, set FFMPEG_BIN, or pass --ffmpeg <path>."
        ) from exc


def insert_dissolves(ffmpeg: str, folder: Path, timing: list, cuts: list, fps: int,
                     cache: Path) -> list:
    """Blend the last outgoing image into each moving frame after a cut."""
    if not cuts:
        return timing
    frames = []
    starts = set()
    for name, hold in timing:
        starts.add(len(frames))
        frames.extend([name] * hold)
    previous_end = 0
    for start, count in sorted(cuts):
        end = start + count
        if start not in starts or start <= previous_end or count < 1 or end > len(frames):
            raise ValueError(f"Invalid or overlapping dissolve at tick {start} for {count} ticks.")
        # The incoming camera keeps moving during the dissolve. Match the two
        # RGB inputs by tick and blend to full opacity on the first unaltered tick.
        alpha = f"((T*{fps}+1)/{count + 1})"
        blend = (f"[0:v]format=gbrp[outgoing];[1:v]format=gbrp[incoming];"
                 f"[outgoing][incoming]blend=all_expr=A*(1-{alpha})+B*{alpha}:shortest=1,format=rgb24")
        dest = cache / f"mix-{start:05d}-%03d.png"
        prior = folder / frames[start - 1]
        incoming = b"".join((folder / name).read_bytes() for name in frames[start:end])
        sp.run([
            ffmpeg, "-nostdin", "-loglevel", "error", "-y", "-filter_complex_threads", "1",
            "-threads", "1", "-loop", "1", "-framerate", str(fps), "-i", str(prior),
            "-threads", "1", "-f", "image2pipe", "-framerate", str(fps), "-vcodec", "png", "-i", "pipe:0",
            "-filter_complex", blend, "-frames:v", str(count), "-c:v", "png",
            "-compression_level", "2", "-threads", "1", str(dest),
        ], input=incoming, check=True, creationflags=HIDDEN_PROCESS)
        frames[start:end] = [cache / f"mix-{start:05d}-{i:03d}.png" for i in range(1, count + 1)]
        previous_end = end
    return [[name, sum(1 for _ in group)] for name, group in groupby(frames)]


def pipe_encode(
    ffmpeg: str,
    folder: Path,
    timing: list[list],
    base_fps: int,
    extra_args: list[str],
    threads: int = 2,
    input_args: list[str] | None = None,
) -> None:
    cmd = [
        ffmpeg,
        "-nostdin",
        "-loglevel",
        "error",
        "-y",
        "-threads",
        str(threads),
        "-framerate",
        str(base_fps),
        "-f",
        "image2pipe",
        "-vcodec",
        "png",
        "-i",
        "pipe:0",
        *(input_args or []),
        "-map_metadata",
        "-1",
        "-filter_threads",
        str(threads),
        "-filter_complex_threads",
        str(threads),
        *extra_args,
    ]
    proc = sp.Popen(cmd, stdin=sp.PIPE, creationflags=HIDDEN_PROCESS)
    assert proc.stdin is not None
    try:
        for name, count in timing:
            buf = (folder / name).read_bytes()
            for _ in range(int(count)):
                proc.stdin.write(buf)
    except BrokenPipeError:
        # FFmpeg may reject the input while it is still being streamed.
        pass
    finally:
        try:
            proc.stdin.close()
        except BrokenPipeError:
            pass
        rc = proc.wait()
    if rc != 0:
        raise RuntimeError(f"ffmpeg encoding failed with exit code {rc}")


def verify_decode(ffmpeg: str, target: Path, threads: int = 2) -> None:
    sp.run(
        [ffmpeg, "-nostdin", "-v", "error", "-xerror", "-threads", str(threads), "-i", str(target), "-f", "null", "-"],
        check=True, creationflags=HIDDEN_PROCESS,
    )


def extract_frames(ffmpeg: str, video: Path, out_dir: Path, timestamps_s: list[float], threads: int = 2) -> list[str]:
    out_dir.mkdir(parents=True, exist_ok=True)
    written: list[str] = []
    for idx, ts in enumerate(timestamps_s, start=1):
        dest = out_dir / f"frame_{idx:02d}_{ts:05.2f}s.png"
        sp.run(
            [
                ffmpeg,
                "-nostdin",
                "-loglevel",
                "error",
                "-y",
                "-threads",
                str(threads),
                "-ss",
                f"{ts:.2f}",
                "-i",
                str(video),
                "-frames:v",
                "1",
                "-threads",
                str(threads),
                str(dest),
            ],
            check=True, creationflags=HIDDEN_PROCESS,
        )
        if dest.is_file():
            written.append(str(dest))
    return written


GIF_LIMIT = 10_000_000
FRAME_NAME = re.compile(r"f[0-9]{4,}\.png")


def ordinary(path: Path, *, directory: bool = False) -> None:
    for part in (*reversed(path.parents), path):
        info = part.lstat()
        if stat.S_ISLNK(info.st_mode) or (
            getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
        ):
            raise ValueError(f"Link or reparse point in capture path: {part}")
        if part != path or directory:
            valid = stat.S_ISDIR(info.st_mode)
        else:
            valid = stat.S_ISREG(info.st_mode) and info.st_nlink == 1
        if not valid:
            raise ValueError(f"Unexpected capture path type: {part}")


def read_json(path: Path) -> dict | list:
    ordinary(path)
    return json.loads(path.read_text(encoding="utf-8"))


def load_capture(folder: Path, rate: int | None):
    ordinary(folder, directory=True)
    capture = read_json(folder / "capture.json")
    if (not isinstance(capture, dict)
            or capture.get("format") != "helios-walkthrough/1"
            or capture.get("mode") not in {"walkthrough", "columns", "wafer-sizes"}):
        raise ValueError("Expected a completed walkthrough recorder capture.")
    proof = capture.get("proof")
    if (capture.get("version") != VERSION or not isinstance(proof, dict)
            or proof.get("version") != VERSION):
        raise ValueError(f"Recapture with HELIOS {VERSION} before encoding or checking input.")
    if capture["mode"] != "walkthrough" and proof.get("gif_return_verified") is not True:
        raise ValueError("The captured GIF has no verified return to its starting layout.")
    transitions_path = folder / "transitions.json"
    ordinary(transitions_path)
    raw_transitions = transitions_path.read_bytes()
    if sha256(raw_transitions).hexdigest() != capture.get("transitions_sha256"):
        raise ValueError("Transition hash differs from the capture receipt.")
    spec = json.loads(raw_transitions)
    fps = capture.get("fps")
    if (type(fps) is not int or fps != 24 or not isinstance(spec, dict)
            or fps != spec.get("fps") or (rate is not None and rate != fps)):
        raise ValueError("Source frame rate must match the capture receipt.")
    width = capture.get("width")
    height = capture.get("height")
    if any(type(v) is not int or v < 2 or v % 2 for v in (width, height)):
        raise ValueError("Capture dimensions must be positive even integers.")
    timeline = folder / "timing.json"
    ordinary(timeline)
    raw_timing = timeline.read_bytes()
    if sha256(raw_timing).hexdigest() != capture.get("timing_sha256"):
        raise ValueError("Timeline hash differs from the capture receipt.")
    timing = json.loads(raw_timing)
    hashes = capture.get("frame_sha256")
    if (not isinstance(timing, list) or not timing or len(timing) != capture.get("frames")
            or not isinstance(hashes, dict) or len(hashes) != len(timing)):
        raise ValueError("Frame timeline does not match the capture receipt.")
    ticks = 0
    boundaries = set()
    for i, row in enumerate(timing):
        if not isinstance(row, list) or len(row) != 2:
            raise ValueError(f"Invalid timeline entry {i}.")
        name, hold = row
        if (not isinstance(name, str) or not FRAME_NAME.fullmatch(name)
                or name != f"f{i:04d}.png" or type(hold) is not int or hold < 1):
            raise ValueError(f"Invalid frame name/order or hold at entry {i}.")
        frame = folder / name
        ordinary(frame)
        with frame.open("rb") as stream:
            header = stream.read(24)
            if (len(header) != 24 or not header.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR")
                    or struct.unpack(">II", header[16:]) != (width, height)):
                raise ValueError(f"Unexpected PNG header or dimensions: {name}")
            stream.seek(0)
            if file_digest(stream, "sha256").hexdigest() != hashes.get(name):
                raise ValueError(f"Frame hash differs from live capture: {name}")
        boundaries.add(ticks)
        ticks += hold
    if ticks != capture.get("ticks"):
        raise ValueError("Timeline duration differs from the capture receipt.")
    transitions = spec.get("transitions", [])
    if not isinstance(transitions, list) or any(
        not isinstance(row, list) or len(row) != 2
        or any(type(n) is not int for n in row) for row in transitions
    ):
        raise ValueError("Invalid transitions list.")
    end = 1
    for start, count in sorted(transitions):
        if start < end or start not in boundaries or count < 1 or start + count > ticks:
            raise ValueError("Invalid or overlapping transition.")
        end = start + count
    return timing, transitions, fps, ticks, capture["mode"]


def verify_gif_container(target: Path) -> None:
    size = target.stat().st_size
    if size >= GIF_LIMIT:
        raise ValueError(f"GIF uses {size} bytes. Reduce frame rate or dimensions and retry.")
    with target.open("rb") as stream:
        data = stream.read()
    if (not data.startswith(b"GIF89a") or not data.endswith(b";")
            or b"\x21\xff\x0bNETSCAPE2.0\x03\x01\x00\x00\x00" not in data):
        raise ValueError("Expected a GIF89a with a continuous loop and trailer.")


def close_gif_timing(timing: list[list]) -> list[list]:
    """Replace the terminal return shot with the approved opening pixels."""
    if len(timing) < 3 or timing[0][1] < 2 or timing[-1][1] != timing[0][1]:
        raise ValueError("Expected a separately captured return with the same hold as the opening.")
    opener, total_hold = timing[0]
    lead = total_hold // 2
    return [[opener, lead], *timing[1:-1], [opener, total_hold - lead]]


def gif_delay_offsets(data: bytes) -> list[int]:
    """Locate the graphic control delay for each actual GIF image block."""
    if len(data) < 14 or not data.startswith(b"GIF89a"):
        raise ValueError("Invalid GIF header.")
    pos = 13 + (3 * (2 << (data[10] & 7)) if data[10] & 128 else 0)
    offsets = []
    pending = None

    def skip_blocks(start):
        while start < len(data):
            size = data[start]
            start += 1
            if size == 0:
                return start
            start += size
        raise ValueError("Truncated GIF sub-block.")

    while pos < len(data):
        marker = data[pos]
        if marker == 0x3B and pos == len(data) - 1 and pending is None:
            return offsets
        if marker == 0x21:
            if data[pos + 1:pos + 3] == b"\xf9\x04":
                if pending is not None:
                    raise ValueError("Repeated GIF graphic control block.")
                pending = pos + 4
            pos = skip_blocks(pos + 2)
        elif marker == 0x2C and pending is not None and pos + 10 < len(data):
            offsets.append(pending)
            pending = None
            flags = data[pos + 9]
            table_size = 3 * (2 << (flags & 7)) if flags & 128 else 0
            pos = skip_blocks(pos + 11 + table_size)
        else:
            raise ValueError("Invalid GIF image block.")
    raise ValueError("Missing GIF trailer.")


def set_gif_timing(target: Path, timeline: list[list], fps: int) -> list[dict]:
    data = bytearray(target.read_bytes())
    delays = gif_delay_offsets(data)
    if len(delays) != len(timeline):
        raise ValueError("GIF encoder did not retain one image per approved shot.")
    start_tick = 0
    start_cs = 0
    rows = []
    for i, (offset, (name, hold)) in enumerate(zip(delays, timeline, strict=True)):
        end = start_tick + hold
        end_cs = (100 * end + fps // 2) // fps
        delay = end_cs - start_cs
        if not 2 <= delay <= 65535:
            raise ValueError("GIF hold outside the supported centisecond range.")
        struct.pack_into("<H", data, offset, delay)
        rows.append(dict(frame=i, source=name, start_tick=start_tick, hold_ticks=hold,
                         start_cs=start_cs, delay_cs=delay))
        start_tick, start_cs = end, end_cs
    target.write_bytes(data)
    return rows


def verify_closed_gif(ffmpeg: str, target: Path, mapping: list[dict], threads: int = 1) -> None:
    data = target.read_bytes()
    delays = [struct.unpack_from("<H", data, offset)[0] for offset in gif_delay_offsets(data)]
    if delays != [shot["delay_cs"] for shot in mapping]:
        raise ValueError("Stored GIF timing differs from the source frame map.")
    decoded = sp.check_output(
        [ffmpeg, "-nostdin", "-v", "error", "-xerror", "-threads", str(threads),
         "-ignore_loop", "1", "-i", str(target), "-fps_mode", "passthrough", "-f", "framemd5", "-"],
        creationflags=HIDDEN_PROCESS,
    )
    hashes = [line.rsplit(b",", 1)[-1].strip() for line in decoded.splitlines()
              if line and not line.startswith(b"#")]
    if len(hashes) != len(mapping) or hashes[0] != hashes[-1]:
        raise ValueError("GIF does not decode to the expected image count and matching seam.")


def output_path(value: str, suffix: str, folder: Path) -> Path:
    target = Path(os.path.abspath(value))
    if target.suffix.lower() != suffix:
        raise ValueError(f"Expected an output ending in {suffix}.")
    target.parent.mkdir(parents=True, exist_ok=True)
    ordinary(target.parent, directory=True)
    if target.exists() or target.is_symlink():
        ordinary(target)
    if target.parent == folder and target.name in {"capture.json", "timing.json", "transitions.json", "storyboard.json", "frame-views.json"}:
        raise ValueError("The output overlaps the input receipt.")
    return target


def seek_points(folder: Path, timing: list, base_fps: int, out_fps: int, mode: str) -> list[str]:
    """Align random access with chapters, without repeating an I-frame in every still."""
    if mode != "walkthrough":
        return []
    # Older captures may have no storyboard. Keep a finite seek bound in that case.
    options = ["-g", str(5 * out_fps)]
    receipt = read_json(folder / "capture.json")
    if "storyboard_sha256" not in receipt:
        return options
    source = folder / "storyboard.json"
    ordinary(source)
    raw = source.read_bytes()
    if sha256(raw).hexdigest() != receipt["storyboard_sha256"]:
        raise ValueError("Storyboard hash differs from the capture receipt.")
    board = json.loads(raw)
    if not isinstance(board, list) or not board:
        raise ValueError("Expected a non-empty chapter list.")
    starts = []
    end = 0
    for cue in board:
        if (not isinstance(cue, dict) or type(cue.get("start")) is not int
                or cue["start"] != end or type(cue.get("end")) is not int or cue["end"] <= end):
            raise ValueError("Expected a continuous chapter timeline.")
        starts.append(end)
        end = cue["end"]
    if end != sum(ticks for _, ticks in timing):
        raise ValueError("Chapters and recording have different durations.")
    if len(starts) <= 512:
        options.extend(["-force_key_frames", ",".join(f"{t / base_fps:.6f}" for t in starts)])
    return options


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", required=True, help="Completed recorder frame directory")
    parser.add_argument("--check-input", action="store_true",
                        help="Validate the receipt and captured inputs without running FFmpeg")
    parser.add_argument("--mp4-4k", help="Output native 4K (3840x2160) MP4 file path")
    parser.add_argument("--mp4", help="Output standard HD MP4 file path (scaled cleanly if --hd-width/height set)")
    parser.add_argument("--gif", help="Output GIF file path")
    parser.add_argument("--ffmpeg", help="Explicit path to ffmpeg executable")
    parser.add_argument("--base-fps", type=int, default=None, help="Assert the source frame rate in the capture receipt")
    parser.add_argument("--out-fps", type=int, default=24, help="Output MP4 frame rate (default: 24)")
    parser.add_argument("--crf-4k", type=int, default=20, help="H.264 CRF for 4K MP4 (default: 20)")
    parser.add_argument("--crf", type=int, default=18, help="H.264 CRF for standard MP4 (default: 18)")
    parser.add_argument("--hd-width", type=int, default=1920, help="Standard MP4 width when deriving from 4K (0 = keep native)")
    parser.add_argument("--hd-height", type=int, default=1080, help="Standard MP4 height when deriving from 4K (0 = keep native)")
    parser.add_argument("--gif-width", type=int, default=1024, help="GIF scaled width (default: 1024, 16:9). For small embeds use 640x360.")
    parser.add_argument("--gif-height", type=int, default=576, help="GIF scaled height (default: 576, 16:9)")
    parser.add_argument("--gif-close-loop", action="store_true",
                        help="Close the educational GIF on its opening shot, sharing one opening hold")
    parser.add_argument("--gif-map", help="Write JSON mapping from GIF images to source PNGs")
    parser.add_argument("--gif-fps", type=int, help="GIF frame rate (default: timeline frame rate)")
    parser.add_argument("--threads", type=int, choices=(1, 2), default=1,
                        help="Encoder and decoder thread cap (default: 1)")
    parser.add_argument("--extract-frames", help="Optional directory to extract representative verification PNGs")
    args = parser.parse_args(argv)

    outputs = [value for value in (args.mp4_4k, args.mp4, args.gif) if value]
    if bool(outputs) == args.check_input:
        parser.error("Specify output options or --check-input.")
    if (args.out_fps < 1 or (args.gif_fps is not None and args.gif_fps < 1)
            or min(args.gif_width, args.gif_height) < 1
            or not ((args.hd_width == args.hd_height == 0)
                    or all(v > 0 and v % 2 == 0 for v in (args.hd_width, args.hd_height)))):
        parser.error("Specify positive frame rates and valid output dimensions.")
    if len({os.path.normcase(os.path.abspath(value)) for value in outputs}) != len(outputs):
        parser.error("Each encode needs a different output file.")

    folder = Path(os.path.abspath(args.input))
    timing, cuts, args.base_fps, total_ticks, mode = load_capture(folder, args.base_fps)
    if (args.gif_close_loop or args.gif_map) and not args.gif:
        parser.error("GIF loop options require --gif.")
    if (args.gif_close_loop and args.gif_fps is not None) or (args.gif_map and not args.gif_close_loop):
        parser.error("Closed GIFs use their shot holds and can emit a per-image map.")
    if args.gif_close_loop and cuts:
        parser.error("The approved educational GIF uses original frames without dissolves.")
    if args.gif and mode == "walkthrough":
        parser.error("Recapture with --columns-only or --sizes-only for an auxiliary GIF.")
    if (args.mp4_4k or args.mp4) and mode != "walkthrough":
        parser.error("The walkthrough MP4 needs a walkthrough capture.")
    if args.gif and Path(args.gif).name in {
        "columns.gif", "wafer-sizes.gif", "columns-zh-CN.gif", "wafer-sizes-zh-CN.gif"
    }:
        language = read_json(folder / "capture.json").get("language")
        localized = mode + ("-zh-CN" if language == "zh-CN" else "")
        if language not in {"en", "zh-CN"} or Path(args.gif).stem != localized:
            parser.error("The GIF filename does not match the captured sequence and language.")
    if args.mp4_4k and read_json(folder / "capture.json")["width"] != 3840:
        parser.error("A native 4K output requires a native 4K capture.")
    seek_options = seek_points(folder, timing, args.base_fps, args.out_fps, mode)
    duration_s = total_ticks / float(args.base_fps)

    print(
        json.dumps(
            {
                "version": VERSION,
                "mode": mode,
                "frames_unique": len(timing),
                "total_ticks": total_ticks,
                "base_fps": args.base_fps,
                "duration_s": round(duration_s, 3),
            }
        ),
        flush=True,
    )

    if args.check_input:
        return 0
    ffmpeg = resolve_ffmpeg(args.ffmpeg)
    with tempfile.TemporaryDirectory(prefix=".helios-encode-", dir=folder) as work:
        cache = Path(work)
        timing = insert_dissolves(ffmpeg, folder, timing, cuts,
                                  args.base_fps, cache)
        assert sum(int(n) for _, n in timing) == total_ticks
        # Encode sequentially (one job at a time) at low concurrency to keep CPU & RAM modest
        if args.mp4_4k:
            mp4_4k_path = output_path(args.mp4_4k, ".mp4", folder)
            with tempfile.TemporaryDirectory(prefix=".helios-encode-", dir=mp4_4k_path.parent) as work:
                staged = Path(work) / mp4_4k_path.name
                pipe_encode(
                    ffmpeg,
                    folder,
                    timing,
                    args.base_fps,
                    [
                        "-vf",
                        f"fps={args.out_fps},scale=in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p",
                        "-c:v",
                        "libx264",
                        "-crf",
                        str(args.crf_4k),
                        "-threads",
                        str(args.threads),
                        "-preset",
                        "veryfast",
                        *seek_options,
                        "-x264-params",
                        "colorprim=bt709:transfer=bt709:colormatrix=bt709",
                        "-color_range",
                        "tv",
                        "-color_primaries",
                        "bt709",
                        "-color_trc",
                        "bt709",
                        "-colorspace",
                        "bt709",
                        "-movflags",
                        "+faststart",
                        str(staged),
                    ],
                    threads=args.threads,
                )
                verify_decode(ffmpeg, staged, threads=args.threads)
                staged.replace(mp4_4k_path)
            print(f"4K MP4 OK: {mp4_4k_path} ({mp4_4k_path.stat().st_size} bytes)", flush=True)

            if args.extract_frames:
                sample_count = 6
                step = max(0.5, duration_s / (sample_count + 1))
                ts_list = [round(min(duration_s - 0.1, step * i), 2) for i in range(1, sample_count + 1)]
                extracted = extract_frames(ffmpeg, mp4_4k_path, Path(args.extract_frames).resolve(), ts_list, threads=args.threads)
                print(f"Extracted {len(extracted)} native-4K inspection frames.", flush=True)

        if args.mp4:
            mp4_path = output_path(args.mp4, ".mp4", folder)
            scale_part = f"scale={args.hd_width}:{args.hd_height}:flags=lanczos:in_range=full:out_range=tv:out_color_matrix=bt709," if (args.hd_width > 0 and args.hd_height > 0) else "scale=in_range=full:out_range=tv:out_color_matrix=bt709,"
            with tempfile.TemporaryDirectory(prefix=".helios-encode-", dir=mp4_path.parent) as work:
                staged = Path(work) / mp4_path.name
                pipe_encode(
                    ffmpeg,
                    folder,
                    timing,
                    args.base_fps,
                    [
                        "-vf",
                        f"{scale_part}fps={args.out_fps},format=yuv420p",
                        "-c:v",
                        "libx264",
                        "-crf",
                        str(args.crf),
                        "-threads",
                        str(args.threads),
                        "-preset",
                        "veryfast",
                        *seek_options,
                        "-x264-params",
                        "colorprim=bt709:transfer=bt709:colormatrix=bt709",
                        "-color_range",
                        "tv",
                        "-color_primaries",
                        "bt709",
                        "-color_trc",
                        "bt709",
                        "-colorspace",
                        "bt709",
                        "-movflags",
                        "+faststart",
                        str(staged),
                    ],
                    threads=args.threads,
                )
                verify_decode(ffmpeg, staged, threads=args.threads)
                staged.replace(mp4_path)
            print(f"MP4 OK: {mp4_path} ({mp4_path.stat().st_size} bytes)", flush=True)

            if args.extract_frames and not args.mp4_4k:
                sample_count = 6
                step = max(0.5, duration_s / (sample_count + 1))
                ts_list = [round(min(duration_s - 0.1, step * i), 2) for i in range(1, sample_count + 1)]
                extracted = extract_frames(ffmpeg, mp4_path, Path(args.extract_frames).resolve(), ts_list, threads=args.threads)
                print(f"Extracted {len(extracted)} inspection frames.", flush=True)

        if args.gif:
            gif_path = output_path(args.gif, ".gif", folder)
            scale = f"scale={args.gif_width}:{args.gif_height}:flags=lanczos"
            gif_timing = close_gif_timing(timing) if args.gif_close_loop else timing
            gif_input = [[name, 1] for name, _ in gif_timing] if args.gif_close_loop else gif_timing
            gif_rate = 10 if args.gif_close_loop else args.base_fps
            if args.gif_fps is not None:
                scale = f"fps={args.gif_fps},{scale}"
            palette = cache / "palette.png"
            pipe_encode(
                ffmpeg, folder, gif_input, gif_rate,
                ["-vf", f"{scale},palettegen=stats_mode=full:max_colors=250", "-frames:v", "1",
                 "-threads", str(args.threads), "-update", "1", str(palette)], threads=args.threads,
            )
            scale_filter = f"[0:v]{scale}[scaled];[scaled][1:v]paletteuse=dither=bayer:bayer_scale=4"
            if not args.gif_close_loop:
                scale_filter += ":diff_mode=rectangle"
            gif_flags = ["-gifflags", "0"] if args.gif_close_loop else []
            with tempfile.TemporaryDirectory(prefix=".helios-encode-", dir=gif_path.parent) as work:
                staged = Path(work) / gif_path.name
                pipe_encode(
                    ffmpeg,
                    folder,
                    gif_input,
                    gif_rate,
                    ["-filter_complex", scale_filter, *gif_flags, "-threads", str(args.threads), "-loop", "0", str(staged)],
                    threads=args.threads,
                    input_args=["-threads", "1", "-i", str(palette)],
                )
                if args.gif_close_loop:
                    mapping = set_gif_timing(staged, gif_timing, args.base_fps)
                verify_gif_container(staged)
                if args.gif_close_loop:
                    verify_closed_gif(ffmpeg, staged, mapping, threads=args.threads)
                else:
                    verify_decode(ffmpeg, staged, threads=args.threads)
                staged.replace(gif_path)
            if args.gif_map:
                map_path = output_path(args.gif_map, ".json", folder)
                map_path.write_text(json.dumps({
                    "version": VERSION,
                    "capture_timing_sha256": read_json(folder / "capture.json")["timing_sha256"],
                    "fps_basis": args.base_fps, "discarded_terminal": timing[-1],
                    "loop": 0, "shots": mapping,
                }, indent=2) + "\n", encoding="utf-8")
            print(f"GIF OK: {gif_path} ({gif_path.stat().st_size} bytes)", flush=True)


    return 0


if __name__ == "__main__":
    raise SystemExit(main())
