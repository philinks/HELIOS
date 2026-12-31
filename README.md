# <picture><source media="(prefers-color-scheme: dark)" srcset="web/brand/helios-wordmark.svg" /><img src="web/brand/helios-wordmark-dark.svg" height="34" alt="HELIOS" /></picture>

### HELIOS · 晶圆排片与 GDS 拼版工作台（Wafer Die Arrangement Studio）

**简体中文 · [English](README.en.md)** · **v0.3.2 公开预览版** · **MIT 开源许可**

> **在所见即所得的画布上完成晶圆排片与 MPW 拼版。** 导入已有 GDS，自动排片后直接拖动芯片、调整列宽和曝光场，检查冲突并回读导出的整片 GDS。

HELIOS 采用 **AI 辅助设计**，团队可借助 AI 快速定制排片规则和诊断面板。安装完成后，日常操作 **100% 本地独立离线运行**，无需大模型、登录或云服务，不消耗模型 Token。

[![HELIOS 完整图形化操作演示：整片排版、旋转紧排、框选合并入列、MPW 曝光场调整与导出回读](docs/media/hero-demo-zh-CN.gif)](docs/media/demo-zh-CN.mp4)

[看 51 秒完整原速宣传片](docs/media/demo-zh-CN.mp4) · [看 113.5 秒操作教程](docs/media/walkthrough-zh-CN.mp4) · [离线快速入门](docs/guide/index.html#zh-CN) · [AI 定制与扩展开发](docs/extensions/README.zh-CN.md) · [AI Agent 协同指南](docs/agents/README.zh-CN.md)

---

## 在 Windows x64 上快速开始

### 安装版与便携版

桌面版自带 Python，需 Microsoft Edge WebView2 Runtime。`setup.exe` 与 `HELIOS.exe` 均未签名，请先核对下载来源和 SHA-256。

- **安装版**　从 [v0.3.2 Release](https://github.com/philinks/HELIOS/releases/tag/v0.3.2) 下载 `HELIOS-0.3.2-Windows-x64.zip`，按同页附件 `RELEASE-SHA256.txt` 核对压缩包。解压后运行 `setup.exe`，从开始菜单打开 **HELIOS** 或 **HELIOS Offline Guide**。
- **发行版源码包**　按 `RELEASE-SHA256.txt` 核对 `HELIOS-0.3.2-source.zip`，解压到可写目录，再用同一 Release 单独附带的 `FILES.sha256` 核对包内文件。双击根目录 `HELIOS.exe` 即可便携运行。
- **直接下载仓库**　GitHub 自动生成的源码归档和当前 `main` 均不含 `FILES.sha256`。`main` 的 README、文档和媒体可能在发版后更新。解压后在根目录运行以下命令，核对本版程序后再启动。

```powershell
Get-FileHash -Algorithm SHA256 .\HELIOS.exe
```

根目录 `HELIOS.exe`（v0.3.2）的 SHA-256 为 `e4576e65a894edb5902ec2ed894d5efdddf9f1b190b5889e19e43aa85883a543`。

桌面版默认在程序旁创建 `workspace/`。升级或备份前，请关闭 HELIOS 并复制整个工作区。

### 从源码运行

准备 64 位 CPython 3.12、3.13 或 3.14，在仓库根目录打开 PowerShell。

```powershell
.\install.cmd                   # 创建 .venv 并安装锁定版本的依赖
.\showcase.cmd 100 --flat 32.5  # 打开带主平边的 100 mm 展示项目
```

| 命令 | 打开的项目或执行的检查 |
| --- | --- |
| `.\showcase.cmd --mpw` | 200 mm 晶圆上的 26 × 33 mm 硅光单曝光场 |
| `.\start.cmd --demo` | 独立的 `demo workspace/`，载入 14 款教学 GDS |
| `.\start.cmd` | 默认主工作区 `workspace/`，首次使用为空，之后重新打开已保存的草稿 |
| `.\check.cmd` | 在临时目录执行示例检查、导出、内置校验与独立审计 |

下文 `python -m` 命令使用项目虚拟环境。可先运行 `.\.venv\Scripts\Activate.ps1`，也可将 `python` 替换为 `.\.venv\Scripts\python.exe`。

---

## 3 步完成第一次排片

1. **选择工作区**　启动 `HELIOS.exe` 默认进入「硅光 · 多项目晶圆」（200 mm 晶圆上的 `26 × 33 mm` 曝光场）。在顶部 **「预设 ▾」** 可切换 100 mm「带主平边」，或切到 **「主工作区」** 点击 **「+ 导入 GDS」** 导入自己的芯片。
2. **排片与精调**　设定晶圆边界、边缘排除和芯片间隔，点击 **「自动排片」** 或选中器件卡片点击 **「+ 放入所选」**。按 `B` 框选两颗芯片后点 **「横排合并」**，再将刚性组合拖入列中。
3. **校验、预览与导出**　先点击 **「校验」**，在 **「列内间隔」** 选择净距检测层后点 **「预览」**，核对回读结果与未排来源后再点 **「导出」**。请将 `wafer.gds`、`layout.wafer.json`、`placements.csv` 和 `manifest.json` 一起保存。

**常用快捷键**　`F1` / `?` 速查 · `Ctrl+F` / `/` 搜索器件 · `F` 聚焦所选 · `0` 适配全图 · `B` 框选 · `R` / `Shift+R` 逆时针 / 顺时针旋转 90° · `Ctrl+D` 复制 · `Ctrl+Z` 撤销 · `Ctrl+S` 保存（关闭前请确认标题栏星号已消失）。

---

## 图形化工作台如何解决排版难题

| 排版任务 | 在画布上操作 |
| --- | --- |
| **在密集版图中找同源芯片** | 器件树保留导入目录结构。用 `Ctrl+F` 搜索，点击图例高亮同源实例，按 `F` 聚焦所选，滚轮缩放，按 `0` 查看全图。 |
| **调整列宽、间距和组合位置** | 用「自动收窄」「列内紧排」「同 X 堆叠」和「↺ 90°」调整单颗芯片与列。组合入列时，系统按需拓宽目标列并移动邻列。含刚性组合的列需先移走或拆分组合才能自动收窄或紧排。 |
| **切换整片与单场** | 选择晶圆直径，设置主平边、留边或居中单曝光场。拖动曝光场边缘手柄调整尺寸，对照安全区、已用面积、剩余面积与利用率。 |
| **排查局部冲突** | 画布实时高亮违规位置。运行「校验」复核越界、重叠、净距、划片道、禁区和光口或探针通道，再预览并检查选层净距。 |

---

## 为什么选择 HELIOS？

| 核心能力 | 工程用途 |
| --- | --- |
| **所见即所得的工作台** | 桌面与浏览器界面均可直接排片、检查和导出，支持中英文切换、深浅主题和快捷键。 |
| **AI 辅助定制，日常离线运行** | 团队可用架构图、开发 Skill 和测试快速扩展功能。日常排版由本机引擎执行，无需模型服务。 |
| **整片晶圆与单曝光场** | 提供 25–450 mm 共 14 档直径预设，也可自定义直径、底边弦长与居中单场尺寸，如 22 × 33 mm 或 26 × 33 mm。 |
| **自动排片与手动精调** | `family_center` 和 `wide_center` 均支持 `once`（每个可放来源尽量放一份）、`fill`（优先覆盖来源并尽量填满）与 `balanced`（均衡混排）。组合随方案保存，颜色与标签不写入 GDS。 |
| **7 组可编辑教学预设** | 可调整划片道、允许旋转角和光口或探针通道。100 mm 排入 **373–423 颗**，包围盒利用率最高 **87.99%**。300 mm `generic` 按 `family_center` 和 `wide_center` 的顺序分别排入 **3,935 颗（92.12%）** 和 **3,941 颗（92.19%）**。 |
| **可选掩膜填充** | 支持水平、垂直、+45° 斜线与交错断线。写盘后对 **完整边（含孔洞）** 执行精确整数几何检查，验收填充图形与所选原始图形之间的净距。有限次重试后仍不合格则停止导出。 |
| **写盘回读与交付** | 核对源指纹、实例位置与朝向，记录选层同 X 净距。校验通过后整批发布四个文件，支持离线复核。 |

---

## 界面与功能展示

| 列框加宽、自动收窄、列内紧排与撤销 | MPW 曝光场手柄拖拽、自动排片与预览 |
| :---: | :---: |
| ![列框加宽、自动收窄、列内紧排与撤销](docs/media/columns-zh-CN.gif) | ![MPW 曝光场手柄拖拽、自动排片与预览](docs/media/mpw-field-zh-CN.gif) |

[![深色工作台与晶圆全景](docs/media/hero-4k.png)](docs/media/hero-4k.png)

| 更多视频与高清视图 | 查看入口 |
| --- | --- |
| **51 秒宣传片（1080p / 4K）与 113.5 秒操作教程（1080p）** | [宣传片 1080p](docs/media/demo-zh-CN.mp4) · [宣传片 4K](docs/media/demo-4k-zh-CN.mp4) · [操作教程](docs/media/walkthrough-zh-CN.mp4) · [分章播放器与双语字幕](docs/media/index.html#zh-CN) |
| **单曝光场与浅色主题** | [26 × 33 mm 曝光场](docs/media/stepper-4k.png) · [自定义单场](docs/media/custom-field.png) · [浅色工作台](docs/media/workbench-light.png) |

> GitHub 网页可能显示 HTML 源码。下载解压后，用本机浏览器打开[双语操作指南](docs/guide/index.html#zh-CN)或[分章播放器](docs/media/index.html#zh-CN)。

---

## v0.3.2 排片实测与平台预设

HELIOS v0.3.2 使用 `examples/gds/` 中当前的 14 款合成 GDS 芯片及随附目录参数。每组从空白方案开始，选用表中预设和 `fill` 排片模式，采用整圆晶圆（`flat_length_mm = 0`）、3 mm 边缘排除和 100 µm 最小净距，关闭单曝光场和掩膜填充。

16 组均完成排片、GDS 组装和 `inspect_gds()` 回读。每组均覆盖全部来源，无越界、重叠、净距或平台违规。利用率为芯片包围盒总面积除以可用圆面积。最小净距取包围盒之间的最短距离，最远角点取包围盒角点到圆心的最大距离。

| 晶圆 / 预设 | 策略 | 颗数 | 包围盒利用率 | 实测最小净距 (µm) | 最远角点 (µm) |
| --- | --- | ---: | ---: | ---: | ---: |
| `100 mm` · `generic` | `family_center` | 388 | 86.81% | 100.002 | 46,947.035 |
| `100 mm` · `generic` | `wide_center` | 393 | 87.99% | 100.002 | 46,946.984 |
| `100 mm` · `sin` | `family_center` | 379 | 85.15% | 100.002 | 46,947.000 |
| `100 mm` · `sin` | `wide_center` | 385 | 86.58% | 100.002 | 46,946.950 |
| `100 mm` · `sio2` | `family_center` | 375 | 84.99% | 100.002 | 46,945.706 |
| `100 mm` · `sio2` | `wide_center` | 373 | 84.84% | 100.002 | 46,945.633 |
| `100 mm` · `soi` | `family_center` | 419 | 85.93% | 100.002 | 46,946.713 |
| `100 mm` · `soi` | `wide_center` | 423 | 86.08% | 100.002 | 46,944.195 |
| `100 mm` · `inp` | `family_center` | 393 | 83.25% | 100.002 | 46,945.046 |
| `100 mm` · `inp` | `wide_center` | 401 | 83.54% | 100.002 | 46,944.963 |
| `100 mm` · `ln` | `family_center` | 407 | 83.39% | 150.002 | 46,924.611 |
| `100 mm` · `ln` | `wide_center` | 412 | 83.73% | 150.002 | 46,924.783 |
| `100 mm` · `hybrid` | `family_center` | 387 | 79.57% | 180.002 | 46,904.483 |
| `100 mm` · `hybrid` | `wide_center` | 396 | 80.91% | 180.002 | 46,901.869 |
| `300 mm` · `generic` | `family_center` | 3,935 | 92.12% | 100.002 | 146,949.031 |
| `300 mm` · `generic` | `wide_center` | 3,941 | 92.19% | 100.002 | 146,949.014 |

[平台约束、填充与面积](docs/platforms-and-fill.zh-CN.md) 列出七组预设参数、四位小数的利用率、面积公式与填充净距规则。

---

## AI 辅助定制与本地独立离线使用

### 定制排片规则与诊断面板

团队可把具体需求和公开样例交给 AI 编程工具，按[架构与代码地图](docs/architecture.zh-CN.md)定位模块。例如，切换划片道和允许旋转角可直接编辑平台预设。要在界面显示每列的芯片数量分布，可从 `column_balance` 入手，按[诊断模块开发手册](docs/extensions/README.zh-CN.md)注册模块并添加回归测试。新排片策略需要修改引擎并单独验证。

**只注册可信代码。** 静态登记的 Python 诊断扩展使用只读快照，但拥有本机 Python 进程的权限，没有操作系统沙箱隔离。

### 日常使用与隐私

HELIOS 服务仅监听 `127.0.0.1`，本机客户端通过 `X-Wafer-Token` 访问。导入、排片、检查、填充与导出回读都可离线完成。HELIOS 本身不会主动上传 GDS。若选用外部 AI 工具，请自行管理其文件访问权限和隐私设置，避免向外部服务发送私有版图、工作区内容或令牌。

### 可选的外部 AI Agent 工作流

按[本机作业指南](docs/agents/README.zh-CN.md)启动服务。外部 Agent 可用 `python -m wafer_studio.agent --url "<url>" --request "<job.json>"` 提交 UTF-8 JSON 作业（`api_version: 1`），由本机引擎计算布局。

```mermaid
flowchart TB
    A["外部 Agent"] -->|JSON| B["作业 CLI"]
    B -->|127.0.0.1| C["排片 → 校验 → 预览"]
    C -->|问题与统计| A
    C -->|同版方案与摘要| D["导出并下载四件套"]
    D --> E["python -m wafer_studio verify bundle/manifest.json"]
```

| 作业 | 方案与摘要要求 |
| --- | --- |
| `describe` | 无需提交方案或摘要，返回目录、预设与草稿。 |
| `arrange` | 必填 `mode`。可同时提交 `plan` 与 `base_sha256`，省略两者时从当前草稿生成候选。 |
| `check`、`preview` | 必须同时提交 `plan` 与 `base_sha256`。 |
| `export` | 必须提交 `plan`、`base_sha256`，以及同一服务为该版方案生成的 `preview_sha256`。 |

**退出码 `0` 仍可能包含非阻塞的 `UNPLACED` 警告。** 检查 `result.issues`，按相对路径和 SHA-256 核对每个来源的实排颗数。退出码 `2` 表示参数问题，`3` 表示阻塞性校验问题，`4` 表示草稿、预览或源文件冲突，`5` 表示服务、传输或回读异常。遇到版本冲突时重新加载、校验和预览。

### Agent 入口与 Skills

| 文件 | 用途 |
| --- | --- |
| [`AGENTS.md`](AGENTS.md) | 项目边界、单写入者与本地数据管理 |
| [排版操作 Skill](skills/wafer-studio/SKILL.md) | 从核对输入到导出验收 |
| [模块开发 Skill](skills/wafer-studio-dev/SKILL.md) | 静态登记、测试和回滚诊断模块 |
| [Agent 操作指南](docs/agents/README.zh-CN.md) | PowerShell 命令、作业字段与排错 |
| [团队指南](docs/team.zh-CN.md) | 分工、评审与交接模板 |

<details>
<summary>展开单 Agent 提示词 · 用公开样例试排</summary>

在仓库根目录完成 `.\install.cmd` 后，将以下提示词交给所选的编程助手。

> 阅读 `skills/wafer-studio/SKILL.md` 和 `docs/agents/README.zh-CN.md`。在新工作区用 `--demo` 启动本机服务，运行 `describe` 核对 14 个来源。保留原草稿，按 100 mm 整圆、3 mm 留边、100 µm 净距、`soi` 预设、`wide_center` 策略与 `balanced` 模式生成候选。按相对路径和 SHA-256 报告各源颗数、未排项和安全区、已用及剩余面积。检查 `result.issues`，处理阻塞问题。校验和预览后，用预览返回的 `plan`、`base_sha256` 和 `preview_sha256` 导出。将同批四个文件下载到 `bundle/`，运行 `python -m wafer_studio verify bundle/manifest.json`。失败时报告步骤、字段和错误码。私有文件和凭据留在本机。

</details>

<details>
<summary>展开多 Agent 协作方案 · 对比两种排片策略</summary>

1. 协调者固定输入相对路径、SHA-256、晶圆参数、约束与验收标准。
2. 两位执行者分别在 `ws-family/` 和 `ws-wide/` 运行 `family_center` 与 `wide_center`。每个工作区只有一位写入者。
3. 复核者只读对比违规、各来源实排与未排数量、面积、利用率和可选填充覆盖率。
4. 交付负责人在 `ws-release/` 重新校验并预览选定方案，使用本次摘要导出。
5. 复核者对同批文件运行 `python -m wafer_studio verify bundle/manifest.json`，结合独立几何审计和人工复核决定是否放行。

</details>

---

## 导出契约与工程工具

### 交付与离线核验

保留同批导出的四个文件，放在同一目录。运行 `python -m wafer_studio verify <manifest.json>`，将占位符替换为实际清单路径，例如 `python -m wafer_studio verify ".\bundle\manifest.json"`。内置核验无需原工作区。使用[独立审计脚本](scripts/audit/check_export.py)时还需提供原始输入。

| 文件 | 内容 |
| --- | --- |
| `wafer.gds` | 组装后的整片 GDS，保留源层级和图层，按实例旋转与平移，另含物理边界、可用区轮廓与可选标题 `TEXT`。 |
| `layout.wafer.json` | `schema_version: 1` 方案快照，按相对路径和哈希绑定源文件。 |
| `placements.csv` | 网格吸附后的中心、旋转步数、源路径与哈希、所属列号。 |
| `manifest.json` | 参数、源摘要、实例变换参数、`stats`、`coverage`、文件哈希与 `readback.column_spacing`。 |

`column_spacing` 报告列内相邻芯片中心步距（Y 向）、包围盒间隔和选层同 X 垂直净距。若 `same_x_clearance_um` 为 `null`，查看 `reason`。未选图层、选层几何为空或没有共同 X 区间时均可能无测量值，不能按零净距处理。

### 继续编辑与跨机恢复

备份 **`layout.wafer.json` 和对应的原始 `inputs/` 目录**，或关闭应用后备份整个工作区。快照不包含原始 GDS。将 `inputs/` 放到新工作区 `<target_dir>` 下，保持相对路径和内容不变，再运行以下命令，替换引号中的路径。

```powershell
python -m wafer_studio restore "<path>/layout.wafer.json" --workspace "<target_dir>"
```

恢复后核对来源，重新校验并预览。快照仅反映导出时的状态。

### 工程工具

- [端口直线补长](docs/port-extension.zh-CN.md) 可按显式声明的水平端口补长到目标列宽，生成单独的 GDS 并回读。
- [诊断扩展](docs/extensions/README.zh-CN.md) 提供 `snapshot_geometry` 和 `column_balance` 面板，以及管理静态注册模块的 CLI。

---

## v0.3.2 本版更新

- **复制与对齐**　复制时先寻找避开芯片、禁区及不适合的列框的位置。若需暂放到可用区外，先询问用户。重复对齐不同高度的芯片时保留堆叠位置。
- **画布与预览**　平移、缩放时减少重复绘制。确认未变动的参数时保留预览和撤销记录。
- **导出与安装**　Windows 短暂占用目录时，导出会在重新核对文件、草稿、输入和预览后有限次重试。安装版支持从原版 v0.3.1 原位升级。

查看完整[更新记录](CHANGELOG.md)。

---

## 完整文档索引

- **架构与技术参考**　[架构与代码地图](docs/architecture.zh-CN.md) · [平台约束、填充与面积](docs/platforms-and-fill.zh-CN.md) · [API、CLI 与恢复](docs/api-and-cli.zh-CN.md)
- **AI Agent 与扩展开发**　[Agent 协作总入口（`AGENTS.md`）](AGENTS.md) · [用外部 Agent 操作 HELIOS](docs/agents/README.zh-CN.md) · [多 Agent 与团队协作指南](docs/team.zh-CN.md) · [维护本地诊断模块](docs/extensions/README.zh-CN.md) · [GDS 端口直线补长](docs/port-extension.zh-CN.md)
- **示例、构建与贡献**　[14 款基础示例库](examples/README.md) · [MPW 硅光示例](examples/mpw/README.md) · [6 个展示器件](examples/showcase/README.md) · [源码构建与排错](docs/build-and-troubleshooting.zh-CN.md) · [重建 Windows 安装程序](installer/README.md) · [参与贡献](CONTRIBUTING.md)

---

## 适用边界与开源许可

HELIOS 专注解决 **已有 GDS 芯片的晶圆/曝光场排版、几何约束校验、可选掩膜线填充与整片 GDS 导出回读**。随附的 32 个 GDS 样例与 7 组平台预设均为合成教学参考。器件物理/光学仿真、工艺认证、CMP 建模与代工厂 DRC 签核需采用对应工艺规则并由专业工具独立完成。请始终将私有 GDS、工作区与凭据留在本机。

项目原创内容采用 [MIT 许可](LICENSE)。[v0.3.2 GitHub Release](https://github.com/philinks/HELIOS/releases/tag/v0.3.2) 随 `HELIOS.exe` 和 `setup.exe` 提供对应的第三方源码包 `third-party-sources.zip`，包含 KLayout 0.30.8（GPL-3.0-or-later）以及随程序编译的 214 个外部 Cargo 依赖的源码。各组件许可见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
