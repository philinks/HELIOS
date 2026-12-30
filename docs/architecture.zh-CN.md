# 架构与代码地图

**[English](architecture.md)** · **[简体中文](architecture.zh-CN.md)**

HELIOS 在浏览器模式与可选的 Rust + Tauri v2 Windows 桌面壳之间共享同一套
本机 Python + KLayout 引擎与静态双语 Web 工作台。运行期通信仅限 `127.0.0.1`，
不依赖云端服务或外部 CDN。

## 1. 系统架构图

```mermaid
flowchart LR
    subgraph Desktop["桌面壳 (desktop/)"]
        Tauri["Tauri v2.13.1 宿主 (src/main.rs)"]
    end

    subgraph Web["静态工作台 (web/)"]
        UI["HTML / CSS / 原生 ES 模块"]
        Tree["左栏目录树"]
        Canvas["HiDPI Canvas + SVG 命中层"]
        Legend["完整交互图例"]
    end

    subgraph Engine["本机 Python 引擎 (wafer_studio/)"]
        Server["server.py (回环 HTTP + 令牌)"]
        WSMod["workspace.py (原子保存与锁)"]
        Model["model.py 与 platforms.py"]
        Sources["sources.py (哈希绑定 GDS 与轮廓)"]
        Arrange["arrange.py 与 geometry.py"]
        GDS["gds.py 与 artifacts.py (组装与回读)"]
        Fill["fill/ (生成、覆盖率与 GDS 净距)"]
        Ext["extensions/ 与 agent/"]
    end

    KLayout["klayout.db 0.30.8 (GPL-3.0-or-later)"]
    WS["隔离工作区 (inputs、plan.json、exports)"]

    Tauri -->|"拉起回环服务 + stdin 生命周期"| Server
    Tauri -->|"WebView2 http://127.0.0.1:<port>/"| UI
    UI -->|"同源 JSON + X-Wafer-Token"| Server
    Server --> WSMod
    WSMod --> Model
    WSMod --> Sources
    WSMod --> Arrange
    WSMod --> GDS
    GDS --> Fill
    WSMod --> Ext
    Sources --> KLayout
    GDS --> KLayout
    Fill --> KLayout
    WSMod --> WS
```

## 2. 模块地图

| 区域 | 文件 | 职责 |
| --- | --- | --- |
| CLI 与启动器 | `wafer_studio/__main__.py`、`install.cmd`、`start.cmd` | `serve`、`demo`、`verify`、`restore`，哈希锁定隔离安装与 Windows 启动脚本 |
| 方案与平台模型 | `wafer_studio/model.py`、`wafer_studio/platforms.py`、`wafer_studio/fill_config.py`、`wafer_studio/groups.py` | `schema_version: 1` 校验、POSIX 相对 `.gds` 键、SHA-256 绑定、7 组可编辑预设、填充配置规范化、`plan.styles` 与单颗覆写、刚性 `plan.groups` 变换 |
| GDS 读取 | `wafer_studio/sources.py` | 拒绝链接/重解析点、128 MiB 上限、GDSII 头与单顶层非空校验、哈希绑定读取、轮廓缓存（`MAX_CONTOUR_POINTS = 40_000`） |
| 排片与检查 | `wafer_studio/arrange.py`、`wafer_studio/geometry.py`、`wafer_studio/readback.py` | `family_center` / `wide_center`（`once` / `fill` / `balanced`）、动态公用 DBU 网格、禁区/街宽/测试通道/列框校验、面积账本、列内间隔回读与已有矩形框提示 |
| 端口直线补长 | `wafer_studio/extend/__main__.py` | 按显式声明的水平端口生成补长后的新 GDS（`--input`、`--output`、`--ports`、`--target-width-um`）并回读校验，供重新导入 |
| 组装与回读 | `wafer_studio/gds.py`、`wafer_studio/artifacts.py` | 空版图起步 GDS 组装、保留层级与图层、无冲突辅助轮廓层（示例为 `900/0` 与 `901/0`）、可选辅助抬头 `TEXT`、预览摘要、四件套导出与回读 |
| 工作区与 HTTP | `wafer_studio/workspace.py`、`wafer_studio/server.py` | 进程锁、原子保存、严格回环 Origin/Host 校验、`X-Wafer-Token` 会话保护、仅限本次导出下载 |
| 掩膜线填充 | `wafer_studio/fill/{engine,patterns,validate,clearance}.py` | 分块生成水平/垂直/+45°/交错断线填充、碎块过滤、覆盖率统计及写盘 GDS 完整边净距核验 |
| 扩展与自动化 | `wafer_studio/extensions/`、`wafer_studio/agent/` | 源码静态信任表注册模块（`snapshot_geometry`、`column_balance`）及回环调用器 |
| Web 工作台 | `web/index.html`、`web/css/studio.css`、`web/js/*.js`、`web/brand/*.svg` | 零依赖 ES 模块界面、无字体纯路径 HELIOS 品牌 SVG、组合与间隔控制（`groups.js`、`features.js`）、20 色无撞色自动调色板、可展开完整图例、动态 EN ↔ ZH-CN 重译、前端扩展槽位 |
| 桌面壳 | `desktop/src/main.rs`、`desktop/Cargo.toml`、`desktop/Cargo.lock`、`scripts/build-desktop.ps1` | Tauri `2.13.1` / `tauri-build 2.8.1` 宿主，绑定 Python `stdin` 生命周期，WebView2 配置固定在 `<workspace>/.webview` |
| 示例与审计 | `examples/`、`scripts/audit/`、`tests/` | 14 款参数化原创教学 GDS、`catalog.json`、核心/UI/填充/扩展/智能体测试与独立回读脚本 |

## 3. 调用链与一致性原则

- **请求链**：`server.Handler` → `Workspace.action` → `validate_plan` /
  `freeze_devices` / `bound_sources` / `geometry.evaluate`。
- **预览与导出链**：`artifacts.build_gds` → `gds.assemble` → 可选
  `fill.process` → `gds.inspect_gds` → 可选 `fill.inspect_gds`。导出在暂存目录
  生成 `wafer.gds`、`layout.wafer.json`、`placements.csv`、`manifest.json`，
  经 `verify_export` 通过后原子提交。
- **填充净距**：用户目标按输出 DBU 向上取整。正净距首次生成额外加 `+3 DBU`，
  若填充与原图的净距不足，可从未填充原图按 `+6`、`+12 DBU` 的额外生成裕量
  依次重生。按写盘 GDS 的完整边对照取整后的目标验收。零净距允许边界接触，
  禁止正面积侵入。核验不合格的候选不交付。
- **坐标系与公用网格**：中心 `(0, 0)`，**X 向右、Y 向上**，单位 `µm`（界面显示
  反转 Y）。圆弧安全半径 `R_um = (diameter_mm / 2 - edge_exclusion_mm) * 1000`。
  优先 `0.001 µm` DBU，必要时取各源可整除的更细公用网格（已测 `0.0005 µm`）；
  平移就近吸附到输出格点（中心最多偏移半个 DBU），同时记录标称与实际中心。
- **辅助轮廓层**在无冲突图层上分别标示物理边界和可排区域。圆片沿用 2048 个顶点，带平边时用长圆弧与底部弦线闭合。单曝光场的可排轮廓为居中的矩形。检查同时覆盖实体、街道、通道和列框。
- **左栏目录树**：保留真实 POSIX 相对子目录（`SiN/`、`SiO2/`、`SOI/`、`InP/`、
  `Lithium-Niobate/`、`Hybrid/`）；不同路径下同名或同哈希文件独立建卡。
- **无损源图**：保留层级、图层与原始朝向，不隐式镜像；颜色与标签仅保存在
  JSON 与界面中。

## 4. 工作台的状态与交付

- `web/js/theme.js` 与 `wafer_studio/ui_preferences.py` 管理当前用户的主题。桌面启动页和工作台首屏读取同一偏好。切换主题不会改动排片坐标或导出内容。
- `web/js/shortcuts.js` 处理焦点、输入法组合状态、对话框和手势。目录筛选只改变可见条目。批量操作按当前可见选择确定器件，并核对原始路径和文件摘要。
- `wafer_studio/workspace.py` 在工作区锁内核对草案版本。前端只接受仍适用于当前编辑的异步结果，避免迟到的响应覆盖新布局。
- `wafer_studio/example_history.py` 记录旧版公开样例的身份。打开旧方案时，相同文件名不足以确认是同一器件。
- `wafer_studio/spacing.py` 处理选层净距。服务在取件时重新核验四件套及输入，再交付所请求文件的快照。桌面操作由 `desktop/windows.py` 处理。

另见：[平台约束、填充与面积](platforms-and-fill.zh-CN.md) ·
[API 与 CLI 参考](api-and-cli.zh-CN.md) ·
[编译、计时与排错](build-and-troubleshooting.zh-CN.md) ·
[多 Agent 协作指南](team.zh-CN.md) ·
[智能体操作指南](agents/README.zh-CN.md) ·
[诊断模块开发手册](extensions/README.zh-CN.md)
