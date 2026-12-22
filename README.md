# seria

面向控制系统、电机驱动、陀螺仪 IMU、云台与底盘调试的高性能跨平台串口与网络遥测工作台（Tauri v2 + Rust + React + uPlot），主要支持 **Windows 11** 与 **Linux**。

## 界面预览

![seria 深色主工作台：双示波器、实时控制指标、ANSI 终端与后台无损录制](docs/screenshots/workbench-dark.png)

| 频谱分析与 3D 姿态（`UDP` 监听 · 深色主题） | 滑块调参与二进制指令（`COM4` · 浅色主题） |
| --- | --- |
| ![实时 FFT 频谱与 3D 姿态指示](docs/screenshots/analysis-dark.png) | ![浅色主题下的自定义 Text/HEX 滑块与终端](docs/screenshots/controls-light.png) |

## 核心特性

- **多数据源接入**：硬件串口（`USB-CDC / TTL / RS485`）、`UDP 监听`、`TCP 服务端`、`TCP 客户端` 以及内置 1kHz 仿真源（`MOCK://demo-6ch-1khz`、`MOCK://imu-6ch-1khz`）。
- **多协议流式解析（Rust 侧）**：
  - `JustFloat`：VOFA+ 小端 `f32` 二进制流（尾帧 `00 00 80 7F`）
  - `FireWater`：逗号 / 空格 / Tab 分隔文本行（支持 `prefix: v0, v1`）
  - `Regex KV`：自定义正则严格提取任意日志文本中的数值
  - `Custom Struct`：自定义帧头 + `u8/i8/u16/i16/u32/i32/f32`（LE/BE）+ 缩放系数 + `SUM8/XOR8/CRC8/CRC16-Modbus/CRC16-CCITT/CRC32`
  - `RawData`：纯文本 / HEX 终端模式（不做波形解析）
- **24 列细粒度吸附画布**：全控件可选（示波器、实时指标、FFT 频谱、3D 姿态、指令与滑块发送台、Text/HEX 终端），支持深浅色主题、拖拽移动、缩放吸附与 `.seria.json` 工程导入导出。
- **125Hz 高刷与零抖动示波器**：262,144 点环形缓冲 + 保序 Min-Max 包络抽样、固定相对时间窗口（`1s / 2s / 5s / 10s / 30s`）与连续滚轮 X 轴缩放（`0.05s–240s`）、左键拖拽历史回溯、`Shift+滚轮` / 左侧 Y 轴缩放、单窗口 **画面冻结（Viewport Freeze）** 与「回到实时」、**叠加 / 分栏（Stacked Lanes）**、**Y1 / Y2 双轴**、`Auto Y / Lock Y`、全样本边沿触发、多通道 `A/B` 双游标测量（`Δt / Hz / Δy / RMS / Vpp`）、`Alt+点击` 单通道独奏与虚拟派生通道（`A-B`、`d/dt`、三轴模长）。
- **参数滑块与指令发送台**：支持 Text 与类型化二进制 HEX 模板（如 `AA 55 01 {{val:f32_le}}` + 自动 `CRC` 校验）、拖拽实时发包（30Hz 节流）或松手发送、点击数值直接输入与 `−/+` 微调步进、2D 摇杆以及后端托管定时循环发包。
- **后台无损流式录制（`.mcap` + 完整 `.csv`）**：不阻塞高速采集线程，自动记录到 `~/SeriaSessions/`（`recording.mcap` + `meta.json`），支持录制中快捷键打标（`Tag`）、丢帧与采样抖动统计，并支持一键导出完整无损 `.csv`。
- **完整硬件串口配置与热插拔重连**：支持自定义任意波特率、数据位（`7/8`）、校验位（`None/Even/Odd`）、停止位（`1/2`）与流控（`RTS/CTS` / `XON/XOFF`），基于 `(VID, PID, SN)` 自动重连跳变端口，按端口记忆 `DTR / RTS` 电平与一键 `E-STOP` 联动急停（同时中止定时循环发包）。
- **通道可选物理单位、FFT、3D 姿态与控制统计**：支持 `CH0..CH15` 可选别名与物理单位、单键重置 `RMSE / MAE / Max |e| / IAE / ITAE / %OS / tr / ts / ess` 与快照对比、实时 FFT 频谱峰值标注、3D 姿态指示（欧拉角/四元数 + 一键 **置零 Tare**）以及支持智能滚底与导出的 Text/ANSI/HEX 终端。

## 快速接入（Python UDP / TCP 示例）

将左上角数据源切换为 `UDP 监听`（默认 `127.0.0.1:9000`）并点击 **监听**，外部软件可直接推流：

```python
import math, socket, struct, time

sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
TAIL = b"\x00\x00\x80\x7f"
t = 0.0
while True:
    pkt = struct.pack("<2f", math.sin(t), math.cos(t)) + TAIL
    sock.sendto(pkt, ("127.0.0.1", 9000))
    t += 0.01
    time.sleep(0.001)
```

## 常用快捷键

- `Ctrl+K` / `Cmd+K`：打开全局命令面板
- `Ctrl+R` / `Cmd+R`：开始 / 停止后台无损录制（`.mcap`）
- `M`：录制过程中添加现场事件标记（Marker Tag）
- `Space`：暂停 / 恢复示波器与数据流刷新
- 示波器滚轮：连续缩放 X 轴时间窗（`0.05s–240s`）；`Shift+滚轮` 或在左侧 Y 轴区域滚轮：缩放 Y 轴
- 示波器左键拖拽：回溯历史波形并进入局部冻结；双击画布或点击「回到实时」恢复实时窗口
- `Alt+点击` 图例通道：单通道独奏显示

## Agent / MCP 实时调试接入

`seria` 内置轻量级本机回环 Bridge（`127.0.0.1:17420` + 随机 Bearer Token）与单二进制 MCP stdio 入口（`seria --mcp`），使外部 AI Agent 无需抢占硬件串口即可协同调试：

```json
{
  "mcpServers": {
    "seria": {
      "command": "seria",
      "args": ["--mcp"]
    }
  }
}
```

- **采集与原始观测工具**：`seria_get_status`、`seria_get_logs`、`seria_get_raw_window`（未降采样原始采样窗口）、`seria_get_raw_hex`（原始 RX 字节流）、`seria_dump_snapshot`（导出 `.csv`/`.mcap`/`.bin` 供 Python/分析应用全量处理）、`seria_list_sessions`（支持离线扫描 `~/SeriaSessions`）、`seria_record_capture`（支持 `start` / `stop` / `marker` / `capture_for`）。
- **白名单受控下发**：`seria_set_slider` / `seria_run_command` 仅允许调用用户在工作台配置的白名单滑块与快捷指令，默认只读禁止发送，支持「人工弹窗确认」与单步比例/冷却护栏，触发 `E-STOP` 立即熔断上锁。

## 开发与打包

### Linux（openSUSE Tumbleweed 示例）

```bash
sudo zypper install webkitgtk3-devel gtk3-devel libsoup-devel libopenssl-devel librsvg-devel libayatana-appindicator3-devel systemd-devel
sudo usermod -aG dialout $USER  # 访问物理串口需重新登录生效

pnpm install
pnpm tauri:dev                  # Wayland 异常可用 pnpm tauri:dev:wayland
pnpm tauri build
```

### Windows

安装 Rust 工具链、WebView2 与 Visual Studio Build Tools 后：

```bash
pnpm install
pnpm tauri build
```

## 许可证

本项目采用 [MITNC-1.0（MIT + NO CLAUDE）](LICENSE) 许可协议（`LicenseRef-MITNC-1.0`）。
