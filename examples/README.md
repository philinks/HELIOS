# HELIOS placement examples | 晶圆排版示例

HELIOS places existing GDS dies on a wafer, checks the layout and exports wafer-level GDS. These 14 synthetic examples demonstrate geometry, topology and placement. Material names organize the catalog. Use the application directly for placement and export.

HELIOS 将已有 GDS 芯片放置到晶圆上，检查排版并输出整片 GDS。这 14 款合成示例用于演示几何、拓扑与排片。材料名称用于目录分组，可直接使用软件完成排版与导出。

| GDS layer | Geometry | 图形 |
| --- | --- | --- |
| 1/0 | Waveguides, free-propagation regions, resonators and the 17 transverse bars on the grating test coupon | 波导、自由传播区、谐振体及光栅测试片的 17 条横向测试条 |
| 10/0 | Local electrode pads and leads on the facet and optoelectronic coupons | 端面与光电测试片的局部电极焊盘和引线 |
| 20/0 | Alignment marks and outlines for the reusable test sites | 对准标记和复用测试位的轮廓 |
| 30/0 | West access lane for the selected port or passive test site in each row | 每行选定端口或无源测试位的西侧访问线 |
| 40/0 | North probe access on the applicable groups, aligned with the center electrode on the two electrode coupons | 适用分组的北侧探针访问图形，在两款电极测试片上对准中间电极 |

Each die contains a 7 × 5 array of its test unit. SOI's 1 × 3 schematic AWG has two separate free-propagation regions and nine upward arms. The port and array faces are circular arcs, each centered on the opposite face's axial aperture. The guides meet both faces radially. Consecutive arm centerlines measured between the array faces increase by 14 µm. The SOI crossing intentionally intersects once. The SiN ring bank has two separate rings and two buses. The InP disk is solid and sits apart from its bus. The two different GDS files named `test-die.gds` test source identity by path and SHA-256.

各芯片含 7×5 个测试单元。SOI 的 1×3 阵列波导光栅示例有两个独立的自由传播区和 9 条向上的阵列臂，端口面与阵列面各为圆弧，圆心分别位于对面中央孔径，波导沿各孔径的局部半径接入。按两阵列界面之间的中心线长度计，相邻阵列臂的步长为 14 µm。SOI 交叉测试结构包含一次有意相交。SiN 阵列的两环与两总线各自独立。InP 谐振盘为实心，和总线间留有间隙。两份同名 `test-die.gds` 用路径及 SHA-256 演示源身份识别。

Run `python -B examples/generate.py` from the project root to regenerate the GDS and catalog. Use `--output <directory>` for a separate rebuild directory. Run `python -B scripts/audit/check_examples.py` to check source hashes and layout metadata. Run `python -B scripts/audit/check_export.py <manifest.json>` to check an exported bundle against its source GDS.

在项目根目录执行 `python -B examples/generate.py`，可重建 GDS 和目录。使用 `--output <目录>` 可在独立目录重建。运行 `python -B scripts/audit/check_examples.py` 核对源哈希和版图元数据。运行 `python -B scripts/audit/check_export.py <manifest.json>`，可对照源 GDS 核查导出文件。
