# seria 外部数据与分析接口规范（v1）

`seria` 的定位是**专注采集、可视化、调参、录制与本机分发**的跨平台遥测前端工作台。为了不绑定任何特定分析框架，外部工作站（Python / NumPy / MATLAB / PlotJuggler / Foxglove Studio / 自研后端 / AI Agent）可通过以下三类开放、零锁定的标准接口获取数据：

1. **离线会话归档（Session v1）**：`meta.json` + `recording.mcap`（单线程 Zstd）+ 无损流式 `.csv` 导出
2. **实时本机 UDP 镜像（Local UDP Mirror）**：低延迟 `127.0.0.1:<port>` 旁路转发（`just_float` / `raw`）
3. **本机外部 API、实时流与 MCP**：回环 HTTP 接口（`ndjson` / 二进制 `f32` `SER1` 帧）、JSON-RPC 增量拉取（`sinceSeq`）与 `seria --mcp` stdio

---

## 1. 离线会话格式（Session v1）

默认会话根目录为 `~/SeriaSessions/`（可在设置中修改），每次录制生成独立目录：

```text
~/SeriaSessions/<timestamp>_<label>/
├── meta.json        # 会话清单、通道元数据、采集质量与事件标记
└── recording.mcap   # 标准 MCAP 容器（Zstd 单线程压缩，Foxglove / Python mcap 直读）
```

### 1.1 `meta.json` 结构

开始录制时立即写入 `status: "recording"` 的初始清单；停止录制并关闭 MCAP 索引后更新为 `status: "completed"`。

```json
{
  "schemaVersion": "1.0",
  "status": "completed",
  "createdUtc": "2026-12-22T14:32:01Z",
  "source": {
    "sourceKind": "serial",
    "endpoint": "/dev/ttyACM0",
    "protocol": "just_float",
    "timebaseMode": "host",
    "nominalRateHz": 1000.0
  },
  "channels": [
    { "index": 0, "alias": "Ref", "unit": "rad" },
    { "index": 1, "alias": "Pos", "unit": "rad" }
  ],
  "quality": {
    "totalFrames": 12000,
    "decoderDroppedFrames": 0,
    "recorderDroppedFrames": 0,
    "actualRateHz": 1000.0,
    "dtMeanMs": 1.0,
    "dtMaxMs": 1.4,
    "dtJitterStdMs": 0.08,
    "gapSegments": []
  },
  "markers": [
    { "tMs": 7450.0, "label": "step_pos_2.0rad", "note": "" }
  ],
  "summary": {
    "frames": 12000,
    "durationMs": 12000.0,
    "mcapFile": "recording.mcap"
  }
}
```

### 1.2 `recording.mcap` Topics 与 Metadata

- 压缩方式：单线程 Zstd（避免多核线程争抢高速串口/网络采集热路径）
- 时间戳基准：消息体内的 `t_ms` 以首帧归零（`0.0` 起算）；MCAP `MessageHeader.log_time` / `publish_time` 为对应的 Unix 纳秒时间，与 Markers/TX/Logs 对齐在同一时间轴。
- Metadata 记录名：`seria.session`，键值包含：
  - `schemaVersion`（`"1.0"`）
  - `source`（JSON 字符串）
  - `channels`（JSON 字符串）
  - `quality`（JSON 字符串）
  - `markers`（JSON 字符串）
  - `segments`（JSON 字符串，向后兼容 `#[serde(default)]`）

| Topic | Schema | Encoding | Payload 字段 |
| --- | --- | --- | --- |
| `/seria/telemetry` | `seria.TelemetryFrame` | `json` | `t_ms`、`seq`、`values[]`、`ch0..chN`（以及去重后的通道别名字段，支持 Unicode/中文） |
| `/seria/markers` | `seria.MarkerEvent` | `json` | `t_ms`、`label`、`note` |
| `/seria/segments` | `seria.SegmentEvent` | `json` | `t_ms`、`segments[]`（`id`、`label`、`startMs`、`endMs`、`excluded`、`note`、`source`） |
| `/seria/tx` | `seria.TxEvent` | `json` | `t_ms`、`source`（`manual` / `slider` / `periodic` / `estop`）、`mode`、`payloadPreview`、`rawHex` |
| `/seria/logs` | `seria.LogEvent` | `json` | `t_ms`、`level`、`message` |

### 1.3 Rust 原生多格式高速导出（CSV / MCAP / NumPy `.npy`）

`seria` 提供两遍式 $\mathcal{O}(1)$ 内存流式 CSV 导出（`export_mcap_to_csv`），以及面向分段分析的原生高速导出引擎（`export_data_package`）：

- **格式**：无损 `.csv`（含 `time_s,segment_id,segment_label,...`）、标准 `.mcap`（单线程 Zstd，保留 `/seria/segments`）、纯 Rust **NumPy `.npy` v1.0 目录包**（`timestamps.npy` `<f8`、`channels.npy` `<f4` `(N, C)`、`segment_ids.npy` `<i8`、`meta.json`，`np.load()` 直接零解析读取）。
- **范围**：`all`（单文件含分段列）、`split_dir`（按有效分段拆目录并写出 `manifest.json`，自动跳过 `excluded` 段，支持每段 `zeroBasedTime` 从 `0.0s` 归零）、`segment`（指定单段或时间区间）。

---

## 2. 实时本机 UDP 镜像（Local UDP Mirror）

在设置中开启「本机 UDP 镜像」后，`seria` 通过独立非阻塞发送线程将当前采集流旁路镜像到 `127.0.0.1:<targetPort>`（默认端口 `19000`），关闭时采集热路径仅做单次原子布尔判断（零锁、零拷贝开销）。

- **`just_float` 模式（默认）**：每帧编码为小端 `f32[channel_count]`，末尾追加 4 字节 VOFA+ 帧尾 `00 00 80 7F`。
- **`raw` 模式**：原样转发串口/网络接收到的原始字节块。

---

## 3. 本机外部 API、实时流与 MCP

### 3.1 实例发现与安全模型

- 默认监听回环地址 `127.0.0.1:17420`。若端口被占用，自动顺延尝试 `+1..=+16`，仍冲突则退回系统分配端口 `:0`（可在设置界面查看实际端口与回退标记）。
- 每次启动生成随机 CSPRNG（`getrandom`）Bearer Token，并写入发现文件：
  - **Windows**：`%LOCALAPPDATA%\seria\instances\<pid>.json`
  - **Linux**：`$XDG_RUNTIME_DIR/seria/instances/<pid>.json`（无 `XDG_RUNTIME_DIR` 时退回 `$HOME/.cache/seria/instances/<pid>.json`）
  - 同时兼容旧版单实例文件 `<bridge_dir>/agent_bridge.json`
- 发现文件字段（camelCase）：`port`、`token`、`pid`、`version`、`startedAtUnixMs`，Linux AppImage 下附带可选 `appimagePath`。
- 安全校验：
  - 除 `GET /health` 外，所有 HTTP 端点必须携带 `Authorization: Bearer <token>`（缺失或错误返回 `401 Unauthorized`）。
  - 强制校验 `Host` 与 `Origin` 必须为本机回环地址，防止浏览器 DNS Rebinding 跨站请求（非法请求返回 `403 Forbidden`）。

### 3.2 HTTP 端点

| Method & Path | 鉴权 | 说明 |
| --- | --- | --- |
| `GET /health` | 无 | 存活探测，返回 `{"ok": true, "version": "..."}` |
| `GET /api/v1/status` | Bearer | 返回当前连接、协议、通道元数据、录制状态、丢帧与统计信息 |
| `GET /api/v1/stream` | Bearer | 实时推送流，查询参数：`format=ndjson\|f32`（默认 `ndjson`），`channels=0,1,2`（可选通道子集，支持 `0..71`，含派生通道 `64..71`） |
| `POST /rpc` | Bearer | JSON-RPC 2.0 端点（见 3.4 节） |

### 3.3 `GET /api/v1/stream` 线格式

连接建立后，**无论 `format` 为何**，服务端先发送**一行 UTF-8 JSON 握手帧**（以 `\n` 结尾）：

```json
{
  "type": "meta",
  "protocol": "just_float",
  "sourceKind": "serial",
  "sampleRateHz": 1000.0,
  "channelCount": 6,
  "nextSeq": 12045,
  "format": "f32",
  "selectedChannels": [0, 1],
  "channels": [
    { "index": 0, "label": "Ref", "unit": "rad" },
    { "index": 1, "label": "Pos", "unit": "rad" }
  ]
}
```

后续批次帧格式：

- **`format=ndjson`**（`application/x-ndjson`）：每行一条 JSON：
  ```json
  { "type": "batch", "firstSeq": 12045, "channels": [0, 1], "tMs": [12045.0, 12046.0], "ch": [[1.4, 1.4], [1.38, 1.39]] }
  ```
- **`format=f32`（或 `binary`）**（`application/octet-stream`）：小端紧凑二进制块：
  1. **20 字节帧头**：`[u32 magic = 0x53455231 ('SER1')][u32 frames][u32 channels][u64 first_seq]`
  2. **时间戳数组**：`f64[frames]`（单位 ms）
  3. **采样矩阵（row-major）**：`f32[frames * channels]`（第 `i` 帧第 `c` 通道位于偏移 `i * channels + c`）

> 慢速消费者仅丢弃其自身订阅队列中的溢出批次，不会阻塞 `seria` 采集线程或其他订阅者；订阅者可根据相邻批次的 `firstSeq` 与 `frames` 精确检测缺口。

### 3.4 `POST /rpc` 方法一览

| Method | 用途 |
| --- | --- |
| `seria_get_status` | 查询连接、采样率、通道与录制状态 |
| `seria_get_logs` | 读取最近日志 |
| `seria_get_raw_window` | 拉取未降采样原始采样窗口；支持 `sinceSeq` 游标实现无缝增量拉取，返回 `nextSeq`、`missedFrames`、`truncated` |
| `seria_get_raw_hex` | 读取原始 RX 字节流（HEX） |
| `seria_dump_snapshot` | 将当前缓冲导出为 `.csv` / `.mcap` / `.bin` 文件 |
| `seria_list_sessions` | 列出 `~/SeriaSessions` 历史会话 |
| `seria_record_capture` | 控制录制（`start` / `stop` / `marker` / `capture_for`） |
| `seria_set_slider` | 受控修改白名单滑块参数（受只读/确认/限幅与 E-STOP 联锁约束） |
| `seria_run_command` | 受控执行白名单快捷指令（受只读/确认与 E-STOP 联锁约束） |
| `seria_segment_split` | 实时/指定时刻切分并开启新数据分段（返回 `segment`、`segments`、`startSeq`） |
| `seria_segment_list` | 列出当前会话全部数据分段 |
| `seria_segment_update` | 更新指定分段名称、备注、`excluded` 屏蔽状态或起止时间 |
| `seria_export_data` | 调用 Rust 导出引擎输出 `.csv` / `.mcap` / NumPy `.npy` 包（支持 `split_dir` 与时间归零） |
| `seria_load_config` | 向运行中的桌面端热加载 `.seria.json`（保留安全策略降级与本机录包目录） |
| `seria_preview_config_layout` | **支持离线直接调用**：检查 `.seria.json` 24×20 排布溢出/重叠/拥挤/缺控件，返回 ASCII 网格、像素诊断与 SVG |

### 3.5 MCP stdio 入口

桌面二进制自带 MCP server，无需额外进程或依赖：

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

---

## 4. 快速接入示例

### 4.1 Python：读取离线 `recording.mcap`

```python
import json
from mcap.reader import make_reader

with open("recording.mcap", "rb") as f:
    reader = make_reader(f)
    summary = reader.get_summary()
    print("Metadata:", [m.name for m in summary.metadata_indexes] if summary else [])
    for schema, channel, message in reader.iter_messages(topics=["/seria/telemetry"]):
        frame = json.loads(message.data)
        print(frame["t_ms"], frame["seq"], frame["values"])
        break
```

### 4.2 Python + NumPy：订阅实时 `SER1` 二进制流（自动发现实例）

```python
import glob, json, os, struct, urllib.request
import numpy as np

def find_latest_instance():
    base = (
        os.path.join(os.environ["LOCALAPPDATA"], "seria", "instances")
        if os.name == "nt"
        else os.path.join(os.environ.get("XDG_RUNTIME_DIR") or os.path.expanduser("~/.cache"), "seria", "instances")
    )
    files = sorted(glob.glob(os.path.join(base, "*.json")), key=os.path.getmtime)
    with open(files[-1], "r", encoding="utf-8") as f:
        return json.load(f)

inst = find_latest_instance()
req = urllib.request.Request(
    f"http://127.0.0.1:{inst['port']}/api/v1/stream?format=f32",
    headers={"Authorization": f"Bearer {inst['token']}"},
)

def read_exact(stream, n):
    buf = bytearray()
    while len(buf) < n:
        chunk = stream.read(n - len(buf))
        if not chunk:
            raise EOFError("stream closed")
        buf.extend(chunk)
    return bytes(buf)

with urllib.request.urlopen(req) as resp:
    meta = json.loads(resp.readline())
    print("Connected:", meta["channelCount"], "channels @", meta["sampleRateHz"], "Hz")
    expected_seq = meta["nextSeq"]
    while True:
        magic, n, ch, first_seq = struct.unpack("<IIIQ", read_exact(resp, 20))
        assert magic == 0x53455231
        if first_seq > expected_seq:
            print(f"missed {first_seq - expected_seq} frames")
        expected_seq = first_seq + n
        t_ms = np.frombuffer(read_exact(resp, n * 8), dtype="<f8")
        vals = np.frombuffer(read_exact(resp, n * ch * 4), dtype="<f4").reshape(n, ch)
        print(f"seq={first_seq} shape={vals.shape} t=[{t_ms[0]:.2f}, {t_ms[-1]:.2f}]")
```

### 4.3 Python：接收本机 UDP 镜像（`just_float`）

```python
import socket, struct

sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
sock.bind(("127.0.0.1", 19000))
TAIL = b"\x00\x00\x80\x7f"

while True:
    data, _ = sock.recvfrom(65535)
    if data.endswith(TAIL):
        body = data[:-4]
        vals = struct.unpack(f"<{len(body) // 4}f", body)
        print(vals)
```

### 4.4 MATLAB（R2022b+）：接收本机 UDP 镜像

```matlab
u = udpport("byte", "LocalHost", "127.0.0.1", "LocalPort", 19000);
TAIL = uint8([0 0 128 127]);
while true
    if u.NumBytesAvailable >= 8
        raw = read(u, u.NumBytesAvailable, "uint8");
        if isequal(raw(end-3:end), TAIL)
            vals = typecast(uint8(raw(1:end-4)), "single");
            disp(vals);
        end
    end
    pause(0.005);
end
```

### 4.5 Foxglove Studio 与 PlotJuggler

- **Foxglove Studio**：直接打开 `recording.mcap`，即可在 Plot / Raw Messages / Log 面板同时回放 `/seria/telemetry`、`/seria/markers`、`/seria/tx` 与 `/seria/logs`。
- **PlotJuggler**：支持直接导入 `seria` 导出的无损 `.csv` 文件（以 `t_ms` 为时间列）；若使用 `recording.mcap` 或插件，可按标准 JSON-encoded MCAP 读取 `/seria/telemetry`。
