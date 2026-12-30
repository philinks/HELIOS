---
name: wafer-studio-dev
description: Add, validate, enable, disable and safely remove reviewed HELIOS diagnostic modules in a development copy.
---

# HELIOS module development · 晶圆排版模块开发

Start in a writable development copy. Read the [English developer walkthrough](../../docs/extensions/README.md) or [中文开发手册](../../docs/extensions/README.zh-CN.md) before editing. The supported module kind is a read-only diagnostic with version 1 JSON rows.

1. Run `python -B -m wafer_studio.extensions list` and `doctor`. Identify prerequisites and record the baseline on a legacy plan. 先查清单、依赖和旧方案基线。
2. Add a pure diagnostic, then review its static import and declaration in `wafer_studio/extensions/trusted.py`. Declare both labels, API major, and dependency IDs. 新文件、静态函数表及双语声明都需评审。
3. Run `register <id>`, `enable <id>`, `doctor`, and `run <id> --input <snapshot.json>`. Restart the service after code changes and exercise **Modules & Diagnostics** in the browser. 注册后启用，重新启动服务，测试实际面板。
4. In the development copy, test an incompatible declaration, a dependency failure, and a disabled module. Check the registry bytes after a failed change. 验证失败原样保留。
5. Disable dependents, remove their registrations, then disable and remove the module. Delete its source and static references together and restart. Restore reviewed files and repeat core regression tests. 先解除依赖，再停用、注销、移除源码并回归。
6. For strategies, modes such as Balanced Mix, checks and export changes, use the core source map. Verify placement counts by source path and hash. Preserve mandatory core checks and readback. 排片策略、强制校验和导出扩展按核心开发方式修改。

- [English walkthrough and code map](../../docs/extensions/README.md)
- [中文逐文件流程和代码地图](../../docs/extensions/README.zh-CN.md)
