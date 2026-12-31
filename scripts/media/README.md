# HELIOS media · main

[English Home](../../README.en.md) · [中文首页](../../README.md) · [Example library](../../examples/README.md) · [Offline player](../../docs/media/index.html)

After extracting the source package, open `docs/media/index.html` in a browser. Switch language, quality or chapter without a server. GitHub may display the HTML source when you follow the link online. The files below work independently.

解压后双击 [本地播放器](../../docs/media/index.html#zh-CN)，可切换语言、清晰度、章节和字幕。在线播放器若未加载字幕，可下载同语种的 MP4 和 WebVTT，用支持外挂字幕的视频播放器打开。

| Language | Demo · 51 s | Loop · 12 s | Walkthrough |
| --- | --- | --- | --- |
| English | [HD](../../docs/media/demo.mp4) · [4K](../../docs/media/demo-4k.mp4) · [Captions](../../docs/media/demo.en.vtt) | [GIF](../../docs/media/demo.gif) | [Video](../../docs/media/walkthrough.mp4) · [Captions](../../docs/media/walkthrough.en.vtt) |
| 简体中文 | [高清](../../docs/media/demo-zh-CN.mp4) · [4K](../../docs/media/demo-4k-zh-CN.mp4) · [字幕](../../docs/media/demo.zh-CN.vtt) | [动图](../../docs/media/demo-zh-CN.gif) | [教程](../../docs/media/walkthrough-zh-CN.mp4) · [字幕](../../docs/media/walkthrough.zh-CN.vtt) |

### Five bilingual GIF pairs

| English / 简体中文 | One loop | Where to use it |
| --- | ---: | --- |
| [hero-demo](../../docs/media/hero-demo.gif) / [首页全流程](../../docs/media/hero-demo-zh-CN.gif) | 20.41 s | README opening overview, from full wafer to MPW and downloads |
| [demo](../../docs/media/demo.gif) / [短循环](../../docs/media/demo-zh-CN.gif) | 12.00 s | Original short preview for the offline player |
| [mpw-field](../../docs/media/mpw-field.gif) / [单曝光场](../../docs/media/mpw-field-zh-CN.gif) | 8.60 s | README detail showing handle resize, auto-arrange and preview, ending at the export click |
| [columns](../../docs/media/columns.gif) / [列操作](../../docs/media/columns-zh-CN.gif) | 8.65 s | README and guide showing widening, automatic narrowing, packing and undo |
| [wafer-sizes](../../docs/media/wafer-sizes.gif) / [切换直径](../../docs/media/wafer-sizes-zh-CN.gif) | 7.80 s | Guide showing diameter changes and rearrangement |

[Dark](../../docs/media/hero-4k.png) · [Light](../../docs/media/workbench-light.png) · [MPW](../../docs/media/stepper-4k.png) · [Custom field](../../docs/media/custom-field.png)

## What to look for

- **Full wafer.** With primary flats, the 100 and 150 mm layouts hold 413 and 993 example dies. The tutorial compares full circles, where the corresponding counts are 415 and 1,006.
- **Group placement.** Watch both outlines as the pair enters column B. The outline and its two dies move together. Column C moves on release to keep clearance.
- **Spacing.** The MPW example packs 28 dies in a 26 × 33 mm field. For the highlighted pair, the vertical edge gap at a shared X position on layer `1/0` is 412.692 µm. The bounding boxes are only 150.002 µm apart. The tutorial uses a separate six-die AWGR layout with a middle-column gap of 1,393.378 µm on that layer.
- **Output.** Keep `wafer.gds`, `layout.wafer.json`, `placements.csv` and `manifest.json` together. The column spacing CSV is optional.

两段演示使用不同的示例。宣传片在 200 mm 晶圆上选取单曝光场，教程则用六颗 AWGR 练习部分导出。展示的净距由导出的 GDS 图形回读计算。示例只用于学习排版与检查流程。

## Recreate the media

Run the following commands from a clean checkout in PowerShell. Use the [installed Python environment](../../docs/build-and-troubleshooting.md), Node.js with built-in WebSocket support (tested with 24.19.0), Chromium with headless support and FFmpeg with libx264, palettegen and paletteuse. Use a browser with a Simplified Chinese font. Font rendering and encoder versions can affect the resulting pixels and file sizes.

```powershell
$py = (Resolve-Path '.\.venv\Scripts\python.exe').Path
$browser = Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'
$ff = (Get-Command ffmpeg -CommandType Application).Source
$env:PYTHON_BIN = $py
$env:BROWSER_BIN = $browser
$env:FFMPEG_BIN = $ff
$work = Join-Path $env:TEMP ('helios-media-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
$pipeline = 'scripts/media/helios_pipeline.mjs'
node $pipeline --encoder-smoke --out "$work\smoke"
node $pipeline --verify-smoke --out "$work\smoke"
```

### Capture and check both language versions

The [input list](capture_inputs.mjs) covers the frontend, Python engine, synthetic designs and recording dependencies. The recorder checks the saved SHA-256 before capturing, runs the application on loopback and reads back the exported GDS. Every take needs a new folder outside the checkout. Keep the full working directory local.

```powershell
$index = "$work\inputs.tsv"
$take = "$work\take"
$inputs = node scripts/media/capture_inputs.mjs $index | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'Could not verify capture inputs' }
node scripts/media/helios_capture.mjs $take --frozen --locale all --source-manifest $index --source-sha256 $inputs.manifestSha256
if ($LASTEXITCODE -ne 0) { throw 'Capture failed' }
$sourceArgs = @('--source', (Get-Location).Path, '--capture', $take, '--source-sha', $inputs.sourceSha256)
$checked = node $pipeline --preflight @sourceArgs | ConvertFrom-Json
if ($LASTEXITCODE -ne 0) { throw 'Preflight failed' }
```

### 51-second workbench cut

The featured clips use H.264 and limited-range BT.709. Each instruction starts at a keyframe. Additional keyframes limit the seek interval to two seconds for the demo and five seconds for the walkthrough. A 40 ms gap keeps adjacent WebVTT cues from overlapping when paused on a chapter boundary.

中英文视频都能直接跳转到操作步骤。每个步骤从关键帧开始，宣传片的关键帧间隔最长 2 秒，教程最长 5 秒。两句字幕之间留出 40 毫秒，避免暂停在章节交界处时两句同时出现。

The featured videos use direct.py and the 0.3.2 capture above. The original cinematic cut remains available as a separate recipe below. Use Windows, Python 3.13, Pillow, Microsoft YaHei and Segoe UI. Set FFMPEG_BIN as above. The two language folders under frames contain the corresponding scene.json, ops.json, edit/edit.json and the captured PNG files.

~~~powershell
Copy-Item -LiteralPath $take -Destination "$work\frames" -Recurse
$editor = (Resolve-Path scripts/media/direct.py).Path
Push-Location $work
try {
    & $py -X utf8 $editor test
    if ($LASTEXITCODE -ne 0) { throw 'Storyboard check failed' }
    & $py -X utf8 $editor
    if ($LASTEXITCODE -ne 0) { throw 'Video encoding failed' }
} finally { Pop-Location }
~~~

Review `en.jpg` and `zh-CN.jpg`, then the four MP4 files in `out`. The edit condenses wait times. The opening wafers, column exercise and MPW field use separate plans. The labels, chapter marks and pointer are editorial overlays. Enlarged controls, the spacing table and file list come from the same screenshot as the workbench. The recorder checks the visible button and active column after scrolling. Check that B narrows, C packs and the pair moves into B without a jump on release.

Keep the separately rendered 12-second GIFs. The editor requires a fresh output directory and validates both languages before encoding. After copying the videos and VTTs into `docs/media`, run `scripts/media/build_player.py`.

中英文主片各 51 秒。先看两张分镜图，再看 `out` 中的四支视频。整片、列操作和曝光场分别使用独立示例。片中压缩了等待时间，并在实录画面上叠加操作提示、章节标记和鼠标。按钮、净距表及文件列表的放大区域均取自同一帧。复核时看清三个动作，先收窄 B 列，再紧排 C 列，最后把组合拖入 B 列，松手时组合应停在拖动终点。

正式编码使用空输出目录。替换视频和字幕后运行 `scripts/media/build_player.py` 更新离线播放器。以下命令保留早期短片和 12 秒动图的制作流程。

### Review and encode the earlier cut and GIFs

Inspect the example inputs and the two results under `$take`. A local JSON file records which exact capture you chose for review. If the inputs change, start a new take. The two switches below separate short previews from the longer final render.

```powershell
$lock = "$work\review.json"
$checked | Add-Member -NotePropertyName sampleApproved -NotePropertyValue $true
$checked | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $lock -Encoding UTF8
foreach ($phase in @('stills','motion','gif')) {
    node $pipeline --review-approved @sourceArgs --approval $lock --phase $phase --out "$work\$phase"
    if ($LASTEXITCODE -ne 0) { throw "Review failed for $phase" }
}
```

Check the AWG and AWGR junctions, the last held frame and first released frame, column labels, the export buttons and all four filenames in both languages. Check the GIF at 360 px wide and across the loop boundary. After the review, run the full encode.

```powershell
$checked | Add-Member -NotePropertyName approved -NotePropertyValue $true
$checked | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $lock -Encoding UTF8
node $pipeline --render-approved @sourceArgs --approval $lock --out "$work\render"
if ($LASTEXITCODE -ne 0) { throw 'Render failed' }
node $pipeline --verify-output --out "$work\render"
```

The eight demo files for the repository are in `$work\render\docs\media`. The six files at the render root are matching copies for local viewing. Only the repository set belongs in source control.

### Walkthroughs, teaching GIFs and stills

```powershell
$rec = 'scripts/media/record_walkthrough.mjs'
$enc = 'scripts/media/encode_media.py'
node $rec --preflight --python $py --browser $browser --out "$work\preflight"
foreach ($lang in @('en','zh-CN')) {
    $guide = "$work\guide-$lang"
    $stem = if ($lang -eq 'en') { 'walkthrough' } else { 'walkthrough-zh-CN' }
    node $rec --language $lang --python $py --browser $browser --out $guide
    if ($LASTEXITCODE -ne 0) { throw "Recording failed for $lang" }
    & $py -B -X utf8 $enc --input $guide --check-input
    if ($LASTEXITCODE -ne 0) { throw 'Check the guide frames and timings' }
    & $py -B -X utf8 $enc --input $guide --ffmpeg $ff --mp4 "$work\$stem.mp4" --hd-width 0 --hd-height 0 --out-fps 24 --crf 18 --threads 1
    if ($LASTEXITCODE -ne 0) { throw 'Walkthrough encoding failed' }
}
foreach ($lang in @('en','zh-CN')) {
    $suffix = if ($lang -eq 'en') { '' } else { '-zh-CN' }
    foreach ($item in @('columns','wafer-sizes')) {
        $name = "$item$suffix"
        $mode = if ($item -eq 'columns') { '--columns-only' } else { '--sizes-only' }
        node $rec $mode --language $lang --python $py --browser $browser --out "$work\$name"
        if ($LASTEXITCODE -ne 0) { throw "Recording failed for $name" }
        & $py -B -X utf8 $enc --input "$work\$name" --ffmpeg $ff --gif "$work\$name.gif" --gif-width 640 --gif-height 360 --gif-close-loop --gif-map "$work\$name-map.json" --threads 1
        if ($LASTEXITCODE -ne 0) { throw "GIF encoding failed for $name" }
    }
}
node scripts/media/record_workbench_stills.mjs --python $py --browser $browser --out "$work\stills"
```

Review the matching `walkthrough.en.vtt` and `walkthrough.zh-CN.vtt` from the two guide folders. After selecting the finished MP4, GIF, VTT and PNG files for `docs/media`, refresh the offline subtitle track. If scene timings changed, update the chapter list in [player.js](../../docs/media/player.js) as well.

```powershell
& $py -B -X utf8 scripts/media/build_player.py
& $py -B -X utf8 scripts/media/build_player.py --check
```

### Timing the GIFs on `main`

For each language, use the corresponding 1080p `demo.mp4` or `demo-zh-CN.mp4` as the source. For `hero-demo*`, speed up the full 51 s cut by 2.5×. For `mpw-field*`, trim **29.5 s–45.0 s** in the original timeline, crop to the workbench GUI and play at 1.8×. Keep the separate 12 s `demo*` GIFs. GIF delays are quantized to hundredths of a second, so use the measured loop times above.

The column and diameter loops retain the decoded frames of the `v0.3.2` tag. After the teaching GIF encode, use these frame delays in milliseconds for either language to match `main` playback.

- `columns*` — `800, 230, 1140, 230, 1140, 230, 1360, 230, 1360, 150, 150, 150, 680, 800`
- `wafer-sizes*` — `650, 1300, 1300, 1300, 1300, 1300, 650`

## File checks

These 24 media assets reflect the current `main` checkout. The `v0.3.2` Release tag archives retain the original pre-speedup files and hashes for `columns*` (19 s) and `wafer-sizes*` (21 s). The `hero-demo*` and `mpw-field*` pairs were added after the tag. Use the matching revision when comparing files.

Dimensions are in pixels. Times in seconds come from one GIF loop or the MP4 video track. WebVTT rows report cue count and the last cue end time. PNGs are stills. The player HTML, CSS and JavaScript are excluded.

```powershell
Get-ChildItem .\docs\media -File | Where-Object Extension -in '.gif','.mp4','.png','.vtt' |
    Select-Object Name, Length, @{Name='SHA256'; Expression={(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()}}
```

| Asset | Bytes | Pixels | Frames / cues | Seconds | SHA-256 |
| --- | ---: | ---: | ---: | ---: | --- |
| [columns-zh-CN.gif](../../docs/media/columns-zh-CN.gif) | 812,459 | 640×360 | 14 | 8.65 | `0a4dea4a6e6af7f18f2cbbc05d19221209f71976d684f5bb287869dd5a9414f5` |
| [columns.gif](../../docs/media/columns.gif) | 819,845 | 640×360 | 14 | 8.65 | `6fc316766189192bb10ce1e7b3e70ccaf8c06842f9c34f322c157dea93dcd5a2` |
| [custom-field.png](../../docs/media/custom-field.png) | 807,092 | 3840×2160 | 1 | — | `0bbcca6c5f4bc055ccdb9e3ae406610c96b0a83fa58c86607bd898e18d02205f` |
| [demo-4k-zh-CN.mp4](../../docs/media/demo-4k-zh-CN.mp4) | 14,795,962 | 3840×2160 | 3,060 | 51.00 | `b1f7700d1862104d3a93a39bca5744733be9880304790008d1fedda616076028` |
| [demo-4k.mp4](../../docs/media/demo-4k.mp4) | 14,442,711 | 3840×2160 | 3,060 | 51.00 | `79a2d38edbb31adff67fad7c21161b10dd56f75312b63dbe245a308a3f65b395` |
| [demo-zh-CN.gif](../../docs/media/demo-zh-CN.gif) | 1,921,477 | 768×432 | 240 | 12.00 | `9942d325fcb420b9da6cf7f1875c2d0ff6d88dc49ef6d984760bbd02b5ab2229` |
| [demo-zh-CN.mp4](../../docs/media/demo-zh-CN.mp4) | 6,215,812 | 1920×1080 | 3,060 | 51.00 | `68a97af5be6f36cd68c5391932068e318050e4255dddb0f379a5e34358b69e06` |
| [demo.en.vtt](../../docs/media/demo.en.vtt) | 2,175 | — | 24 | 50.96 | `9406c217cb5af3663c3ce6880e653b7267501ba1f4d95d8e966b679f90ae68d2` |
| [demo.gif](../../docs/media/demo.gif) | 1,889,329 | 768×432 | 240 | 12.00 | `8d6a9c21cbc20e6764cd1b3260e1aeaee8f708440524089e46f52a40712796f5` |
| [demo.mp4](../../docs/media/demo.mp4) | 6,252,641 | 1920×1080 | 3,060 | 51.00 | `c8aabb5b8ef873ce36e4849b70f1e0d121ed7789638f22ba319c67eb89e529cd` |
| [demo.zh-CN.vtt](../../docs/media/demo.zh-CN.vtt) | 2,195 | — | 24 | 50.96 | `3406780cf516db976a724c5cd6f1056b7b770c7b17f1b4fe04829fe8f72663d4` |
| [hero-4k.png](../../docs/media/hero-4k.png) | 1,298,628 | 3840×2160 | 1 | — | `bafa2e2831c0ea6fb52ea2d8984512fbf5944fd5615c064082121d4927febd19` |
| [hero-demo-zh-CN.gif](../../docs/media/hero-demo-zh-CN.gif) | 1,990,787 | 768×432 | 245 | 20.41 | `2a6d2e7cf54e03345dabe5907720fb2bb529a2934c6726bb3cc4984d0a48077d` |
| [hero-demo.gif](../../docs/media/hero-demo.gif) | 2,077,833 | 768×432 | 245 | 20.41 | `e9e9e77f3d1c59458b321537a082e45f55e66f216ac6e57dc440efe2b32d25b2` |
| [mpw-field-zh-CN.gif](../../docs/media/mpw-field-zh-CN.gif) | 553,975 | 640×360 | 129 | 8.60 | `7e6708435da1c52fab53ea9f78629992fbd84a5db865ef49e15674000628b6d4` |
| [mpw-field.gif](../../docs/media/mpw-field.gif) | 578,086 | 640×360 | 129 | 8.60 | `9df6437bd87c5259fff607d97d005a9b2190c96a6ed034a6c3a0143469946b06` |
| [stepper-4k.png](../../docs/media/stepper-4k.png) | 826,904 | 3840×2160 | 1 | — | `ba33ae89f8b939d0e4b8ee3cac94dddef0c5cd8bc1a4123d94cce985abda3d48` |
| [wafer-sizes-zh-CN.gif](../../docs/media/wafer-sizes-zh-CN.gif) | 668,253 | 640×360 | 7 | 7.80 | `438904dbb25053371b7cc743b90393c72a432ff421d27f2b972da875346b8222` |
| [wafer-sizes.gif](../../docs/media/wafer-sizes.gif) | 686,649 | 640×360 | 7 | 7.80 | `41a53e13fcd88fd209c25f583bddfb0d65472ed44666fa6c768d9107384283b9` |
| [walkthrough-zh-CN.mp4](../../docs/media/walkthrough-zh-CN.mp4) | 6,352,971 | 1920×1080 | 2,724 | 113.50 | `4db1f485f97aa77312257a82a54fe4890d10155e069f3b320decdf985c19a059` |
| [walkthrough.en.vtt](../../docs/media/walkthrough.en.vtt) | 3,011 | — | 28 | 113.50 | `60ec76565fe8c67f3e52bbdebefc07fee3b5d3f5113b16983b6349942e1ab98a` |
| [walkthrough.mp4](../../docs/media/walkthrough.mp4) | 6,271,165 | 1920×1080 | 2,724 | 113.50 | `710910ba5eb391890da540d7e822ddab78dc7001ab2bbe7155dee3b2cdc9d945` |
| [walkthrough.zh-CN.vtt](../../docs/media/walkthrough.zh-CN.vtt) | 3,029 | — | 28 | 113.50 | `a42cbde3f691979a91a4a4e262fcfdc20a1092cc89f32133f173f4bb4ba7d942` |
| [workbench-light.png](../../docs/media/workbench-light.png) | 1,312,107 | 3840×2160 | 1 | — | `f9dd2ca2154dcf487012516e75b0f1d1f5656510841273e2d810134cfb760df1` |
