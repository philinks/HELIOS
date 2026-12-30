# API、CLI 与输出参考

**[English](api-and-cli.md)** · **[简体中文](api-and-cli.zh-CN.md)**

## 1. CLI 命令

执行 `.\install.cmd` 后在仓库根目录运行：

| 命令 | 用途 |
| --- | --- |
| `.\check.cmd` | 在临时目录完成示例检查、导出、内置与独立回读 |
| `.\showcase.cmd 100 --flat 32.5` | 创建独立的 100 mm 主平边晶圆示例并打开已排片的工作台 |
| `.\start.cmd` | 启动空白工作台（默认 `workspace/`） |
| `.\start.cmd --demo` | 载入 14 款教学示例启动工作台（`demo workspace/`） |
| `.\start.cmd --workspace "<目录>" --demo --no-browser` | 启动回环服务但不自动打开浏览器 |
| `.\.venv\Scripts\python.exe -I -B -m wafer_studio serve --workspace "<目录>" [--demo] [--no-browser]` | 首行输出 `http://127.0.0.1:<port>/`，提供 `/` 与 `/web/` |
| `.\.venv\Scripts\python.exe -I -B -m wafer_studio demo --out "<空目录>" [--strategy family_center\|wide_center] [--mode once\|fill\|balanced] [--profile <id>]` | 无界面走完排片 → 预览 → 导出 → 回读，并写入 `inputs/` |
| `.\.venv\Scripts\python.exe -I -B -m wafer_studio.extend --input "<输入.gds>" --output "<输出.gds>" --ports "<ports.json>" --target-width-um <宽度>` | 按显式声明的水平端口生成补长后的新 GDS 并执行回读校验（不覆盖原文件） |
| `.\.venv\Scripts\python.exe -I -B -m wafer_studio verify "<manifest.json>"` | 软件内置清单与四件套回读校验（失败返回非零） |
| `.\.venv\Scripts\python.exe -I -B -m wafer_studio restore "<layout.wafer.json>" --workspace "<目录>" [--replace]` | 将便携快照恢复到目标工作区（覆盖既有 `plan.json` 须加 `--replace`） |
| `.\.venv\Scripts\python.exe -I -B -m wafer_studio.extensions list\|doctor\|register\|enable\|disable\|remove\|run <id>` | 管理静态信任根本地模块（stdout 为单条 UTF-8 JSON） |
| `.\.venv\Scripts\python.exe -I -B -m wafer_studio.agent --url "<回环URL>" --request "<job.json>"` | 仅限 `127.0.0.1` 的任务调用器（`describe`、`check`、`arrange`、`preview`、`export`；`-` 从 stdin 读取） |

## 2. 方案 JSON 模型（`schema_version: 1`）

- 直径可自定义，界面提供 25 / 25.4 / 50 / 50.8 / 75 / 76.2 / 100 / 101.6 / 125 / 150 / 152.4 / 200 / 300 / 450 mm 预设。默认直径 100 mm，留边 3 mm，间距 100 µm。
- `flat_length_mm` 为底部弦长，默认 0。设置正数 `field_width_mm` 和 `field_height_mm` 表示居中单曝光场，四角必须在扣除留边和平边后的安全区内。省略这两项可使用整片。
- 拒绝非有限值、`diameter_mm <= 0`、`edge_exclusion_mm` 超出
  `[0, diameter_mm / 2)`、`gap_um < 0` 及按 `0.001 µm` DBU 溢出有符号 32 位
  GDS 坐标（`MAX_GDS_COORD = 2_147_483_647`）。
- `platform`、`fill`、`styles`、`groups`、`column_spacing_layers` 与
  `write_title_to_gds` 均可缺省，旧方案自动补齐默认值（`generic`、关闭填充、
  `[]`、`[]`、`[]`、`false`）。

```json
{
  "schema_version": 1,
  "wafer": { "diameter_mm": 100, "edge_exclusion_mm": 3, "gap_um": 100 },
  "strategy": "family_center",
  "mask_title": "",
  "chips": [
    {
      "id": "C001",
      "raw_source": "SiN/ring-bank.gds",
      "source_sha256": "<64 位小写 sha256>",
      "x": 0,
      "y": 0,
      "rot": 0,
      "col_id": null,
      "color": "#F97316",
      "tags": ["单颗标签示例"]
    }
  ],
  "col_boxes": [
    { "id": "COL_1", "name": "列 1", "x0": -3000, "y0": -5000, "x1": 3000, "y1": 5000 }
  ],
  "platform": {
    "id": "generic",
    "street_x_um": 0,
    "street_y_um": 0,
    "allowed_rots": [0, 1, 2, 3],
    "optical_um": 0,
    "probe_um": 0,
    "keepouts": [],
    "devices": []
  },
  "fill": {
    "enabled": false,
    "pattern": "horizontal",
    "width_um": 5,
    "pitch_um": 100,
    "clearance_um": 10,
    "dash_um": 200,
    "duty": 0.6,
    "layer": null,
    "measure_layers": null,
    "avoid_layers": null
  },
  "styles": [
    {
      "raw_source": "SiN/ring-bank.gds",
      "source_sha256": "<64 位小写 sha256>",
      "color": "#14B8A6",
      "tags": ["无源"]
    }
  ]
}
```

- `styles` 按 `(raw_source, source_sha256)` 唯一索引；`color` 仅限 `#RRGGBB`
  （存为大写）；`tags` 最多 12 个去重非空可打印短字符串（单个 ≤ 32 字符），
  **绝不写入 `wafer.gds`**。
- 可选 `groups` 数组项为 `{ id, name, x_um, y_um, rot, members }`，刚性绑定
  2 颗及以上芯片。`rot` 为逆时针 90° 步数 `0–3`，成员记录
  `{ chip_id, raw_source, source_sha256, dx_um, dy_um, rot }`（相对方向）；
  `chips` 始终保留全局位姿并在验证与 GDS 回读时交叉校验。
- 可选 `column_spacing_layers` 为 `[layer, datatype]` 数组，供预览/导出从写盘
  GDS 回读同 X 净距。
- 可选 `write_title_to_gds` 默认为 `false`；开启时要求非空可打印 ASCII
  `mask_title`，并在独立空闲辅助层的 `(0, 0.91 × 物理半径)`（按输出 DBU 量化）
  写入居中 `TEXT`。画布上的编辑标题始终位于晶圆上沿外侧，随直径、缩放和平移更新。
  单击标题可以编辑，从标题上拖动可以平移画布。视图操作不会改变导出锚点。

## 3. 本机 HTTP API（仅限 `127.0.0.1`）

写接口执行同源校验，并要求在 `X-Wafer-Token` 请求头携带 `GET /api/init` 下发
的内存令牌。令牌严禁写入日志、截图或公开文本。

| 接口 | 请求体 | 返回要点 |
| --- | --- | --- |
| `GET /api/init` | — | `{ catalog, plan, base_sha256, token, product_name, version, build_time }` |
| `GET /api/profiles` | — | `{ profiles: [...] }`（7 组默认预设） |
| `POST /api/import` | `multipart/form-data`（字段 `files`） | 返回 init 结构，显式处理同名冲突 |
| `POST /api/demo` | `{}` | 复制 14 款教学示例，不覆盖用户文件 |
| `POST /api/demo-silicon` | `{}` | 添加六份硅光片内小样，保护已有文件 |
| `POST /api/ui/theme` | `{"theme":"light"}` 或 `{"theme":"dark"}` | 返回已保存的主题。此接口不接受预设参数。 |
| `POST /api/desktop/artifact` | `{ action, export_id, name }` | 桌面版专用。对已核验文件执行 `download`、`show_download` 或 `show_export`，返回本机路径。 |
| `POST /api/preset` | `{"preset":"mpw"}` | 初次创建独立草稿，已有草稿原样打开 |
| `POST /api/rescan_inputs` | `{}` | 重扫输入目录并刷新轮廓 |
| `POST /api/group` | `{ plan, action, group_id?, chip_ids?, name?, members?, x_um?, y_um?, rot?, col_id? }` | 刚性组合操作（`merge_horizontal`、`edit`、`form_col`、`split`、`move`、`rotate`、`duplicate`），返回 `{ plan, group_id }` |
| `POST /api/frame-check` | `{ raw_source, source_sha256, layer: [L, D] }` | 只读已有矩形框检测提示（`four_sides`、`closed_ring`、`closed_path`、`incomplete`、`unknown`） |
| `POST /api/plan/arrange` | `{ plan, base_sha256, mode: "once" \| "fill" \| "balanced", confirm_rebuild_groups? }` | `{ plan, base_sha256, issues, stats }`；含组合方案须传 `confirm_rebuild_groups: true` |
| `POST /api/plan/check` | `{ plan, base_sha256 }` | 快速几何与平台校验（不跑大填充） |
| `POST /api/plan/save` | `{ plan, base_sha256 }` | 原子保存（允许保存带问题草稿） |
| `POST /api/plan/preview` | `{ plan, base_sha256 }` | 追加 `preview_sha256`、`coverage`、`fill_layer`、`fill_preview`、`fill_preview_truncated`、`readback.column_spacing` |
| `POST /api/plan/export` | `{ plan, base_sha256, preview_sha256 }` | 追加 `artifacts: [{ name, url }]`、`coverage`、`fill_layer`、`readback.column_spacing` |
| `GET /api/download/<export_id>/<file>` | — | 仅允许下载当前服务最后一次成功导出的四个文件 |
| `GET /api/modules` | — | 发现已启用扩展描述（`snapshot_geometry`、`column_balance`） |
| `POST /api/modules/run` | `{ id, plan, base_sha256 }` | `{ ok, api_version: 1, result: { rows: [...] } }` |

### `stats` 字段与错误码

- `stats`：`placed`、`unplaced`、`outside`、`overlaps`、`gap_violations`、
  `platform_violations`、`utilization`、`safe_area_um2`、`used_area_um2`、
  `remaining_area_um2`。存在阻塞问题时 `utilization`、`used_area_um2` 与
  `remaining_area_um2` 为 `null`。
- `409 Conflict`：过期草案（`STALE_PLAN`）、过期预览（`STALE_PREVIEW`）、
  源变更（`SOURCE_CHANGED`）。
- `422 Unprocessable Entity`：无效参数或阻塞性几何错误。
- 稳定错误码：`ROTATION_FORBIDDEN`、`STREET_CLEARANCE`、`KEEPOUT`、
  `ACCESS_BLOCKED`、`SOURCE_CHANGED`、`STALE_PLAN`、`STALE_PREVIEW`、
  `FILL_INVALID`、`LAYER_CONFLICT`、`FILL_CLEARANCE`、`READBACK_MISMATCH`、
  `GRID_UNREPRESENTABLE`。

### 主题与文件取回

主题偏好由当前系统用户的各个工作区共享。切换到其他端口后需重新初始化会话。主题请求只发送一个 `theme` 字段，使用当前页面的同源请求和会话令牌，URL 不能带查询参数。收到 `503 THEME_PERSISTENCE_FAILED` 时，本次会话仍可切换主题，下次启动可能恢复旧设置。

下载时使用导出结果中的完整 URL。服务会重新检查本工作区最近一次成功导出的四份文件及其对应的输入 GDS。若收到 `STALE_ARTIFACT`，先核对当前预设和导出批次。若收到 `SOURCE_CHANGED`，先核对输入路径和内容。重新预览并导出后，使用新返回的 URL。桌面版的 `name` 只接受下节中的四个文件名。返回的本机路径不宜写入共享日志。

## 4. 导出包与跨机恢复

HTTP 导出位于 `<workspace>/exports/<export_id>/`（`demo --out <dir>` 直接写
入 `<dir>` 并保留 `inputs/`）：

- `wafer.gds`：合并晶圆 GDS，保留源图层/朝向、可选填充层及无冲突辅助圆
  （示例实测 `900/0`、`901/0`）。
- `layout.wafer.json`：便携 `schema_version: 1` 方案（含 `platform`、`fill`、
  `styles`，无本机绝对路径）。
- `placements.csv`：实际格点中心坐标、旋转、相对路径、哈希与列号。
- `manifest.json`：参数、源哈希、变换、`stats`、`coverage`、产物哈希与回读
  结果（含 `readback.column_spacing`，开启写标题时含 `readback.title`）。

工作台也可基于 `readback.column_spacing` 在前端单独生成可选的
`column_spacing.csv` 视图下载，不改动标准四件套与 `placements.csv` 列契约。

**读懂列内间距。** 同一列中，中心步距按两个芯片的中心计算，包围盒投影间隔按外框计算，同 X 净距则在指定层的实际图形之间沿竖直方向计算。没有共同 X 区间或缺少可测图形时，请看原因字段。空值不能当作零。

**迁移或恢复旧工程。** 保留原工作区。将 `layout.wafer.json` 和对应的整个 `inputs/` 目录复制到新的 `workspace/recovered` 目录，保持输入相对路径和内容不变。安装完成后在项目根目录运行以下命令。

```powershell
.\.venv\Scripts\python.exe -I -B -m wafer_studio restore ".\workspace\recovered\layout.wafer.json" --workspace ".\workspace\recovered"
.\start.cmd --workspace ".\workspace\recovered"
```

在主工作区核对器件来源，再预览和导出。对于 0.2.0 的保存件，应使用当时的 GDS。新版同名示例的哈希可能不同。若现有草案损坏，先备份整个目录，在新工作区从上次成功导出的快照恢复。快照之后未导出的编辑无法从该快照找回。

另见：[English API & CLI](api-and-cli.md) ·
[平台约束、填充与面积](platforms-and-fill.zh-CN.md) ·
[智能体操作指南](agents/README.zh-CN.md) ·
[诊断模块开发手册](extensions/README.zh-CN.md)


## 工作区预设

用同源会话令牌调用 `POST /api/preset` 后，在读取、修改和下载时保持同一 `?preset=mpw` 查询参数。未指定参数时使用主工作区。切换前应先保存当前编辑。请求按工作区隔离，打开新预设不会修改其他标签页对应的目录。可选键为 `mpw`、`mpw-lab`、`coupons`、`circle`、`flat100`、`flat150`、`mixed` 和 `custom`。历史草稿仅在工作区中已有 `presets/saved-NN/plan.json` 时可用，初始化响应的 `saved_presets` 会列出对应条目。获取文件时使用返回的完整下载地址。

源码版执行 `.\showcase.cmd --mpw` 会打开一份独立的 200 mm 硅光排版。其他选项见[尺寸说明](../examples/mpw/README.md)。
