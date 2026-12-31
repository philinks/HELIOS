# <picture><source media="(prefers-color-scheme: dark)" srcset="web/brand/helios-wordmark.svg" /><img src="web/brand/helios-wordmark-dark.svg" height="34" alt="HELIOS" /></picture>

### HELIOS · 晶圆排片与 GDS 拼版工作台（Wafer Die Arrangement Studio）

**简体中文 · [English](README.en.md)** · **v0.3.2 公开预览版** · **MIT 开源许可**

> **面向硅光、光芯片与半导体 MPW 的本地晶圆排片 / GDS 拼版工具** —— 融合整片与单曝光场自动排片、刚性组合精调、掩膜冗余填充、写盘全边几何回读与确定性 AI Agent 协同能力。

HELIOS 将已有的 GDS 芯片排布到整片晶圆（圆片或带主平边）或单个曝光场中，把多模式自动排片、刚性组合交互精调、可选掩膜冗余线填充，以及基于写盘回读的原子四件套导出整合在同一套纯本地工具里——无需联网、零云端依赖、私有版图永不离机。

[![HELIOS 实际操作：框选合并、整组入列与 GDS 净距回读](docs/media/demo-zh-CN.gif)](docs/media/demo-zh-CN.mp4)

| 列操作与刚性组合实时调整 | 晶圆直径与自动排片实时切换 |
| :---: | :---: |
| ![HELIOS 列操作实时演示](docs/media/columns-zh-CN.gif) | ![HELIOS 切换晶圆直径实时演示](docs/media/wafer-sizes-zh-CN.gif) |

[看 51 秒宣传片](docs/media/demo-zh-CN.mp4) · [看 113.5 秒操作教程](docs/media/walkthrough-zh-CN.mp4) · [离线快速入门](docs/guide/index.html#zh-CN) · [AI Agent 协同指南](docs/agents/README.zh-CN.md) · [多 Agent 团队协作](docs/team.zh-CN.md)

---

## 为什么选择 HELIOS？（核心优势）

| 核心能力 | 具体亮点与工程价值 |
| --- | --- |
| **整片晶圆 & 单曝光场一体化** | 内置 `25 mm` – `450 mm` 共 14 档晶圆直径预设并支持自定义直径，支持底边主平边（`flat_length_mm`）、径向边缘排除，以及 `22 × 33 mm`、`26 × 33 mm` 等居中/自定义单曝光场（MPW / Stepper）。 |
| **多模式自动排片 + 刚性组合精调** | 提供 `family_center` / `wide_center` 双策略与 `once`（单份覆盖）/ `fill`（最大化铺满）/ `balanced`（均衡混排）三模式；支持框选建立持久**刚性组合**（横排合并、整组拖拽/旋转/复制/入列）、列框编辑，以及 20 色防撞色自动图例与元数据标签（颜色和标签不污染导出 GDS）。 |
| **7 组可编辑光子/光电平台约束预设** | 内置 `generic`、`sin`、`sio2`、`soi`、`inp`、`ln`、`hybrid` 七组可编辑教学约束（划片道、允许旋转角、光口/探针通道、闭合禁区、填充保护框）。实测 100 mm 晶圆排入 **385–429 颗**（最高 **88.3%** 包围盒利用率），300 mm 晶圆排入 **4,085 颗**（**92.3%** 利用率），0 越界、0 重叠、0 违规。 |
| **掩膜冗余填充 + 全边精确净距验收** | 支持水平、垂直、+45° 斜线、交错断线 4 种掩膜线填充图案，具备分块生成、碎块过滤和原图/填充/并集覆盖率统计；写盘后对**完整边（含孔洞）**执行精确整数几何净距验收，净距不足自动有界增大裕量重试，不合格绝不交付。 |
| **写盘回读 + 原子四件套交付** | 导出自动生成 `wafer.gds`（保留原层级/图层与朝向、无冲突辅助轮廓层、可选 GDS 抬头 `TEXT`）、便携 `layout.wafer.json`、`placements.csv` 与 `manifest.json`（含输入源 SHA-256 及选层同-X 净距回读 `column_spacing`）；配套内置 `verify`、独立审计脚本 `scripts/audit/check_export.py` 及跨机恢复 `restore`。 |
| **本地优先 · 零云端 · 数据安全** | 原生桌面客户端 + 内置本地计算引擎 + 零外部 CDN 静态工作台；服务严格限定于 `127.0.0.1` 回环地址，配合同源校验、内存令牌 `X-Wafer-Token`、工作区进程锁与源 GDS SHA-256 防篡改绑定，私有版图完全留在本机。 |
| **原生 AI Agent 与多 Agent 协同** | 仓库自带 [`AGENTS.md`](AGENTS.md)、标准化 [`SKILL.md`](skills/wafer-studio/SKILL.md) 流程、确定性 JSON 作业接口（`wafer_studio.agent`）、结构化错误码闭环与多 Agent 隔离并行协作规范——不绑定任何模型厂商，绝不靠大模型瞎猜坐标。 |

---

## 如何与 AI Agent 协同工作

HELIOS 既可以完全脱离 AI、单人离线在桌面/浏览器中使用，也从架构层面原生支持接入外部 AI 编程智能体（如 **Codex**、**Claude Code**、**Cursor**、**Antigravity** 等任意支持 Skill 或命令行的 Agent），实现**自动化排片、多方案对比、查错重试与导出验收**。

### 核心设计理念：AI 负责决策编排，本地确定性引擎负责几何计算与把关

- **不绑定模型、不上传私有 GDS**：HELIOS 自身不内置黑盒大模型、不依赖云端 MCP 服务；所有版图数据、工作区和会话令牌都严格留在本地 `127.0.0.1` 回环中。
- **拒绝“大模型猜坐标”**：外部 Agent 不直接手算坐标或篡改 GDS，而是通过标准 UTF-8 JSON 调用本机作业 CLI（`python -m wafer_studio.agent`），由本地确定性几何引擎执行排片、约束检查、填充、组装和写盘回读。
- **强一致性闸口 + 结构化自愈闭环**：每次操作强制校验 `base_sha256` 与 `preview_sha256` 摘要，返回清晰退出码（`0` 成功、`2` 参数错误、`3` 几何违规、`4` 草案/源文件版本过期、`5` 传输或回读异常）与稳定错误码（`KEEPOUT`、`ROTATION_FORBIDDEN`、`STREET_CLEARANCE`、`ACCESS_BLOCKED`、`FILL_CLEARANCE`、`STALE_PREVIEW`、`SOURCE_CHANGED` 等），让 Agent 能依据实报信息精准修复并重试，绝不静默产出坏图。

```mermaid
flowchart LR
    Agent["外部 AI Agent（AGENTS.md + SKILL.md）"]
    CLI["wafer_studio.agent（127.0.0.1 JSON 作业入口）"]
    Engine["HELIOS 本地几何引擎（describe / arrange / check / preview / export）"]
    Bundle["原子四件套（GDS + JSON + CSV + Manifest）"]
    Verify["wafer_studio verify + 独立几何回读审计"]

    Agent -->|"UTF-8 JSON 任务"| CLI
    CLI -->|"X-Wafer-Token 本机回环"| Engine
    Engine -->|"统计指标 / 稳定错误码 / preview_sha256"| Agent
    Engine -->|"摘要核验通过后原子提交"| Bundle
    Bundle --> Verify
    Verify -->|"通过报告 / 失败定位"| Agent
```

### 仓库内置的 Agent 入口与标准 Skill

| 文件入口 | 作用 |
| --- | --- |
| [`AGENTS.md`](AGENTS.md) | 仓库级 Agent 协作总入口（定义软件边界、能力入口、单写入者与隐私红线）。 |
| [`skills/wafer-studio/SKILL.md`](skills/wafer-studio/SKILL.md) | **排版操作 Skill**：教 Agent 按标准 5 步走完 `serve` → `describe` → `arrange` → `check` → `preview` → `export` → `verify`。 |
| [`skills/wafer-studio-dev/SKILL.md`](skills/wafer-studio-dev/SKILL.md) | **模块开发 Skill**：教 Agent 安全地开发、静态注册、回归测试和回滚只读诊断扩展模块。 |
| [`docs/agents/README.zh-CN.md`](docs/agents/README.zh-CN.md) | 完整 Windows PowerShell 命令、JSON 字段表、退出码故障树与实战提示词。 |
| [`docs/team.zh-CN.md`](docs/team.zh-CN.md) | 多 Agent 与团队协作蓝图（含角色分工提示词、任务书与交接模板）。 |

### 单 Agent 快速实战（直接复制提示词就能跑）

1. 在你常用的 AI 智能体工具中打开本仓库目录（或在仓库根目录运行 `codex`），并先执行一次 `.\install.cmd` 初始化隔离环境 `.venv`。
2. 直接粘贴下方提示词（默认使用自带公开教学样例，私有 GDS 请保留在本地）：

> 请读 `skills/wafer-studio/SKILL.md` 及 `docs/agents/README.zh-CN.md`。用本机作业 CLI（`wafer_studio.agent`）在独立工作区操作。先 `describe` 核对输入源，再按 100 mm 晶圆、3 mm 径向留边、100 µm 净距、`soi` 教学预设、`wide_center` 策略和 `balanced` 均衡混排生成候选，保留原保存草稿。按相对路径和 SHA-256 报告各源实际颗数、未排项，以及安全区总量、已用和剩余面积。完成检查与预览后，使用返回的方案与 `preview_sha256` 导出并下载同批四件套产物，运行 `verify` 校验。遇阻时报告步骤、字段及错误码。令牌、凭据及私有输入留在本机。

### 多 Agent 并行探索与团队协作流

针对复杂排片方案选优，HELIOS 提供了经过验证的**多 Agent 隔离工作区协作模式**（详见 [`docs/team.zh-CN.md`](docs/team.zh-CN.md)）：

1. **协调者（Coordinator）**：冻结输入 GDS 相对路径与 SHA-256、晶圆/平台参数与验收口径。
2. **策略执行 A & B（并行）**：在**两个完全隔离的工作区**并发运行（`ws-family/` 跑 `family_center` vs `ws-wide/` 跑 `wide_center`），严禁双写同一目录。
3. **复核者（Reviewer）**：以只读方式按同一口径对比两版候选的阻塞问题、实排/未排颗数、安全区与剩余面积、包围盒利用率与可选填充覆盖率。
4. **唯一出口写入者（Release Writer）**：在正式工作区 `ws-release/` 应用胜出方案、重新预览绑定 `preview_sha256` 并导出四件套。
5. **独立几何核查与人工签核**：执行 `wafer_studio verify` 并配合独立 EDA 工具 / 外部脚本交叉验证后最终放行。

---

## 界面与功能展示

[![深色工作台与晶圆全景](docs/media/hero-4k.png)](docs/media/hero-4k.png)

| 更多视频与高清视图 | 查看入口 |
| --- | --- |
| **51 秒宣传片 & 113.5 秒完整教程**（双语字幕、1080p/4K） | [51 秒中文宣传片](docs/media/demo-zh-CN.mp4) · [113.5 秒中文教程](docs/media/walkthrough-zh-CN.mp4) · [本地分章播放器](docs/media/index.html#zh-CN) |
| **单曝光场、自定义单场与浅色主题** | [26×33 mm 曝光场](docs/media/stepper-4k.png) · [自定义单场](docs/media/custom-field.png) · [浅色工作台](docs/media/workbench-light.png) |

> **提示**：在 GitHub 网页直接点击 `.html` 文件会显示网页源码。下载并解压发行包或仓库后，即可在本机浏览器直接打开[双语离线操作指南](docs/guide/index.html#zh-CN)和[分章视频播放器](docs/media/index.html#zh-CN)。

---

## 平台约束预设与实测规模表现

在随附的 14 款毫米级合成教学 GDS（涵盖 `SiN/`、`SiO2/`、`SOI/`、`InP/`、`Lithium-Niobate/`、`Hybrid/` 共 6 个目录）上实测，全部实现 0 未排、0 越界、0 重叠、0 净距与平台违规：

| 晶圆 / 教学预设 | `family_center` 颗数 / 包围盒利用率 | `wide_center` 颗数 / 包围盒利用率 | 实测最小净距 |
| --- | ---: | ---: | ---: |
| `100 mm` · `generic`（通用） | 396 / 87.12% | 400 / 88.28% | `100.002 µm` |
| `100 mm` · `sin`（氮化硅无源） | 390 / 85.85% | 396 / 87.09% | `100.002 µm` |
| `100 mm` · `sio2`（二氧化硅端面阵列） | 385 / 84.71% | 386 / 84.92% | `100.002 µm` |
| `100 mm` · `soi`（硅光光电测试） | 425 / 85.31% | 429 / 85.57% | `100.002 µm` |
| `100 mm` · `inp`（磷化铟有源端面） | 416 / 83.30% | 419 / 83.38% | `100.002 µm` |
| `100 mm` · `ln`（铌酸锂调制器） | 414 / 83.19% | 418 / 83.46% | `150.002 µm` |
| `100 mm` · `hybrid`（光电混合封装） | 396 / 79.35% | 404 / 80.72% | `180.002 µm` |
| `300 mm` · `generic`（大尺寸整片） | 4,081 / 92.22% | 4,085 / 92.30% | `100.002 µm` |

*完整的约束公式、面积账本与全边净距校验规则见 [平台约束、填充与面积](docs/platforms-and-fill.zh-CN.md)。*

---

## 导出契约与进阶工程工具

- **标准化原子四件套交付**：
  - `wafer.gds`：整片合并 GDS，完整保留原始层级、图层与朝向（无隐式镜像），在无冲突辅助层绘制物理边界与可排区域，支持可选居中抬头 `TEXT`。
  - `layout.wafer.json`：不含本机绝对路径的便携 `schema_version: 1` 方案快照，支持通过 `python -m wafer_studio restore` 跨机无损恢复工程。
  - `placements.csv`：输出网格吸附后的实际中心坐标、旋转步数、相对路径、源哈希与所属列号。
  - `manifest.json`：全链路审计清单，包含参数、源哈希、变换矩阵、`stats`、`coverage`、产物哈希与写盘回读 `readback.column_spacing`（邻列步距、包围盒间隔与指定图层同-X 净距）。
- **按显式端口进行 GDS 直线补长（`wafer_studio.extend`）**：排片前可按 JSON 声明的水平端口将器件两侧直线延伸到指定列宽，保持原层级并执行网格回读校验，不覆盖原文件（详见 [端口补长说明](docs/port-extension.zh-CN.md)）。
- **静态信任表只读诊断模块（`wafer_studio.extensions`）**：内置 `snapshot_geometry` 与 `column_balance` 诊断面板，可通过静态函数表与 CLI（`list` / `doctor` / `register` / `enable` / `disable` / `remove` / `run`）安全扩展自定义双语诊断指标（详见 [诊断模块开发手册](docs/extensions/README.zh-CN.md)）。

---

## 在 Windows x64 上快速开始

### 方式一 · 直接使用桌面版（免配 Python，开箱即用）

- **安装使用**：在仓库右侧 **Releases → `v0.3.2`** 下载 `HELIOS-0.3.2-Windows-x64.zip`，对照 `RELEASE-SHA256.txt` 核验后解压并双击运行 `setup.exe`。安装后从 Windows 开始菜单启动 **HELIOS** 或 **HELIOS Offline Guide**。
- **便携运行**：下载并解压完整仓库或 `HELIOS-0.3.2-source.zip` 到可写目录，对照 `FILES.sha256` 核验后直接双击根目录的 `HELIOS.exe`。
- **运行前提与提醒**：需 Windows x64 与 **Microsoft Edge WebView2 Runtime**（桌面版已内置完整运行环境，无需另装 Python）。安装程序与应用均未签名。默认在 `HELIOS.exe` 旁建立独立的 `workspace`；备份或从 v0.3.1 升级前请先关闭 HELIOS 并备份整个工作区。

### 方式二 · 从源码运行（CLI、Agent 自动化与二次开发）

在 Windows x64 上准备 64 位 CPython 3.12 / 3.13 / 3.14，在仓库根目录打开 PowerShell：

```powershell
.\install.cmd                   # 自动建立隔离 .venv 并安装哈希锁定依赖
.\showcase.cmd 100 --flat 32.5  # 打开 100 mm 主平边晶圆示例（413 颗已排芯片）
```

其他常用命令：
- `.\showcase.cmd --mpw`：打开 200 mm 硅光多项目晶圆（`26 × 33 mm` 单曝光场）示例。
- `.\start.cmd --demo`：载入 14 个跨平台内置教学来源启动工作台。
- `.\start.cmd`：打开空白工作区导入自己的 GDS 文件。
- `.\check.cmd`：在临时目录一键跑通检查、导出、内置与独立回读自检。

---

## 3 步完成第一次排片

1. **选择工作区**：启动 `HELIOS.exe` 默认进入「硅光 · 多项目晶圆」（200 mm 晶圆上的 `26 × 33 mm` 曝光场）。在顶部 **「预设 ▾」** 可切换 100 mm「带主平边」，或切到 **「主工作区」** 点击 **「+ 导入 GDS」** 导入自己的芯片。
2. **排片与精调**：设定晶圆边界、边缘排除和芯片间隔，点击 **「自动排片」** 或选中器件卡片点击 **「+ 放入所选」**。按 `B` 框选两颗芯片后点 **「横排合并」**，再将刚性组合拖入列中。
3. **校验、预览与导出**：先点击 **「校验」**，在 **「列内间隔」** 选择净距检测层后点 **「预览」**，核对回读结果与未排来源后再点 **「导出」**。请将 `wafer.gds`、`layout.wafer.json`、`placements.csv` 和 `manifest.json` 一起保存。

**常用快捷键**：`F1` / `?` 速查 · `Ctrl+F` / `/` 搜索器件 · `F` 聚焦所选 · `0` 适配全图 · `B` 框选 · `R` / `Shift+R` 旋转 90° · `Ctrl+D` 复制 · `Ctrl+Z` 撤销 · `Ctrl+S` 保存（关闭前请确认标题栏星号已消失）。

---

## v0.3.2 本版更新亮点

- **更聪明的复制与对齐**：复制芯片/组合时自动寻找避开已有芯片、禁区与窄列的空位，附近无合适位置时先询问再暂放到可用区外；不同高度芯片重复对齐时整列保持原位。
- **大布局交互更流畅**：平移与缩放大规模版图时大幅减少每帧重复绘制与颜色/光标计算；确认未改动的参数会保留现有预览与撤销栈。
- **导出与安装更稳健**：针对 Windows 短时文件占用增加有界重试与重检回滚机制，确保导出交付原子可靠；支持从原版 v0.3.1 平滑原位升级。

查看完整[更新记录](CHANGELOG.md)。

---

## 完整文档索引

- **架构与技术参考**：[架构与代码地图](docs/architecture.zh-CN.md) · [平台约束、填充与面积](docs/platforms-and-fill.zh-CN.md) · [API、CLI 与恢复](docs/api-and-cli.zh-CN.md)
- **AI Agent 与扩展开发**：[Agent 协作总入口（`AGENTS.md`）](AGENTS.md) · [用外部 Agent 操作 HELIOS](docs/agents/README.zh-CN.md) · [多 Agent 与团队协作指南](docs/team.zh-CN.md) · [维护本地诊断模块](docs/extensions/README.zh-CN.md) · [GDS 端口直线补长](docs/port-extension.zh-CN.md)
- **示例、构建与贡献**：[14 款基础示例库](examples/README.md) · [MPW 硅光示例](examples/mpw/README.md) · [6 个展示器件](examples/showcase/README.md) · [源码构建与排错](docs/build-and-troubleshooting.zh-CN.md) · [重建 Windows 安装程序](installer/README.md) · [参与贡献](CONTRIBUTING.md)

---

## 适用边界与开源许可

HELIOS 专注解决 **已有 GDS 芯片的晶圆/曝光场排版、几何约束校验、可选掩膜线填充与整片 GDS 导出回读**。随附的 32 个 GDS 样例与 7 组平台预设均为合成教学参考；器件物理/光学仿真、工艺认证、CMP 建模与代工厂 DRC 签核需采用对应工艺规则并由专业工具独立完成。请始终将私有 GDS、工作区与凭据留在本机。

项目原创内容采用 [MIT 许可](LICENSE)，随附第三方组件声明（含 GPL-3.0-or-later 的 KLayout、Python、PyInstaller 与 Rust 依赖）见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
