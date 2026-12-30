# 维护本地诊断模块

[English](README.md) · [开发 Skill](../../skills/wafer-studio-dev/SKILL.md) · [贡献指南](../../CONTRIBUTING.md)

HELIOS 使用已有 GDS 芯片进行晶圆排版。诊断模块分析经过验证的排版几何，在 **扩展模块与诊断** 面板中显示双语结果。本地 CLI 可在可写的开发副本中维护诊断模块。

后端只读诊断放在 `wafer_studio/extensions/`。界面面板、按钮和叠加层的注册入口是 `web/js/extensions.js`。名称相近的 `wafer_studio/extend/` 是独立的 GDS 端口补长工具。

## 信任边界与兼容性

[静态函数表](../../wafer_studio/extensions/trusted.py) 明确允许执行的函数和经审阅的描述。[注册清单](../../wafer_studio/extensions/registry.json) 只保存 ID 和启用状态。静态导入的实现及其调用链需要同核心源码一样审阅，并拥有 Python 进程的权限。每次调用只提供允许的 JSON 字段的独立副本，包括晶圆参数、旋转后包围盒和安全标识。源路径、标签、列显示名、令牌、文件句柄和工作区对象均在接口之外。实现应只基于快照做计算，审查导入时尤其要检查副作用。

注册清单和快照主版本必须为 1。旧 `schema_version: 1` 方案可缺省平台、填充和样式，核心按通用平台、关闭填充和默认样式解释。CLI 先检查依赖和状态，再原子替换清单，失败保留原文件。刚注册的模块处于停用状态。启用前须先启用依赖。核心模块必须保持启用。停用前先停用已启用的依赖方，移除前先移除所有依赖方的注册。运行时按依赖顺序执行，每个函数运行一次，各自拿到独立快照，最终返回目标模块的结果。

GET `/api/modules` 提供发现。POST `/api/modules/run` 使用同源和会话令牌，提交模块 ID、方案及基准摘要。服务从真实源几何重新校验。工作台纯文本渲染结果，停用模块的按钮不可用。HTTP 只发现和调用符合条件的 ID。用 CLI 在开发副本中修改注册状态，修改 Python 源码后重启服务，再刷新浏览器重新发现。

## 坐标与 HTTP 调用

快照以晶圆中心为原点，向右为正 x，向上为正 y。每颗芯片的 `x, y` 是旋转后包围盒的中心，`w, h` 已按旋转后的朝向换算，单位均为 µm。`rot` 表示旋转了几个 90°，读取尺寸时无需再次交换宽高。空方案允许诊断，`chips` 为空时应返回合理的零值。诊断成功不代表满足导出条件。

启动本地服务，将下面的代码保存到开发副本的 `inspect_snapshot.py`。在另一个终端执行 `python -B inspect_snapshot.py 端口号`，使用启动时打印的实际端口。代码只查询已保存的方案。若要分析未保存的修改，可换入当前编辑的 `plan`，保留其原始 `base_sha256`。遇到 `STALE_PLAN` 请重新加载并核对差异。令牌只保留在内存中。

离线开发副本如果已有符合版本要求并装好依赖的 Python，可设置 `$py = 'python'` 代替下文中的虚拟环境路径，从源码根目录执行。注册表命令会重新序列化 JSON。回滚后应比较解析出的状态，要求字节一致时从事前备份恢复原文件。

```python
from http.client import HTTPConnection
import json, sys

port = int(sys.argv[1])
http = HTTPConnection("127.0.0.1", port, timeout=30)
http.request("GET", "/api/init")
state = json.load(http.getresponse())
payload = {k: state[k] for k in ("plan", "base_sha256")}
payload["id"] = "snapshot_geometry"
headers = {"Origin": f"http://127.0.0.1:{port}",
           "Content-Type": "application/json", "X-Wafer-Token": state["token"]}
http.request("POST", "/api/modules/run", json.dumps(payload), headers)
response = http.getresponse()
reply = json.load(response)
http.close()
if response.status != 200 or not reply["ok"]:
    raise SystemExit(reply.get("error", response.status))
print(reply["result"]["rows"])
```

## 在开发副本新增诊断

在项目根目录使用[隔离 Python 环境](../build-and-troubleshooting.zh-CN.md)，先查依赖，在私有位置保存一份基准清单。

```powershell
$py = '.\.venv\Scripts\python.exe'
& $py -B -m wafer_studio.extensions list
& $py -B -m wafer_studio.extensions doctor
```

1. 新建 `wafer_studio/extensions/occupied_columns.py`。

```python
from .diagnostics import row


def occupied_columns(snapshot):
    columns = {box["id"] for box in snapshot["col_boxes"]}
    occupied = {chip["col_id"] for chip in snapshot["chips"]} & columns
    return {"rows": [row("occupied_columns", "Occupied columns", "有芯片的列", len(occupied))]}
```

2. 在 `wafer_studio/extensions/trusted.py` 加入 `from .occupied_columns import occupied_columns`，再把下面的声明加进 `TRUSTED`。字符串 `entry` 供发现接口展示，实际执行使用静态函数引用。

```python
"occupied_columns": diagnostic(
    "wafer_studio.extensions.occupied_columns:occupied_columns", occupied_columns,
    "Occupied columns", "有芯片的列", requires=("snapshot_geometry",),
),
```

3. 通过 `register` 将 ID 写入 `registry.json`，再启用。模块声明和每行结果都有中英文，通用界面会自动渲染。给 `tests/extensions/` 增加已占用列、空列和停用调用的回归。把下方示例保存成 `snapshot.json` 后调用 CLI。

```json
{
  "schema_version": 1,
  "wafer": {"diameter_mm": 100, "edge_exclusion_mm": 3, "gap_um": 100},
  "chips": [{"id": "chip-1", "x": 0, "y": 0, "w": 1000, "h": 2000, "rot": 0, "col_id": "col-1"}],
  "col_boxes": [{"id": "col-1", "x0": -500, "y0": -1000, "x1": 500, "y1": 1000}],
  "stats": {"placed": 1}
}
```

```powershell
& $py -B -m wafer_studio.extensions register occupied_columns
& $py -B -m wafer_studio.extensions enable occupied_columns
& $py -B -m wafer_studio.extensions doctor
& $py -B -m wafer_studio.extensions run occupied_columns --input '.\snapshot.json'
```

4. 重启 `serve`，在启动网址打开工作台，排片后展开 **扩展模块与诊断**，点击 **运行**。对照实际列数，并切换语言核对模块名和结果。内置 `column_balance` 报告每列颗数、芯片包围盒的垂直占用跨度、仅在非空列之间比较的占用高度差，以及空列建议。列外芯片单独计数。列过多时返回有上限的部分明细和其余列数。

## 迁移、停用、移除和恢复

在开发副本中，把尚未注册的新声明改成 `api_version=2` 再执行 `register`，应得到 `MODULE_API_VERSION`，且清单字节保持一致。已注册的声明可通过 `doctor` 复现不兼容。修正源码后重启服务。同一接口内变更使用 `version` 标记，保留 `api_version=1`。将来迁移主版本时，需要用匹配的运行时同步迁移清单、声明和调用方再启用。

```powershell
& $py -B -m wafer_studio.extensions disable occupied_columns
& $py -B -m wafer_studio.extensions run occupied_columns --input '.\snapshot.json'
& $py -B -m wafer_studio.extensions remove occupied_columns
```

停用后的运行返回 `MODULE_DISABLED`。移除前刷新工作台核对按钮停用，移除后确认入口消失。然后删除相应实现文件、静态导入、表项以及仅验证该功能的测试，重启服务并回归。若要恢复，取同一版本中经过评审的源码及清单一起归位。异常中断留下锁目录时，确认编辑进程已经退出再清锁，先跑 `doctor` 再继续。

注册表操作输出一份 UTF-8 JSON，字段为 `ok,api_version,modules,result,error`。错误包含 `code,message,hint`。`MODULE_DEPENDENCY_MISSING`、`MODULE_DEPENDENCY_CYCLE`、`MODULE_DEPENDED_ON`、`MODULE_CORE_REQUIRED` 和 `REGISTRY_API_VERSION` 分别表示缺依赖、环、仍被依赖、核心保护及版本不符。函数返回 `{rows:[{key,labels:{en,zh},value,unit}]}`，键唯一、双语标签可打印、值为 JSON 标量、单位为文本或 null。结果上限为 512 行和 128 KiB，HTTP 另有限制。

## 核心代码地图与回归

| 工作 | 实际入口 | 验证要求 |
| --- | --- | --- |
| 新增排片策略 | [计划枚举及校验](../../wafer_studio/model.py)、[`arrange.seed_widths`、`arrange.solve_once`、`arrange.arrange`](../../wafer_studio/arrange.py)、[`Workspace.action`](../../wafer_studio/workspace.py) | 在核心与界面增加选择项。用真实源尺寸和当前平台约束复验候选，比较覆盖和不合规项。 |
| 排片模式 | [`Workspace.action`](../../wafer_studio/workspace.py)、[`arrange.arrange`](../../wafer_studio/arrange.py)、[作业 CLI](../agents/README.zh-CN.md) | 保持 `once` 和 `fill` 的原行为。均衡混排先覆盖不同源，再尽量均衡重复数量。按相对路径和哈希核对实排颗数、几何约束和出图源对应。模式仍是排片请求的选项。 |
| 强制检查 | [`Workspace.evaluate` 与 `Workspace.snapshot`](../../wafer_studio/workspace.py)、[`geometry.evaluate` 与 `Evaluation.require_valid`](../../wafer_studio/geometry.py) | 只能增加限制，始终保留既有几何、源身份、令牌及隐私校验。 |
| 预览、导出与回读 | [`Workspace.publish`](../../wafer_studio/workspace.py)、[`artifacts.build_gds`、`run_preview`、`write_export`、`verify_export`](../../wafer_studio/artifacts.py)、[`gds.inspect_gds`](../../wafer_studio/gds.py) | 保留暂存和全部回读门槛。新增衍生物只能在核验通过后追加，并纳入导出产物及清单。 |

```powershell
& $py -B -m unittest discover -s tests/extensions -v
& $py -B -m unittest discover -s tests/agent -v
& $py -B -m unittest discover -s tests/core -v
```

扩展增删前后都重开旧方案。在相同源与参数下核对归一化方案、统计、预览摘要以及导出的 GDS、方案和 CSV 哈希，逐批执行[产物核验](../agents/README.zh-CN.md)，记录实际差异。独立审阅和职责划分见[团队指南](../team.zh-CN.md)。
