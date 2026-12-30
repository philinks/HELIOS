# 多 Agent 与团队协作指南

**[English](team.md)** · **[简体中文](team.zh-CN.md)**

> **软件定位：** HELIOS 是**晶圆排版与芯片放置工具**——输入已有器件
> GDS，配置晶圆及排版约束，完成放置、检查、可选填充、整片 GDS 导出与回读。
> **器件设计、光学仿真与工艺认证不在其范围之内**；内置生成器仅用于制作排版
> 教学样例。
>
> **可选工作方式：** 单人用户**无需任何 AI** 即可完全独立使用 HELIOS。
> 本文介绍外部 Agent 围绕本项目协作的可选方式；HELIOS **不内置**
> Team 调度器、**不内置** MCP 服务，也**不绑定**任何模型供应商。

## 1. 角色分工、写区与依赖

| 角色 | 核心职责 | 允许写区 | 并行/串行 |
| --- | --- | --- | --- |
| 协调者 | 冻结输入 GDS 哈希、晶圆/平台约束与验收标准；处理冲突；指定唯一出口写入者 | 共享任务书与验收记录 | 串行起点 → 最终放行 |
| 策略执行 A | 在**独立工作区**运行 `family_center` 候选排片 | 仅限隔离目录 `ws-family/` | 与执行 B 并行 |
| 策略执行 B | 在**独立工作区**运行 `wide_center` 候选排片 | 仅限隔离目录 `ws-wide/` | 与执行 A 并行 |
| 复核者 | 按同一口径对比合规性、覆盖率、已用/剩余面积及未排项 | 对候选结果只读，输出对比报告 | 等待 A、B 后串行 |
| 唯一写入者 | 在**正式工作区**应用胜出方案、重新预览并导出整片产物 | 仅限 `ws-release/` | 复核选定后串行 |
| 回读与几何验证 | 运行内置 `verify` 并配合独立的外部几何核查工具 | 对导出包只读 | 导出后串行 |
| 人工签核 | 审看版图、指标与局限说明后最终确认 | 签核记录 | 最终关口 |

**基本原则：** 严禁两个 Agent 同时写入同一工作区或同一源码目录；并行试算
使用隔离工作区，正式导出保持**唯一写入者**。

## 2. 隐私与凭证边界

- 禁止将本机绝对路径、主机名、用户名或会话令牌写入共享提示词、日志、截图
  或仓库文件。
- 未经明确授权，不得将私有 GDS、代工 PDK 规则或内部词表提交至第三方云端
  模型。
- `X-Wafer-Token` 仅限本机回环内存（`http://127.0.0.1:<port>/`），严禁打印
  或记录。
- 外部 Agent 只能调用已文档化的 CLI 命令和受限回环调用器
  （`python -m wafer_studio.agent`，禁止重定向）。

## 3. 实例一：已有 GDS 到整片输出的协作排版

### 第 1 步：协调者冻结输入清单与约束

整理已有单顶层 `.gds` 文件，记录 POSIX 相对路径与 SHA-256，冻结：

- 晶圆参数：`diameter_mm`、`edge_exclusion_mm`、`gap_um`
- 可选平台预设、禁区与测试通道（`generic` / `sin` / `sio2` / `soi` / `inp` / `ln` / `hybrid`）
- 可选线填充参数（`plan.fill.*`）与颜色标签元数据（`plan.styles`）
- 排片模式（`once`、`fill` 或 `balanced`，区别于 `plan.fill.enabled`）及对比口径

### 第 2 步：双工作区并行试两种策略（各开两个终端）

启动前先把**同一套已冻结的输入 GDS 目录树**分别原样复制到 `<ws-family>` 与
`<ws-wide>`，并通过 `GET /api/init` 或 `POST /api/rescan_inputs` 确认两侧
`raw_source` 与 `source_sha256` 完全一致。

`python -m wafer_studio serve` 会占用前台终端。请先在一个终端启动服务，再在
**另一个终端**执行 `wafer_studio.agent` 请求：

```powershell
# 终端 A1（保持运行）：
.\.venv\Scripts\python.exe -I -B -m wafer_studio serve --workspace "<ws-family>" --no-browser
# 终端 A2（待 A1 输出 http://127.0.0.1:<portA>/ 后执行）：
.\.venv\Scripts\python.exe -I -B -m wafer_studio.agent --url "http://127.0.0.1:<portA>/" --request "<job-family.json>"

# 终端 B1（保持运行）：
.\.venv\Scripts\python.exe -I -B -m wafer_studio serve --workspace "<ws-wide>" --no-browser
# 终端 B2（待 B1 输出 http://127.0.0.1:<portB>/ 后执行）：
.\.venv\Scripts\python.exe -I -B -m wafer_studio.agent --url "http://127.0.0.1:<portB>/" --request "<job-wide.json>"
```

`job-family.json` 示例（策略执行 B 改为 `"wide_center"`）：

```json
{
  "api_version": 1,
  "action": "arrange",
  "profile": "soi",
  "strategy": "family_center",
  "mode": "fill"
}
```

双方各自返回完整候选 `plan`、`base_sha256`、`issues` 与 `stats`。

### 第 3 步：复核者同口径对比

| 对比项 | `family_center` | `wide_center` | 说明 |
| --- | --- | --- | --- |
| 源哈希是否与冻结清单一致 | `[是/否]` | `[是/否]` | 必须逐项一致 |
| 阻塞问题（越界 / 重叠 / 净距 / 平台） | `[数量]` | `[数量]` | 导出要求全部为 `0` |
| 已放 / 未放颗数（`placed` / `unplaced`） | `[p / u]` | `[p / u]` | 注明未排原因 |
| 安全区 / 已用 / 剩余面积 | `[mm²]` | `[mm²]` | 异常布局必须为 `null` |
| 包围盒利用率（`U / S`） | `[%]` | `[%]` | 勿混同线填充覆盖率 |
| 填充覆盖率（原图 / 填充 / 合计） | `[% 或 N/A]` | `[% 或 N/A]` | 仅在执行覆盖率测算时报告 |

### 第 4 步：唯一写入者重新预览并导出

仅由唯一写入者在 `<ws-release>` 中载入胜出方案与最新 `base_sha256`，先执行
**预览**取得新的 `preview_sha256`，再导出 `wafer.gds`、`layout.wafer.json`、
`placements.csv` 与 `manifest.json`。

### 第 5 步：回读校验、独立外部几何核查与人工签核

```powershell
# 项目内置清单/产物回读命令（使用软件自带校验器）：
.\.venv\Scripts\python.exe -I -B -m wafer_studio verify "<ws-release>\exports\<export_id>\manifest.json"
```

注意：**不要**将 `wafer_studio verify` 等同于独立的第三方几何验证，它是软件
自身的回读校验命令。独立几何核查应使用**另外编写的外部脚本或独立 EDA 工具**
（例如直接用 KLayout 读取 `wafer.gds`、`placements.csv` 与源 GDS，核对顶层、
包围盒、最小净距、安全圆角点以及逆变换后逐层 XOR，不调用 HELIOS 排片
代码）。

### 过期摘要、冲突与失败返工处理

| 异常情形 | 错误码 / 状态 | 处理方式 |
| --- | --- | --- |
| 草案版本落后 | `STALE_PLAN`（`409`） | 拉取最新 `base_sha256` 后重做合并 |
| 预览后改动参数/源/样式 | `STALE_PREVIEW`（`409`） | 重新执行 `preview` 获取新 `preview_sha256` 后再导出 |
| 磁盘源 GDS 变更 | `SOURCE_CHANGED`（`409`） | 立即停导出；确认恢复原文件或重冻结清单 |
| 阻塞性约束冲突 | `422`（`ROTATION_FORBIDDEN`、`KEEPOUT`、`ACCESS_BLOCKED`、`FILL_INVALID`、`LAYER_CONFLICT` 等） | 退回唯一写入者修复 → 重检 → 重预览 → 重回读 |
| 回读不一致 | `READBACK_MISMATCH` | 作废本次产物并上报协调者 |

## 4. 实例二：二次开发与扩展协作

1. **开发角色（代码写入者）**：仅修改指派写区（例如 `wafer_studio/extensions/`
   及配套测试），遵守 `api_version: 1` 静态注册边界，不绕过核心校验、隐私、
   导出与回读关口。
2. **测试角色**：运行 `tests/extensions/` 与 `tests/core/` 及负例（重名、缺
   依赖、依赖环、不兼容 `api_version`、停用模块调用、重开旧版
   `schema_version: 1` 方案）。
3. **全新会话盲测（Clean-room）**：拉起没有任何历史上下文的新会话，仅提供
   公开仓库副本与公开文档，验证外部开发者/Agent 能否独立阅读、扩展、运行、
   触发故障并恢复。
4. **回滚核验**：停用并移除新增源码与注册项，运行
   `python -m wafer_studio.extensions doctor`，重开旧方案并确认不相关输出不变。

## 5. 可复制模板

### 角色分工提示词

```text
角色：<策略执行 A | 复核者 | 唯一写入者 | 验证角色 | 开发角色>
项目定位：HELIOS 是晶圆排版与芯片放置工具（非器件设计或光学仿真）。
允许写区：<单个隔离目录或指定模块路径>
禁止事项：不触碰其他工作区，不修改源 GDS，不记录令牌，不写入本机绝对路径。
冻结输入：<相对路径 + SHA-256 + 晶圆/平台/填充参数>
交付格式：按下方交接模板输出 JSON/Markdown；遇阻立即上报，不猜测坐标或摘要。
```

### 任务书

```markdown
## 任务书：<简短标题>
- 目标：<一句话说明>
- 输入清单：<相对 .gds 路径 + sha256>
- 约束：diameter=<mm>, edge_exclusion=<mm>, gap=<um>, profile=<id>, mode=<once|fill>, fill=<on|off>
- 允许写区：`<相对目录>`
- 验收标准：阻塞问题全部为 `0`、绑定最新 `preview_sha256`、`verify` 退出码 `0`、附独立几何核查结果。
```

### 交接模板

```markdown
## 交接：<发送角色> -> <接收角色>
- 工作区标识：`<无本机绝对路径>`
- 版本：`schema_version=1`，`api_version=1`
- `base_sha256` / `preview_sha256`：`<哈希>` / `<哈希或 none>`
- 产物：`<wafer.gds, layout.wafer.json, placements.csv, manifest.json>`
- 指标：已放=`<n>`, 未放=`<n>`, 安全区=`<mm2>`, 已用=`<mm2|null>`, 剩余=`<mm2|null>`, bbox利用率=`<%|null>`, 填充合计=`<%|N/A>`
- 已知问题 / 未测项：`<列表>`
```

另见：[架构与代码地图](architecture.zh-CN.md) ·
[API 与 CLI 参考](api-and-cli.zh-CN.md) ·
[智能体操作指南](agents/README.zh-CN.md) ·
[诊断模块开发手册](extensions/README.zh-CN.md) ·
[参与贡献](../CONTRIBUTING.md)
