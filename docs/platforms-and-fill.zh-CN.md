# 平台约束、掩膜填充、面积与颜色标签

**[English](platforms-and-fill.md)** · **[简体中文](platforms-and-fill.zh-CN.md)**

> **声明：** 以下各平台数值均为**人为构造、可编辑的教学预设**
> （`wafer_studio/platforms.py`），**不是**代工厂 PDK、材料物理规则、厂规或
> 光学性能保证。软件不会根据文件名、掩膜层或材料名猜测器件朝向。

## 1. 可编辑平台预设

七组预设共享同一套排片引擎。切换预设仅替换标量街宽/通道深度和平台允许方向；
现有禁区（`keepouts`）与单源覆盖项会保留，确认后方可复位。

| 预设 ID | 场景标签 | `street_x_um` / `street_y_um` | `allowed_rots` | `optical_um` / `probe_um` |
| --- | --- | --- | --- | --- |
| `generic` | 通用（默认） | `0` / `0` | `0, 1, 2, 3` | `0` / `0` |
| `sin` | SiN 无源光路 | `60` / `60` | `0, 1, 2, 3` | `120` / `0` |
| `sio2` | SiO₂ 端面对接阵列 | `140` / `80` | `0, 2` | `200` / `0` |
| `soi` | SOI 光电测试 | `110` / `70` | `0, 2` | `80` / `120` |
| `inp` | InP 有源端面 | `160` / `90` | `0` | `240` / `100` |
| `ln` | 铌酸锂调制器 | `80` / `160` | `0, 2` | `100` / `220` |
| `hybrid` | 光电融合集成 | `180` / `180` | `0, 1, 2, 3` | `250` / `250` |

### 100 mm 与 300 mm 实体 GDS 实测结果

HELIOS v0.3.2 使用 `examples/gds/` 中当前的 14 款合成 GDS 芯片及随附目录参数。每组从空白方案开始，选用表中预设和 `fill` 排片模式，采用整圆晶圆（`flat_length_mm = 0`）、3 mm 边缘排除和 100 µm 最小净距，关闭单曝光场和掩膜填充。

16 组均完成排片、GDS 组装和 `inspect_gds()` 回读。每组均覆盖全部来源，无越界、重叠、净距或平台违规。利用率为芯片包围盒总面积除以可用圆面积。最小净距取包围盒之间的最短距离，最远角点取包围盒角点到圆心的最大距离。

| 晶圆 / 预设 | 策略 | 颗数 | 包围盒利用率 | 实测最小净距 (µm) | 最远角点 (µm) |
| --- | --- | ---: | ---: | ---: | ---: |
| `100 mm` · `generic` | `family_center` | 388 | 86.8057% | 100.002 | 46,947.035 |
| `100 mm` · `generic` | `wide_center` | 393 | 87.9861% | 100.002 | 46,946.984 |
| `100 mm` · `sin` | `family_center` | 379 | 85.1549% | 100.002 | 46,947.000 |
| `100 mm` · `sin` | `wide_center` | 385 | 86.5839% | 100.002 | 46,946.950 |
| `100 mm` · `sio2` | `family_center` | 375 | 84.9921% | 100.002 | 46,945.706 |
| `100 mm` · `sio2` | `wide_center` | 373 | 84.8377% | 100.002 | 46,945.633 |
| `100 mm` · `soi` | `family_center` | 419 | 85.9320% | 100.002 | 46,946.713 |
| `100 mm` · `soi` | `wide_center` | 423 | 86.0829% | 100.002 | 46,944.195 |
| `100 mm` · `inp` | `family_center` | 393 | 83.2525% | 100.002 | 46,945.046 |
| `100 mm` · `inp` | `wide_center` | 401 | 83.5387% | 100.002 | 46,944.963 |
| `100 mm` · `ln` | `family_center` | 407 | 83.3888% | 150.002 | 46,924.611 |
| `100 mm` · `ln` | `wide_center` | 412 | 83.7313% | 150.002 | 46,924.783 |
| `100 mm` · `hybrid` | `family_center` | 387 | 79.5719% | 180.002 | 46,904.483 |
| `100 mm` · `hybrid` | `wide_center` | 396 | 80.9095% | 180.002 | 46,901.869 |
| `300 mm` · `generic` | `family_center` | 3,935 | 92.1179% | 100.002 | 146,949.031 |
| `300 mm` · `generic` | `wide_center` | 3,941 | 92.1861% | 100.002 | 146,949.014 |

另对 100 mm `generic` / `family_center` 方案执行预览和四件套导出，内置 `python -m wafer_studio verify <manifest.json>` 与[独立审计](../scripts/audit/check_export.py)（`--inputs` 指向同批输入并启用 `--require-all`）均通过。

### 约束规则（`wafer_studio/platforms.py` 与 `geometry.py`）

1. **合法旋转交集**：`platform.allowed_rots ∩ device.allowed_rots`；交集为空
   报 `ROTATION_FORBIDDEN`（`UNPLACED`）。不执行隐式镜像。
2. **切割道与最小净距**：按晶圆坐标在左右各扩 `street_x_um / 2`、上下各扩
   `street_y_um / 2`。原 bbox 需满足 `wafer.gap_um`，街宽膨胀框不得重叠，
   **不重复相加**。不保证全片共线锯切通道。
3. **禁布区（`keepouts`）**：闭合矩形 `[xmin, ymin, xmax, ymax]`；街道与
   测试通道不得侵入禁区（`KEEPOUT`）。
4. **测试通道（`access`）**：未转 bbox 中心坐标定义（`W/E/N/S` 与可选
   `span_um`），按 `optical_um` / `probe_um` 向外延伸（`0` 禁用），随实例旋转
   平移。可与自身街道重合，须避开其他实体、通道与禁区；不代表探针运动仿真。
5. **可用区域**由晶圆外形、留边与曝光场共同确定。芯片、街道、测试通道和列框须完整位于区域内。
   - 坐标原点在晶圆中心。设直径为 D、留边为 E、底部平边弦长为 L，单位均为 mm。圆弧安全半径为 `R = D/2 − E`，平边内侧下限为 `y = −H`，其中 `H = √(D² − L²)/2 − E`，要求 H 大于零。L 为 0 时不截平边。
   - 整圆面积为 `πR²`。带平边时，可用面积为 `S = R²(π − acos(H/R)) + H√(R² − H²)`，反余弦用弧度。
   - 矩形场以原点为中心、宽沿 X、高沿 Y，四角均须在安全区内。此时 `S = 宽 × 高`，不重复扣除留边。22 × 33 mm 单场为 726 mm²。导出保留晶圆外形，可用区辅助层写入矩形轮廓。内部长度、面积分别换算为 µm、µm²。
6. **焊盘/端面填充保护（`protect_boxes`）**：仅限制线填充，不改变排片占位。

## 2. 可选掩膜线填充（`wafer_studio/fill/`）

`arrange.mode`（`"once"` / `"fill"` / `"balanced"`）决定芯片如何排布在晶圆上，
与 `plan.fill.enabled`（生成掩膜填充线）完全独立。其中 `"balanced"`（均衡
混排）先覆盖全部可行来源，再尽量均衡各源重复颗数。

### 已实现规则与保护（`engine.py`、`clearance.py`、`validate.py`、`patterns.py`）

- **图案**：`horizontal`（水平）、`vertical`（垂直）、`diagonal`（+45°）、
  `staggered`（水平交错断线，邻行错半周期，相位锁定晶圆中心）。
- **分块与预算**：`DEFAULT_TILE_SIZE_UM = 10,000 µm`、
  `DEFAULT_TIME_BUDGET_S = 120 s`、`MAX_FILL_PRIMITIVES = 10,000,000`、
  `MAX_OUTPUT_POLYGONS = 10,000,000`、`SAFE_CIRCLE_VERTICES = 4,096`、
  `MAX_PREVIEW_SEGMENTS = 6,000`。
- **十进制网格向上取整（`validate.py`）**：`clearance_um` 按精确十进制有理数
  （`Fraction(str(clearance_um)) / Fraction(str(dbu_um))`）向上取整为整数
  `clearance_dbu`；`0` 保持 `0`，任意正净距至少为 `1 DBU`，不减浮点 epsilon。
- **逐原始图元生成与有界重试（`engine.py`）**：对每个经层级变换后的有面积原始
  图元（`Polygon`、`Box` 与有宽度 `Path`），先用 KLayout `mode=2` 逐图元外扩，
  采用方形或限斜接折角处理。外扩使用完整图元，在分块裁切与取并集之前完成。对 `clearance_dbu > 0`，
  首次按取整目标额外加 `+3 DBU`。若填充与被避让源图形的净距不足，可从未填充原图
  按 `+6`、`+12 DBU` 的额外裕量依次重生。每次保持方案、图层和保护区，并受总时限、
  坐标与图元预算约束。这些数值用于生成，验收依据取整后的目标和写盘 GDS。
- **写盘完整边核验（`clearance.py`）**：`verify_fill_geometry()` 从磁盘回读暂存 GDS，
  检查可用区与保守外扩后的 `protected_boxes`。原图到填充的净距核验独立于按块进行的
  覆盖率统计，以所选原图及填充图形未裁切的完整外边界和孔边为准。正净距目标 `d` 用
  精确整数的线段相交、双向点到线段距离判定，欧氏距离小于 `d` 时拒绝，恰等则允许。
  零净距允许合法共边和端点接触，禁止任何正面积侵入，含网格布尔面积取整后可能消失
  的穿越侵入。`inspect_gds()` 和 CLI `verify` 只读核验给定文件。
  [独立导出审计](../scripts/audit/check_export.py) 也按同一净距规则核验写盘几何。
- **原子暂存与失败清理**：`process()` 拒绝源/目标指向同一文件或别名，仅在生成、
  回读净距校验、覆盖率统计与预览提取全部完成后才通过 `os.replace` 原子提交目标
  文件。净距或重叠核验不合格的候选不交付。无法满足净距规则时返回 `FILL_CLEARANCE`，
  报告目标、网格、图层和位置。失败时清理本次临时文件，保留源 GDS 和已有目标文件。
- **可用区内缩 `1 DBU` 裁切**：填充裁切使用 `inward_margin_dbu=1.0`，避免整格
  化顶点（含 `+45°` 线条）超出可用区域。
- **碎块过滤**：先跨块合并触及分块边缘的多边形以避免接缝截断，再过滤保留面积
  `>= max(1, round(0.25 * width_dbu²))` 且在 `erode = width_dbu // 8 >= 1` 时
  与自身 `mode=2` 内缩 `-erode` 结果相交的图形。
- **空填充直接报错**：当 `plan.fill.enabled` 为 `true` 而剔除避让与碎块后产生
  **0** 个填充图形时，`process()` 与 `inspect_gds()` 均抛出
  `FillError("FILL_INVALID", ...)`，绝不静默返回空填充层。
- **统计层、避让层与适用边界**：`measure_layers` 与 `avoid_layers` 独立配置
  （`null` = 全部原图层，`[]` = 空选），始终排除辅助圆与填充层；指定层冲突报
  `LAYER_CONFLICT`。禁区、街道、测试通道与 `protect_boxes` 无条件保护。`Path`
  轮廓按 KLayout 网格离散，掩膜填充仅用于几何密度辅助与统计，不替代代工厂 CMP
  或 DRC 签核。
- **实测夹具**：7.5 mm 合成夹具（留边 `0.5 mm`，横线 `8 µm`，节距 `120 µm`，
  净距 `12 µm`）输出层 `902/0`、`78` 条预览线段、填充面积
  `1,325,033.752564 µm²`、与原图重叠面积为 `0`；选用源层 `2/5` 触发
  `LAYER_CONFLICT`。

### 覆盖率口径（`coverage`）

令可用面积 `S`（`safe_um2`），可用区内所选原图跨层并集为 `O`，填充图形
并集为 `F`（分母 `<= 0` 时返回 `null`）：

| 字段 | 公式 | 含义 |
| --- | --- | --- |
| `safe_um2` | `S` | 可用面积 |
| `original_um2` | `\|O\|` | 原图所选层跨层并集去重面积 |
| `fill_um2` | `\|F\|` | 真实填充图形并集面积 |
| `overlap_um2` | `\|O ∩ F\|` | 原图与填充重叠面积 |
| `union_um2` | `\|O ∪ F\|` | 原图与填充并集面积 |
| `original_ratio` | `\|O\| / S` | 原图占比 |
| `fill_ratio` | `\|F\| / S` | 填充占比 |
| `union_ratio` | `\|O ∪ F\| / S` | 合计占比 |
| `fill_share` | `\|F\| / \|O ∪ F\|` | 填充在合计图形中的占比 |
| `by_layer` | `[{layer:[L,D], area_um2, ratio}]` | 分层层内去重面积（**不能加总冒充 `\|O\|`**） |

仅统计有面积图形（`Polygon`、`Box`、`Path`），排除 `TEXT` 与辅助圆。

即使按网格计算的 `overlap_um2` 为 `0`，验收仍以完整边净距判定为准。

## 3. 已用与剩余晶圆面积（`stats`）

在 `wafer_studio/geometry.py` 中独立于线填充 `coverage` 计算：

| 字段 | 合规布局（允许仅含 `UNPLACED` 提示） | 任一阻塞问题（`OUTSIDE`、`OVERLAP`、`GAP`、`SOURCE_*`、`KEEPOUT` 等） |
| --- | --- | --- |
| `safe_area_um2` | `S` | `S` |
| `used_area_um2` | `min(S, Σ(w × h))` | `null` |
| `remaining_area_um2` | `S - used_area_um2` | `null` |
| `utilization` | `used_area_um2 / S`（`0–1`） | `null` |

- 界面常驻显示总量、已用与剩余的 `mm²`、百分比和双色比例条（空布局 `0%` / `100%`）。
- 剩余面积含间隙、街道、保留区、通道及边角碎片，**不保证**还能排入等面积芯片。
- 异常布局绝不显示负数、重复计数或旧缓存值。

## 4. 芯片颜色、完整图例与标签（纯元数据）

- **同源样式（`plan.styles`）**：按 `(raw_source, source_sha256)` 唯一索引，
  旧方案缺省为 `[]`。
- **单颗覆写（`chip.color`、`chip.tags`）**：未设置时继承同源或由 20 色无撞色
  调色板（`web/js/geometry.js` 的 `buildAutoColorMap`，14 款示例实测 `14/14`
  唯一颜色）自动分配。
- **校验（`wafer_studio/model.py`）**：`color` 仅限 `#RRGGBB`（规范为大写）；
  `tags` 最多 **12** 个去重非空可打印短字符串（单个 ≤ **32** 字符），严格按纯文本
  展示。
- **持久化与 GDS 隔离**：保存/重开、撤销、复制与 `layout.wafer.json` 均保留
  并纳入 `preview_sha256`，**绝不写入 `wafer.gds`**。
- **完整交互图例**：底部可横滚色块条 + 可展开 `全部图例 (N)` 抽屉展示所有已放
  来源的颜色、名称、相对路径与颗数，点击即可高亮定位同源芯片。

另见：[架构与代码地图](architecture.zh-CN.md) · [API 与 CLI](api-and-cli.zh-CN.md) ·
[English Version](platforms-and-fill.md)
