"""HELIOS 0.3.2 operation cut. Run beside frames/{en,zh-CN} from the capture tools."""

from pathlib import Path
import functools
import json
import math
import os
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFont


def scene(start, file, zh, en, tag, mouse=None):
    shots.append((start, file, zh, en, tag, mouse))


def build(lang):
    global shots, root, steps, acts, clips, controls
    root = Path("frames") / lang
    edit = json.loads((root / "edit/edit.json").read_bytes())
    ops = json.loads((root / "ops.json").read_bytes())
    clips = {"edit": edit["mediaV1"], "ops": ops["mediaV1"]}
    assert ops["verifiedInstances"] == 28 and ops["titleText"].endswith("v0.3.2")
    g = clips["edit"]["group"]

    # The screen labels below are derived from the same edition and release event.
    def col_x(state, name):
        return next(row["box_um"][0] for row in g[state]["columnsUm"] if row["name"] == name)

    shift = (col_x("settled", "C") - col_x("merged", "C")) / 1000
    assert abs(shift - 2.55) < 0.00001 and col_x("released", "C") == col_x("settled", "C")
    for state in ("merged", "preRelease", "released", "settled"):
        for item in g[state]["captions"]:
            x, y, w, h = item["rect"]
            assert 327 < x < x + w < 1361 and 156 < y < y + h < 700, item
    field = clips["ops"]["field"]
    assert field["beforeMm"] == [22, 33] and field["afterMm"] == [26, 33]
    report = clips["ops"]["readback"]
    assert report["layers"] == [[1, 0]] and report["column"]["name"] == "1"
    assert (
        report["report"]["values"][:2] == ["chip-2", "chip-1"]
        and report["report"]["values"][-1] == "412.692"
    )
    assert abs(report["row"]["same_x_clearance_um"] - 412.692) < 1e-8
    plate.cache_clear()
    closeup.cache_clear()
    steps = edit["steps"] | ops["steps"]
    controls = edit["controls"] | ops["controls"]
    validate_controls(controls, steps, lang)
    acts = {k: v["samples"] for a in [edit, ops] for k, v in a["mediaV1"]["actions"].items()}
    shots = []
    scene(
        0,
        "100",
        "把 20 种器件排上晶圆",
        "Arrange 20 device types on a wafer",
        "100 mm    /    413 dies",
    )
    scene(
        2.5,
        "150",
        "切换直径，重新排片",
        "Change diameter and arrange again",
        "150 mm    /    993 dies",
    )
    scene(
        5,
        "edit/dropped",
        "选中 AWGR，逆时针旋转 90°",
        "Rotate the AWGR 90° counterclockwise",
        "R   /   90°",
        "rotate",
    )
    scene(7, "edit/rotated", "检查旋转后的朝向", "Check the new orientation", "90°")
    scene(
        9,
        "edit/group3",
        "选中三颗，点击「同 X 堆叠」",
        "Select three dies and click Align X Stack",
        "B",
        "align",
    )
    scene(11, "edit/aligned", "点击「自动收窄」调整列宽", "Click Fit Min Width", "B", "fit")
    scene(
        12.5,
        "edit/column_c_ready",
        "选中 C 列，点击「列内紧排」",
        "Select C and click Compact Col",
        "C",
        "compact",
    )
    scene(14, "edit/compact", "检查 C 列紧排后的间隙", "Inspect the new gaps in column C", "C")
    scene(15.5, "@marquee", "框选下方两颗芯片", "Box-select the pair below the columns", "2 dies")
    scene(18, "@groupMerge", "点击「横排合并」", "Click Merge Horizontal", "2   →   1")
    scene(20.5, "@groupDrop", "按住组合，拖到 B 列内", "Drag the group into column B", "B    /    C")
    scene(
        23.5,
        "edit/group_moved",
        "松手后 B 列扩宽，C 列右移",
        "Release to widen B and shift C",
        f"C    +{shift:.2f} mm",
    )
    scene(
        26,
        "ops/blank",
        "打开预设，选择 MPW 工程",
        "Open Presets for a new MPW layout",
        "MPW",
        "btnPresets",
    )
    scene(27.5, "ops/preset", "选择「硅光 · 自由排版」", "Choose SiPh · Layout lab", "MPW", "lab")
    scene(29, "ops/loaded", "曝光区域选「矩形曝光场」", "Choose Stepper field", "MPW", "exposureMode")
    scene(30.5, "ops/settings", "点击「聚焦曝光场」", "Click Fit field", "MPW", "fieldFit")
    scene(
        32,
        "@fieldResize",
        "拖动右侧手柄调整场宽",
        "Drag the right handle to resize the field",
        "22 → 26 mm",
    )
    scene(35, "ops/sized", "点击「自动排片」", "Click Auto Arrange", "26 × 33 mm", "btnArrange")
    scene(
        37,
        "ops/packed",
        "检查 28 颗芯片的排布",
        "Inspect the 28 placed dies",
        "28 dies    /    6 types",
    )
    scene(
        39,
        "ops/titled",
        "设置标题，点击「校验」",
        "Set the title and click Check",
        "v0.3.2",
        "btnCheck",
    )
    scene(41, "@previewCommit", "点击预览，检查边界", "Preview the layout and its boundaries", "")
    scene(43.5, "@exportCommit", "导出 GDS 和配套文件", "Export the GDS and supporting files", "")
    scene(
        46,
        "ops/spacing_report",
        "查看第 1 列的同 X 净距",
        "Read the same-X gap in column 1",
        "chip-2    /    chip-1",
        "spacingCsv",
    )
    scene(
        48.5,
        "ops/export",
        "下载并一起保存四个文件",
        "Download and keep all four files",
        "GDS    JSON    CSV",
        "files",
    )


def validate_controls(bindings, rects, lang):
    # Hold the route, selection, hit test and rectangle together. A rectangle
    # measured after scrolling may be valid but point to a different control.
    expected = {
        "rotate": ("dropped", "column-2", "90°", "90°"),
        "align": ("group3", "column-2", "Align X Stack", "同 X 堆叠"),
        "fit": ("aligned", "column-2", "Fit Min Width", "自动收窄"),
        "compact": ("column_c_ready", "column-3", "Compact Col", "列内紧排"),
        "btnPresets": ("blank", None, "Presets", "预设"),
        "lab": ("preset", None, "SiPh · Layout lab", "硅光 · 自由排版"),
        "exposureMode": ("loaded", None, "Full wafer", "整片晶圆"),
        "fieldSelected": ("settings", None, "Stepper field", "矩形曝光场"),
        "fieldFit": ("settings", None, "Fit field", "聚焦曝光场"),
        "btnArrange": ("sized", None, "Auto Arrange", "自动排片"),
        "btnCheck": ("titled", None, "Check", "校验"),
    }
    for name, (shot, col, en, zh) in expected.items():
        item = bindings[name]
        assert item["hit"] and item["enabled"] and item["plate"] == shot, name
        assert item["rect"] == rects[name] and (not col or item["column"] == col), name
        assert (zh if lang == "zh-CN" else en) in item["label"], (name, item["label"])


def font(k):
    return ImageFont.truetype("C:/Windows/Fonts/" + k[0], k[1])


HEADING = font(("msyhbd.ttc", 76))
ACCENT = font(("segoeuib.ttf", 57))
CHAPTER = font(("msyh.ttc", 53))
A = "#75efd6"
W = "#edf5ff"
B = "#081421"


@functools.lru_cache(3)
def plate(path):
    im = Image.open(root / (path + ".png")).convert("RGB")
    assert im.size == (3456, 1728) or im.size == (3840, 2160)
    if im.width == 3840:
        im = im.resize((3072, 1728), Image.Resampling.LANCZOS)
    return im


def extract(im, box, pad=0):
    x, y, w, h = box
    bounds = (
        math.floor(x * 2 - pad),
        math.floor(y * 2 - pad),
        math.ceil((x + w) * 2 + pad),
        math.ceil((y + h) * 2 + pad),
    )
    assert 0 <= bounds[0] < bounds[2] <= im.width and 0 <= bounds[1] < bounds[3] <= im.height, (
        box,
        im.size,
    )
    return im.crop(bounds)


def toolbar_rect(action, sample):
    name = sample["plate"]
    if action == "groupMerge":
        return clips["edit"]["plates"][name]["anchors"]["mergeButton"]
    entry = clips["ops"]["plates"][name]["toolbar"][
        "preview" if action == "previewCommit" else "export"
    ]
    assert entry["visible"] and not entry["occluded"]
    return entry["rectCss"]


def button_detail(bg, im, rect, title_end):
    # Use the recorded geometry on every plate, including the wider Exporting state.
    d = ImageDraw.Draw(bg)
    crop = extract(im, rect)
    h = 122
    w = round(crop.width * h / crop.height)
    x = 3648 - w
    assert x > title_end + 48
    bg.paste(crop.resize((w, h), Image.Resampling.LANCZOS), (x, 46))
    d.rounded_rectangle((x - 7, 39, 3655, 175), 16, outline="#ffce70", width=4)
    return x - 60


@functools.lru_cache(2)
def closeup(path, lang):
    # Keep the same field on the left. The right side is taken from this exact frame.
    im = plate(path)
    bg = Image.new("RGB", (3456, 1728), B)
    d = ImageDraw.Draw(bg)
    x, y, w, h = clips["ops"]["field"]["settled"]["field"]
    field = extract(im, (x - 56, y - 46, w + 112, h + 92))
    fw = round(field.width * 1728 / field.height)
    bg.paste(field.resize((fw, 1728), Image.Resampling.LANCZOS), (0, 0))
    d.line((fw, 0, fw, 1728), fill="#29435A", width=3)
    report = path.endswith("spacing_report")
    anchors = clips["ops"]["plates"][path.split("/")[-1]]["anchors"]
    rect = anchors["report" if report else "files"]
    if report:
        assert rect == clips["ops"]["readback"]["report"]["rect"]
    src = extract(im, rect, pad=4)
    left = fw + 102
    size = 3456 - left - 104
    top = 646
    depth = round(src.height * size / src.width)
    assert top + depth < 1620
    bg.paste(src.resize((size, depth), Image.Resampling.LANCZOS), (left, top))
    d.rounded_rectangle(
        (left - 8, top - 8, left + size + 8, top + depth + 8), 18, outline="#395970", width=4
    )
    if report:
        caption = "1/0   ·   同 X 净距" if lang == "zh-CN" else "1/0   ·   Same-X clearance"
        title = clips["ops"]["readback"]["report"]["values"][-1] + " µm"
        d.rounded_rectangle(
            (left + 6, top + depth - round(48 * size / src.width), left + size - 6, top + depth - 14),
            12,
            outline="#ffce70",
            width=5,
        )
    else:
        caption = "导出文件" if lang == "zh-CN" else "Exported files"
        title = "GDS   +   2 JSON   +   CSV"
    d.text((left, 298), caption, font=HEADING, fill=A, anchor="lm")
    big = font(("segoeuib.ttf", 149 if report else 110))
    assert d.textlength(title, font=big) < size
    d.text((left - 4, 466), title, font=big, fill=W, anchor="lm")
    return bg


def sample_index(action, count, elapsed, duration):
    # Use each recorded drag position for an integer number of 60 Hz frames.
    # A 30 fps trajectory has uniform cadence with no tweening across release.
    ticks_per_pose = {"groupDrop": 2, "fieldResize": 2, "marquee": 5}.get(action)
    if ticks_per_pose:
        ticks = round(duration * 60)
        span = (count - 1) * ticks_per_pose
        assert span < ticks, (action, count, ticks)
        lead = (ticks - span) // 2
        step = (round(elapsed * 60) - lead) // ticks_per_pose
        return min(count - 1, max(0, step))
    factor = min(1, max(0, (elapsed / duration - 0.19) / 0.54))
    return round(factor * (count - 1))


def draw(t, l):
    idx = max(i for i, r in enumerate(shots) if r[0] <= t)
    start, path, zh, en, tag, mouse = shots[idx]
    sec = t - start
    dur = (shots[idx + 1][0] if idx + 1 < len(shots) else 51) - start
    cursor = None
    click = False
    rect = None
    if path.startswith("@"):
        k = path[1:]
        seq = acts[k]
        # Give the detailed spacing table its own close-up after the export.
        if k == "exportCommit":
            seq = [v for v in seq if v["plate"] != "spacing_report"]
        j = sample_index(k, len(seq), sec, dur)
        s = seq[j]
        path = ("edit/" if k in ("marquee", "groupMerge", "groupDrop") else "ops/") + s["plate"]
        cursor = s["pointer"]
        click = s["buttons"] == 1
        if k in ["groupMerge", "previewCommit", "exportCommit"]:
            rect = toolbar_rect(k, s)
            if s["event"] == "settled" or s["plate"] in ("merged", "preview", "export"):
                cursor = None
    if mouse in ("spacingCsv", "files"):
        mouse = None
    if mouse == "exposureMode" and sec / dur >= 0.67:
        mouse = "fieldSelected"
        path = "ops/settings"
    if mouse:
        assert controls[mouse]["plate"] == path.split("/")[-1], (path, mouse)
        item = steps[mouse]
        rect = [item[c] for c in ("x", "y", "w", "h")]
        x, y = rect[0] + 0.5 * rect[2], rect[1] + 0.5 * rect[3]
        v = max(0, 1 - sec / dur / (0.51 if mouse == "exposureMode" else 0.62))
        cursor = (x + (95 if x < 900 else -95) * v * v, y + (55 if y < 500 else -55) * v * v)
        click = (
            0.56 < sec / dur < 0.67
            if mouse == "exposureMode"
            else 0.70 < sec / dur < 0.84 and mouse != "fieldSelected"
        )
        if mouse == "fieldSelected":
            cursor = None
    bg = Image.new("RGB", (3840, 2160), B)
    d = ImageDraw.Draw(bg)
    im = plate(path)
    group_view = 20.5 <= t < 26
    if group_view:
        # One fixed viewport through drag, pointer-up and the final placement.
        im = extract(im, (319, 148, 1050, 560)).resize((3240, 1728), Image.Resampling.LANCZOS)
        if cursor:
            cursor = ((cursor[0] - 319) * 1620 / 1050, (cursor[1] - 148) * 864 / 560)
            assert 25 < cursor[0] < 1595 and 24 < cursor[1] < 824
    elif t >= 46:
        im = closeup(path, l)
    left = (3840 - im.width) // 2
    d.rounded_rectangle([left - 4, 212, 3844 - left, 1948], 6, fill="#315068")
    bg.paste(im, (left, 216))
    d.text((190, 106), "HELIOS", fill=A, font=ACCENT, anchor="lm")
    d.line((480, 76, 480, 142), fill="#376071", width=3)
    title = zh if l == "zh-CN" else en
    assert d.textlength(title, font=HEADING) < 2100
    d.text((540, 106), title, font=HEADING, fill=W, anchor="lm")
    title_end = 540 + d.textlength(title, font=HEADING)
    right = (
        button_detail(bg, im, rect, title_end)
        if rect and rect[3] <= 32 and mouse != "exposureMode"
        else 3648
    )
    assert title_end + d.textlength(tag, font=ACCENT) + 32 < right, (tag, title)
    d.text((right, 106), tag, font=ACCENT, fill=A, anchor="rm")
    if rect:
        x, y, w, h = [v * 2 for v in rect]
        d.rounded_rectangle(
            (left + x - 7, 216 + y - 7, left + x + w + 7, 216 + y + h + 7),
            12,
            outline="#ffce70",
            width=5,
        )
    if cursor and not (path == "ops/spacing_report"):
        x, y = left + cursor[0] * 2, 216 + cursor[1] * 2
        r = 39 if click else 29
        d.ellipse((x - r, y - r, x + r, y + r), outline="#ffc767", width=6 if click else 3)
        points = [
            (x + i, y + j)
            for i, j in [(0, 0), (5, 54), (18, 41), (32, 67), (44, 61), (30, 36), (49, 33), (0, 0)]
        ]
        d.polygon(points, fill="#ffd474" if click else "white")
        d.line(points, fill="#061222", width=4)
    labels = (
        ["整片排版", "旋转与紧排", "合并入列", "曝光场", "预览与导出"]
        if l == "zh-CN"
        else ["Wafer", "Rotate & pack", "Group & move", "Exposure field", "Verify & export"]
    )
    marks = [0, 5, 15.5, 26, 39, 51]
    for j, c in enumerate(labels):
        a, b = marks[j : j + 2]
        x = 192 + 691 * j
        on = a <= t < b
        d.rectangle((x, 1999, x + 674, 2006), fill="#20384b")
        if t > a:
            d.rectangle((x, 1999, x + 674 * min(1, (t - a) / (b - a)), 2006), fill=A)
        d.text((x, 2067), f"0{j + 1}   " + c, font=CHAPTER, fill=A if on else "#93acbe", anchor="lm")
    return bg


def stamp(t):
    return f"00:00:{int(t):02d}.{round((t - int(t)) * 1000):03d}"


def make(l, test=False):
    build(l)
    if test:
        board = Image.new("RGB", (1440, 270 * math.ceil(len(shots) / 3)))
        for j, (t, *_) in enumerate(shots):
            fr = draw(t + 0.85, l)
            board.paste(fr.resize((480, 270)), (j % 3 * 480, j // 3 * 270))
        board.save(l + ".jpg", quality=94)
        for i, (t, k, *_) in enumerate(shots):
            duration = (shots[i + 1][0] if i + 1 < len(shots) else 51) - t
            if not k.startswith("@"):
                draw(t + duration * 0.9, l)
                continue
            action = k[1:]
            count = sum(
                action != "exportCommit" or s["plate"] != "spacing_report" for s in acts[action]
            )
            visited = set()
            for tick in range(round(duration * 60)):
                n = sample_index(action, count, tick / 60, duration)
                if n not in visited:
                    draw(t + tick / 60, l)
                    visited.add(n)
            assert visited == set(range(count)), action
        for ss in acts.values():
            for s in ss:
                assert any((root / sub / (s["plate"] + ".png")).is_file() for sub in ["edit", "ops"])
        return
    suff = "" if l == "en" else "-zh-CN"
    out = Path("out")
    out.mkdir(exist_ok=True)
    text = "WEBVTT\n\n"
    for i, (t, f, z, e, *_) in enumerate(shots):
        end = (shots[i + 1][0] if i + 1 < len(shots) else 51) - 0.04
        text += f"{i + 1}\n{stamp(t)} --> {stamp(end)} line:80% align:center\n{z if l == 'zh-CN' else e}\n\n"
    (out / ("demo." + l + ".vtt")).write_text(text, encoding="utf8")
    ff = os.environ.get("FFMPEG_BIN", str(Path("ffmpeg.exe").absolute()))
    threads = max(1, min(5, int(os.getenv("HELIOS_MEDIA_THREADS", "3"))))
    cmd = [
        ff,
        "-n",
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        "3840x2160",
        "-r",
        "60",
        "-i",
        "-",
        "-filter_threads",
        str(min(threads, 3)),
    ]
    for sz, name, crf in [("3840:2160", "-4k", 16), ("1920:1080", "", 16)]:
        cmd += [
            "-vf",
            "scale=" + sz + ":flags=lanczos:in_range=full:out_range=tv:out_color_matrix=bt709,format=yuv420p",
            "-c:v",
            "libx264",
            "-threads",
            str(threads),
            "-preset",
            "veryfast",
            "-crf",
            str(crf),
            # Each instruction is a seek target. Limit the distance in moving shots, too.
            "-g",
            "120",
            "-force_key_frames",
            ",".join(str(shot[0]) for shot in shots),
            "-x264-params",
            "colorprim=bt709:transfer=bt709:colormatrix=bt709",
            "-color_range",
            "tv",
            "-colorspace",
            "bt709",
            "-color_trc",
            "bt709",
            "-color_primaries",
            "bt709",
            "-movflags",
            "+faststart",
            str(out / ("demo" + name + suff + ".mp4")),
        ]
    with subprocess.Popen(cmd, stdin=subprocess.PIPE) as p:
        for i in range(3060):
            if not i % 240:
                print(l, i, flush=True)
            p.stdin.write(draw(i / 60, l).tobytes())
        p.stdin.close()
        assert p.wait() == 0


if __name__ == "__main__":
    if sys.argv[1:] not in ([], ["test"]):
        raise SystemExit("Usage: direct.py [test]")
    if sys.flags.optimize:
        raise SystemExit("Run validation with assertions enabled")
    if len(sys.argv) == 1:
        destination = Path("out")
        if destination.exists() and any(destination.iterdir()):
            raise SystemExit("Choose a fresh working directory or move the previous out folder.")
        # Validate both languages and every shot before starting a long encode.
        for l in ["zh-CN", "en"]:
            make(l, True)
    for l in ["zh-CN", "en"]:
        make(l, "test" in sys.argv)
