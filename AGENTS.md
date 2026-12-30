# HELIOS agent guide · 晶圆排版协作入口

HELIOS places existing GDS dies on a wafer, checks the layout and exports wafer-level GDS for readback. Device design, optical simulation and process qualification are outside its scope.

HELIOS 将已有 GDS 芯片放置到晶圆上，检查排版并输出可回读的整片 GDS。器件设计、光学仿真和工艺认证超出项目范围。

- Work with layouts · 操作排版 [Skill](skills/wafer-studio/SKILL.md) · [English guide](docs/agents/README.md) · [中文指南](docs/agents/README.zh-CN.md)
- Develop diagnostics · 维护诊断模块 [Skill](skills/wafer-studio-dev/SKILL.md) · [English guide](docs/extensions/README.md) · [中文指南](docs/extensions/README.zh-CN.md)
- Contribute and coordinate · 开发与协同 [Contributing](CONTRIBUTING.md) · [Team](docs/team.md) · [团队指南](docs/team.zh-CN.md)

Use one writer per workspace, keep source GDS and credentials local, and verify each exported manifest. 每个工作区只指定一位写入者，器件源与凭据留在本机，逐次核验导出清单。
