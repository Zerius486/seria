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
- **125Hz 高刷与零抖动示波器**：定长环形缓冲 + Min-Max 抽样 + 固定相对时间窗口（`1s / 2s / 4s`）、单次边沿触发冻结、A/B 双游标测量（`Δt / Hz / Δy`）、CSV 导出与虚拟派生通道（`A-B`、`d/dt`、三轴模长）。
- **实时控制性能统计**：算法无关的滚动窗口 `RMSE`、`MAE`、`Max |e|`、`IAE`、`ITAE` 与自动阶跃检测（`%OS`、`tr`、`ts ±2%`、`ess`），支持调参快照横向对比。
- **USB 热插拔指纹重连与串口流控**：基于 `(VID, PID, SN)` 自动重连烧录跳变的设备号，支持显式 `DTR / RTS` 切换与自定义 `E-STOP` 急停报文。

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
- `Space`：暂停 / 恢复示波器与数据流刷新
- 鼠标框选示波器：局部 X 轴缩放；双击画布恢复实时窗口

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
