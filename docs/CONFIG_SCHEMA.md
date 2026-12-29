# seria JSON 配置规范（`.seria.json`）

`seria` 支持**手写精简配置（Partial Overlay）**与**完整工作区快照**两种 JSON 形态，均可通过拖拽、顶部 **加载配置**、`Ctrl+Shift+L` 一键重载、启动参数 `seria --config <path>` 或 API/MCP（`seria_load_config`）导入。

JSON Schema 位于 [schemas/seria-config.schema.json](../schemas/seria-config.schema.json)，完整示例见 [examples/configs/foc_motor.seria.json](../examples/configs/foc_motor.seria.json) 与 [examples/configs/pid_gimbal.seria.json](../examples/configs/pid_gimbal.seria.json)。

## 核心字段

| 字段 | 说明 |
| --- | --- |
| `profileName` | 配置文件标题（未指定 `tabs` 时用作标签页名称） |
| `sourceKind` / `protocol` / `baudRate` / `networkEndpoint` | 链路与协议预设 |
| `channels[]` | 简写通道表：`{ "index": 0, "alias": "Iq_ref", "unit": "A" }` |
| `debugButtons[]` | 分组按键台（兼容旧 `quickCommands[]`），支持 `kind`: `trigger` / `toggle` / `momentary` / `macro`，以及 `group`、`color`、`hotkey`、`confirm`、`autoSplitSegment`、`steps[]` |
| `customSliders[]` | Text / 类型化 HEX 滑块（支持 CRC 校验与实时/松手发包） |
| `parameterPresets[]` | 一键批量应用并下发多个滑块值（可选 `autoSplitSegment`） |
| `layout[]` / `widgets` / `tabs[]` | **24 列 × 20 行**单屏自适应网格；若精简配置省略 `layout`，导入时自动生成无滚动的 `scope_1 (16×20) + controls (8×12) + segments (8×8)` |

## Agent / CLI 排布可视化预览

在导入或交付 `.seria.json` 前，可运行无头预览工具检测溢出、重叠、过小、按键拥挤与缺控件问题：

```bash
# 无桌面依赖核心 CLI（输出诊断 JSON + ASCII 网格 + SVG）
cargo run -p seria_core --bin seria_preview -- examples/configs/foc_motor.seria.json \
  --out /tmp/foc_preview.svg --width 1440 --height 900 --theme light

# 桌面端二进制同款参数
seria --preview-config examples/configs/foc_motor.seria.json --out /tmp/foc_preview.svg
```

MCP 工具 `seria_preview_config_layout` 支持**离线直接调用**（无需启动桌面窗口），返回 `fitsSingleScreen`、`overflowPx`、`issues[]`、`asciiGrid` 与可选 `svg` / `outSvgPath`。
