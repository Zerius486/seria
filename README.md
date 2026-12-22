# seria

面向控制系统、电机驱动、陀螺仪 IMU、云台与底盘调试的高性能跨平台串口与网络遥测工作台（Tauri v2 + Rust + React + uPlot）。

## 核心特性

- **多数据源接入**：硬件串口（`USB-CDC / TTL / RS485`）、`UDP 监听`、`TCP 服务端`、`TCP 客户端` 以及内置 1kHz 仿真源（`MOCK://demo-6ch-1khz`、`MOCK://imu-6ch-1khz`）。
- **多协议流式解析（Rust 侧）**：
  - `JustFloat`：VOFA+ 小端 `f32` 二进制流（尾帧 `00 00 80 7F`）
  - `FireWater`：逗号 / 空格 / Tab 分隔文本行（支持 `prefix: v0, v1` 与混排日志）
  - `Regex KV`：自定义正则提取任意日志文本中的数值
  - `Custom Struct`：自定义帧头 + `u8/i8/u16/i16/u32/i32/f32`（LE/BE）+ 缩放系数 + `SUM8/XOR8/CRC8/CRC16-Modbus/CRC16-CCITT/CRC32`
- **24 列细粒度吸附画布**：全控件可选（示波器、实时指标、FFT 频谱、3D 姿态、指令与滑块发送台、Text/HEX 终端），支持拖拽移动、缩放吸附与 `.seria.json` 工程导入导出。
- **125Hz 高刷与零抖动示波器**：65,536 点环形缓冲 + Min-Max 抽样 + 固定相对时间窗口（`1s / 2s / 5s / 10s / 30s`）、Y 轴量程锁定（`Auto Y / Lock Y`）、全样本边沿单次触发（保留 75% 触发后响应）、A/B  canvas 双游标测量（`Δt / Hz / Δy`）、一键清屏与虚拟派生通道（`A-B`、`d/dt`、三轴模长）。
- **后台无损流式录制（`.mcap` + 完整 `.csv`）**：不阻塞高速采集线程，自动记录到 `~/SeriaSessions/`（`recording.mcap` + `meta.json`），支持录制中快捷键打标（`Tag`）、丢帧与采样抖动统计，并支持一键导出完整无损 `.csv`。
- **完整硬件串口配置与热插拔重连**：支持自定义任意波特率、数据位（`7/8`）、校验位（`None/Even/Odd`）、停止位（`1/2`）与流控（`RTS/CTS` / `XON/XOFF`），基于 `(VID, PID, SN)` 自动重连跳变端口，显式 `DTR / RTS` 切换与一键 `E-STOP` 联动急停（同时中止定时循环发包）。
- **通道可选物理单位与控制统计**：支持 `CH0..CH15` 可选别名与物理单位、单键重置 `RMSE / MAE / Max |e| / IAE / ITAE / %OS / tr / ts / ess`、以及支持智能滚底与导出的 Text/ANSI/HEX 终端。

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
- 鼠标框选示波器：局部 X 轴缩放；双击画布恢复实时窗口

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
