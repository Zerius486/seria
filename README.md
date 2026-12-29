# seria

面向控制系统、电机驱动、陀螺仪 IMU、云台与底盘调试的高性能跨平台串口与网络遥测工作台（Tauri v2 + Rust + React 19 + uPlot），主要支持 **Windows 11** 与 **Linux**。

`seria` 专注于**高速采集、实时可视化、调参下发、无损录制与开放数据分发**，不绑定特定分析框架；任何外部工作站（Python / NumPy / MATLAB / PlotJuggler / Foxglove Studio / 自研分析后端 / AI Agent）均可通过标准接口零锁定接入。

## 界面预览（Light Theme）

![seria 主工作台：单屏 20 行自适应布局、示波器分段虚线、分组按键调试台与独立数据分段控件](docs/screenshots/workbench-light.png)

| XY 相平面与数值仪表盘（FOC 矢量电流与 16-bit 状态灯） | 频谱分析与 3D 姿态（`UDP` 监听） | 滑块调参与二进制指令（`COM4`） |
| --- | --- | --- |
| ![XY 相平面轨迹、数值火花线卡片与 16-bit 状态位域灯](docs/screenshots/xy-gauge-light.png) | ![实时 FFT 频谱与 3D 姿态指示](docs/screenshots/analysis-light.png) | ![自定义 Text/HEX 滑块与串口终端](docs/screenshots/controls-light.png) |

## 核心特性

- **多数据源接入**：硬件串口（`USB-CDC / TTL / RS485`）、`UDP 监听`、`TCP 服务端`、`TCP 客户端` 以及内置 1 kHz 仿真源（`MOCK://demo-6ch-1khz`、`MOCK://imu-6ch-1khz`）。
- **多协议流式解析（Rust `seria_core`）**：
  - `JustFloat`：VOFA+ 小端 `f32` 二进制流（尾帧 `00 00 80 7F`）
  - `FireWater`：逗号 / 空格 / Tab 分隔文本行（支持 `prefix: v0, v1` 与 CSV 表头自动提取通道名）
  - `Regex KV`：自定义正则严格提取任意日志文本中的数值，并自动同步命名通道
  - `Custom Struct`：自定义帧头 + `u8/i8/u16/i16/u32/i32/f32`（LE/BE）+ 缩放系数 + `SUM8/XOR8/CRC8/CRC16-Modbus/CRC16-CCITT/CRC32`
  - `RawData`：纯文本 / HEX 终端模式（不做波形解析）
- **72 通道与自动命名**：支持最多 **64 路原始通道 + 8 路虚拟派生通道**（`A-B`、`d/dt`、三轴模长）懒分配；支持从 `Custom Struct`、`FireWater` 表头及 `Regex KV` 捕获组自动更新通道名称与可选物理单位。
- **多标签工作区与 24×20 单屏自适应画布**：默认主工作台采用无滚动单屏三区布局（示波器 + 按键/滑块调试台 + 独立数据分段控件），在 `<= 20` 行时自动按视口高度缩放行高；支持多工作区标签页（`TabBar`）与多实例控件（多示波器、多 XY 相平面、多数值仪表盘、数据分段、实时指标、FFT 频谱、3D 姿态、终端），深浅色主题与中英双语（`zh-CN` / `en-US`）。
- **独立数据分段控件（`SegmentWidget`）**：支持「连续切分（`S`）」与「门控起止」双模式、在 `A/B` 游标区间一键存为片段、画布垂直虚线与段名叠加、点击聚焦、屏蔽空跑段（`Exclude`）、合并边界与 `/seria/segments` MCAP 持久化及回放还原。
- **JSON 驱动配置、按键化调试台与排布预览**：支持手写精简 `.seria.json`（见 [docs/CONFIG_SCHEMA.md](docs/CONFIG_SCHEMA.md) 与 [schemas/seria-config.schema.json](schemas/seria-config.schema.json)）、拖拽预览、一键重载（`Ctrl+Shift+L`）及 `seria --config <path>`；调试台支持分组网格按键、`trigger`/`toggle`/`momentary`/`macro`、快捷键（`Alt+1..9`）、危险二次确认、参数预设与 `autoSplitSegment` 自动分段激励。附无头 CLI `seria_preview` 与离线 MCP 工具 `seria_preview_config_layout`，为人类与 Agent 提供 ASCII/SVG 排布诊断与防溢出反馈。
- **Rust 原生高速多格式导出**：内置统一导出弹窗与 `seria_export_data` API，支持 **无损 `.csv`**、**标准 `.mcap`** 与 **NumPy `.npy` v1.0 目录包**（`timestamps.npy` + `channels.npy` + `segment_ids.npy` + `meta.json`），支持单文件含分段列、按分段拆目录（跳过屏蔽段、可选每段 `0.0s` 归零）与单段导出。
- **125 Hz 高刷示波器与专业控件**：
  - **示波器**：262,144 点环形缓冲 + 保序 Min-Max 包络抽样、滚轮 X 轴缩放（`0.05s–240s`）、左键拖拽历史回溯与局部冻结、`Shift+滚轮` Y 轴缩放、叠加 / 分栏（Stacked Lanes）、`Y1/Y2` 双轴、边沿触发、多通道 `A/B` 双游标（`Δt / Hz / Δy / RMS / Vpp`）与 `Alt+点击` 独奏。
  - **XY 相平面**：实时轨迹余辉渐变、1:1 等比锁定、量程锁定与极坐标读数（适合 FOC $I_\alpha\text{-}I_\beta$、LiDAR 与双自由度轨迹）。
  - **数值仪表盘与状态灯**：可配置高/低告警与危险阈值、实时火花线（Sparkline）及 16-bit 位域状态 LED 指示灯。
  - **离线回放**：支持拖拽或通过系统原生对话框打开 `.mcap` / `.csv` 会话进行倍速回放与时间轴定位。
- **参数滑块与安全联锁**：支持 Text 与类型化二进制 HEX 模板（如 `AA 55 01 {{val:f32_le}}` + 自动 `CRC` 校验）、拖拽实时发包（30 Hz 节流）或松手发送、2D 摇杆及后端托管定时循环；一键 `E-STOP` 原子中止全部定时发送并锁定白名单控制。
- **后台无损录制（Session v1）**：单线程 Zstd `.mcap` + `meta.json`（含 `/seria/telemetry`、`/seria/markers`、`/seria/tx`、`/seria/logs`），录制开始即写入清单、结束更新完成状态，并支持两遍式 $\mathcal{O}(1)$ 内存无损导出 `.csv`。
- **完整硬件串口控制与热插拔重连**：任意波特率、`7/8` 数据位、`None/Even/Odd` 校验、`1/2` 停止位、`RTS/CTS` 或 `XON/XOFF` 流控、基于 `(VID, PID, SN)` 自动重连与按端口记忆 `DTR/RTS` 电平。

## 外部数据分析接口（Zero Lock-in）

详见 [docs/DATA_INTERFACE.md](docs/DATA_INTERFACE.md)，`seria` 提供三类标准出口：

1. **离线会话归档（Session v1）**：`~/SeriaSessions/<timestamp>_<label>/` 下的 `meta.json` + `recording.mcap` + 无损流式 `.csv`，可直接导入 Foxglove Studio、PlotJuggler、Python `mcap` 与 MATLAB。
2. **本机 UDP 镜像（Local UDP Mirror）**：旁路非阻塞转发到 `127.0.0.1:<port>`（默认 `19000`），支持 `just_float`（`f32[]` LE + `00 00 80 7F`）与 `raw` 模式。
3. **本机外部 API、实时流与 MCP**：回环 `127.0.0.1:17420`（自动端口顺延 + CSPRNG Bearer Token + `Host`/`Origin` DNS-Rebinding 防护 + 多实例发现文件）：
   - `GET /api/v1/status`
   - `GET /api/v1/stream?format=ndjson|f32&channels=...`（`f32` 模式采用 `SER1` 小端二进制块头）
   - `POST /rpc`（含 `sinceSeq` 无缝增量拉取 `seria_get_raw_window` 及白名单受控下发）
   - 单二进制 MCP stdio 入口：`seria --mcp`

设置弹窗内内置可一键复制的 Python（NDJSON / NumPy `f32` / UDP Mirror）、MATLAB 与 MCP 配置片段；顶部连接状态胶囊也提供 Python / STM32 C / Arduino 上行发送示例。

## 快速接入（Python UDP 上行推流示例）

将左上角数据源切换为 `UDP 监听`（默认 `127.0.0.1:9000`）并点击 **监听**，外部软件即可直接推流：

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
- `S`：立即切分并开启新数据分段（连续切分模式）
- `Ctrl+Shift+L`：一键重载上次加载的 `.seria.json` 配置
- `Ctrl+R` / `Cmd+R`：开始 / 停止后台无损录制（`.mcap`）
- `M`：录制过程中添加现场事件标记（Marker Tag）
- `Space`：暂停 / 恢复示波器与数据流刷新
- 示波器滚轮：连续缩放 X 轴时间窗（`0.05s–240s`）；`Shift+滚轮` 或在左侧 Y 轴区域滚轮：缩放 Y 轴
- 示波器左键拖拽：回溯历史波形并进入局部冻结；双击画布或点击「回到实时」恢复实时窗口
- `Alt+点击` 图例通道：单通道独奏显示

## 开发与打包

完整环境依赖与校验说明见 [CONTRIBUTING.md](CONTRIBUTING.md)。

### Linux（免 root 访问串口推荐安装 udev 规则）

```bash
sudo install -Dm644 packaging/linux/99-seria-udev.rules /etc/udev/rules.d/99-seria-udev.rules
sudo udevadm control --reload-rules && sudo udevadm trigger --subsystem-match=tty

pnpm install --frozen-lockfile
pnpm tauri:dev                  # Wayland + NVIDIA 异常可用 pnpm tauri:dev:wayland
pnpm tauri build
# openSUSE / Fedora RPM（无维护者 GPG 私钥时附加 --unsigned）
./scripts/release-rpm.sh --unsigned
```

### Windows 11

安装 Visual Studio Build Tools（C++ 桌面开发）、WebView2 Runtime、Rust (`msvc`) 与 Node.js / `pnpm` 后：

```bash
pnpm install --frozen-lockfile
pnpm tauri build
```

## 许可证与致谢

- 本项目采用 [MITNC-1.1（MIT + No Capture）](LICENSE) 许可协议（`LicenseRef-MITNC-1.1`）。
- 第三方依赖与内置字体许可证清单见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
