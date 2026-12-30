# Compact silicon photonics examples · 小型硅光排版示例

These are on-chip structures used as independent objects for a packing exercise. See the [MPW blocks](../mpw/README.md) for millimetre-scale chip layouts. 此处把片内测试结构作为单独对象用于密排练习。毫米级设计块见[硅光多项目晶圆](../mpw/README.md)。

Click **Coupons** on a blank workbench, then **Auto Arrange** and **Fit field**. Click a catalog tile to highlight its copies. The 22 × 33 mm rectangle represents a single exposure. The 100 µm placement gap is measured between die bounding boxes.

在初始空白工作台点击「硅光小样」「自动排版」「聚焦曝光场」。点选器件卡片可高亮同一来源的芯片。曝光场默认是单个 22 × 33 mm 矩形，排版间距为芯片外框之间的 100 µm。

| GDS | 器件 | Width × height (µm) | 22 × 33 mm | 26 × 30 mm |
| --- | --- | ---: | ---: | ---: |
| [Dual ring](gds/SiPh/dual-ring.gds) | 双微环 | 400 × 150 | 272 | 243 |
| [MZI](gds/SiPh/mzi.gds) | 马赫–曾德尔干涉仪 | 600 × 180 | 223 | 239 |
| [1 × 4 MMI](gds/SiPh/mmi-tree.gds) | 多模干涉分束器 | 800 × 240 | 224 | 240 |
| [Coupler bank](gds/SiPh/coupler-bank.gds) | 定向耦合器组 | 900 × 420 | 220 | 239 |
| [Folded delay](gds/SiPh/folded-delay.gds) | 折返延迟线 | 1200 × 540 | 220 | 235 |
| [Ring bank](gds/SiPh/ring-bank.gds) | 微环阵列 | 1500 × 640 | 220 | 235 |

[generate.py](generate.py) builds all six designs from scratch. The GDS grid is 1 nm. Layer 1/0 holds illustrative waveguides. Four corner marks on 10/0 set the placement footprint. The inputs have no foundry qualification or optical performance claims. The [catalog](catalog.json) binds each file to its SHA-256 and permits 0° and 180° placement.

[生成器](generate.py)从零绘制全部六款示例。GDS 网格为 1 nm，1/0 层绘制波导示意，10/0 层用四角标记确定排版外框。示例只用于排版练习，未进行光学仿真或晶圆厂工艺签核。[器件目录](catalog.json)绑定每个文件的 SHA-256，允许 0° 和 180° 放置。

The six coupons retain their original footprints and 500 nm guide width. The dual ring and ring bank use closed annuli. At each intended ring-to-bus coupling location the drawn edge gap is 0.250 µm. The MZI and MMI tree use horizontal guides that extend 1 µm into their MMI regions. The four directional-coupler pairs have a 0.260 µm minimum gap, and the folded delay is a single continuous guide.

六件小样保留原外框和 500 nm 波导线宽。双微环与微环阵列采用闭合环形多边形，在各预定耦合位置，环与总线的图形边缘间隙为 0.250 µm。MZI 与 MMI 树的波导水平接入 MMI 区，每处嵌入 1 µm。四对定向耦合器的最小间隙为 0.260 µm，折返延迟线是一条连续波导。

Run from the project root to rebuild the examples and open each demo in a new workspace. 在项目根目录执行以下命令可重建示例，并分别在新工作区打开两种布局。

```powershell
python -B examples/silicon/generate.py
.\showcase.cmd 200 --silicon
.\showcase.cmd 200 --silicon --field 26 30
.\showcase.cmd 50 --mixed
```
