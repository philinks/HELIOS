# Showcase GDS / GDS 示范

These six original, single-top-cell GDS files demonstrate geometry, topology and wafer placement in HELIOS. Import them individually or alongside the default library under `examples/gds/`.

六款原创单顶层 GDS 用于在 HELIOS 中演示几何、拓扑与排片，可独立导入，也可与 `examples/gds/` 下的默认示例一同导入。

| File | Geometry | 图形 | GDS footprint (mm) |
| --- | --- | --- | ---: |
| `AWGR.gds` | 4 × 4 ports and 15 upper arms | 4×4 端口及 15 条向上的阵列臂 | 6.000 × 2.726 |
| `AWG.gds` | 1 × 4 ports and 15 upper arms | 1×4 端口及 15 条向上的阵列臂 | 6.000 × 2.726 |
| `DC.gds` | Two symmetric S-bends with straight coupling and facet sections | 两条对称 S 弯，带直耦合段和直端段 | 6.000 × 1.738 |
| `Y-branch.gds` | One stem and a symmetric split with a round inner shoulder | 单干线、对称分支及内侧圆肩 | 6.000 × 1.538 |
| `Ring.gds` | Closed circular ring with separate through and drop buses | 闭合圆环及独立的直通、下载总线 | 6.000 × 1.544 |
| `Delay.gds` | One smooth serpentine path | 一条连续的圆弯折返路径 | 5.530 × 1.530 |

The AWG and AWGR face left to right. Each free-propagation region has two circular faces sharing one axis. Each arc is centered on the central aperture of the opposite face, and each guide meets its face radially. Their 15 arms, ordered from bottom to top, increase by 126 µm per step when measured along the centerlines between the two array interfaces.

AWG 与 AWGR 均为左入右出，各自由传播区含两个共轴圆弧面，每条弧以对面中央孔径为圆心，各波导沿其孔径的局部半径接入。15 条阵列臂由下至上排序，沿两阵列界面之间的中心线测量，相邻长度差为 126 µm。

Each device uses GDS layer 1/0 and a 0.001 µm DBU. From the project root, `python -B examples/showcase/generate.py` recreates all six files. Add `--output <directory>` for an isolated rebuild. Timestamp normalization makes each generated file byte-reproducible, including the existing DC and Delay examples.

各示例使用 GDS 1/0 层，DBU 为 0.001 µm。在项目根目录运行 `python -B examples/showcase/generate.py` 可重建六个文件，并可通过 `--output <目录>` 指定独立输出位置。固定时间戳后，每个文件均可逐字节复现，包括已有的 DC 与 Delay。
