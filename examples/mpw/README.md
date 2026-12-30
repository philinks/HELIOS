# Silicon photonics placement blocks · 硅光设计块

[Open the field view](../../docs/media/stepper-4k.png) · [Catalog](catalog.json) · [Generator](generate.py) · [Compact test structures](../silicon/README.md)

**Presets → SiPh · MPW** opens a populated 200 mm wafer with one 26 × 33 mm field. To start with six inputs and no placements, choose **SiPh · Layout lab**, select **Stepper field**, fit the view and drag a corner. The lab starts with a full wafer boundary. Switch to the field before arranging to reproduce the film.

选择「预设 → 硅光 · 多项目晶圆」可直接查看 200 mm 晶圆上的 26 × 33 mm 单场。选择「硅光 · 自由排版」可从六份原件开始。先将曝光区域切换到矩形，再聚焦、拖动角点、自动排版，即可复现短片。每个预设独立保存，返回时会恢复上次的布局。

## What the dimensions represent · 尺寸依据

- [imec IC-Link](https://www.imeciclink.com/en/asic-fabrication/si) describes iSiPP50G as a 200 mm silicon photonics platform. The [EUROPRACTICE 2026 schedule](https://europractice-ic.com/schedules-prices-2026/) lists the quarter, half, single, double and four-block options. The six examples use these nominal design envelopes, including both half-block orientations. A block is an allocated area. Finished die outlines, edge protection and cuts depend on the run.
- 200 mm 取自 imec 公开的硅光平台。六种外框参考 EUROPRACTICE 2026 年 iSiPP50G 的设计块尺寸，包含横、竖两个半块。采购设计区、光路占地和切割后裸片外形有区别。实际保护区和切割道请按所用批次的模板设定。
- [Nikon NSR-S215D](https://www.nikon.com/business/semi/lineup/) specifies a maximum 26 × 33 mm field and an option for 200 mm wafers. This is a separate equipment reference. The editable 22 × 33 mm starting rectangle is a teaching example. The model places one centred field only. It does not imply imec uses this scanner, allocate reticle borders, generate a step-and-repeat job or predict wafer yield.
- 26 × 33 mm 参考 Nikon 设备公开的最大曝光范围，22 × 33 mm 是可编辑的教学起点。设备与平台依据彼此独立，没有假定代工厂实际使用该型号。示例仅排一个居中场，未计入掩模版边框、工艺监控区和步进阵列，场内数量不能直接折算整片产量。
- [WaferPro silicon wafer dimensions](https://waferpro.com/silicon-wafers/) give nominal primary flats of 32.5 and 57.5 mm for 100 and 150 mm wafers. The 200 and 300 mm entries use notches. The workbench approximates these with a circle and a configurable edge exclusion. It does not check notch geometry. The 50 mm circular gallery is a custom illustration.
- 100 和 150 mm 整片示例的主平边弦长分别为 32.5 和 57.5 mm。200、300 mm 硅片常用定位缺口，程序使用整圆加留边近似，未检查缺口几何。50 mm 整圆是自定义教学示例。请以实物图纸为准。

## Six GDS inputs · 六份原件

| GDS | Block / 外框 (mm) | Optical rows / 片内行数 | Placed / 单场数量 |
| --- | ---: | ---: | ---: |
| [Dual ring](gds/MPW/dual-ring.gds) | 2.50 × 2.50 | 6 | 8 |
| [MZI](gds/MPW/mzi.gds) | 5.15 × 2.50 | 6 | 4 |
| [Coupler bank](gds/MPW/coupler-bank.gds) | 2.50 × 5.15 | 8 | 8 |
| [Folded delay](gds/MPW/folded-delay.gds) | 5.15 × 5.15 | 7 | 4 |
| [1 × 4 MMI](gds/MPW/mmi-tree.gds) | 10.45 × 5.15 | 10 | 2 |
| [Ring bank](gds/MPW/ring-bank.gds) | 10.45 × 10.45 | 12 | 2 |

The 150 µm example gap makes two 2.50 mm slots span 5.15 mm and two 5.15 mm slots span 10.45 mm. This is a packing convention inferred from the dimensions. Neither that gap nor the 3 mm exclusion is a qualified process rule. Wide Center and Balanced Mix place 28 blocks with 636.63 mm² of bounding boxes in 858 mm², or 74.2%. This measures footprint use, independent of waveguide density.

示例间距取 150 µm，使 2 × 2.50 + 0.15 = 5.15 mm、2 × 5.15 + 0.15 = 10.45 mm。此间距是根据外框关系选择的教学值，和 3 mm 留边一样可编辑。采用通用几何规则、宽列居中和均衡混排，28 个设计块共占 636.63 mm²，约占场面积 858 mm² 的 74.2%。这个比例衡量外框利用率，不能用于估算光路密度或成品率。

Rebuild the compact coupons first, then the MPW blocks. The MPW generator verifies each compact coupon against the SiPh catalog and records its SHA-256 as `coupon_source_sha256` in the MPW catalog. The repeated cell keeps the compact coupon's 1/0 layout at 1:1 and uses the block's 10/0 corner marks.

先重建硅光小样，再生成 MPW 设计块。MPW 生成器按 SiPh 目录核对小样，原件的 SHA-256 以 `coupon_source_sha256` 记录于 MPW 目录。片内行按 1:1 复用小样的 1/0 版图，设计块的外框由其 10/0 角标确定。

```powershell
python -B examples/silicon/generate.py
python -B examples/mpw/generate.py
```

The 1 nm grid keeps the 500 nm guides and their outward continuations on 1/0. Each continuation widens to 12 µm over 130 µm. Its outer edge meets the first 2/0 tooth across the full 12 µm width. Each port has 20 teeth, 320 nm wide on a 630 nm pitch, leaving a 310 nm space between successive teeth. These layers are geometric illustrations for placement and export.

版图网格为 1 nm，500 nm 波导与向外的引线位于 1/0。每条引线通过 130 µm 长的锥段扩至 12 µm，锥段宽端与 2/0 首齿在整段 12 µm 边上对齐。每个端口有 20 齿，齿宽 320 nm，齿距 630 nm，齿间净空 310 nm。这些图层用于演示几何排版与导出。
