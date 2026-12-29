use crate::agent::server::{
    list_sessions_offline, resolve_bridge_info_path, resolve_instances_dir, BridgeDiscoveryInfo,
};
use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::time::Duration;

pub fn run_stdio_server() {
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let mut out = stdout.lock();

    for line_res in stdin.lock().lines() {
        let line = match line_res {
            Ok(l) => l,
            Err(_) => break,
        };
        if line.trim().is_empty() {
            continue;
        }
        if let Some(reply) = handle_mcp_line(&line, &forward_rpc_via_discovery) {
            let _ = writeln!(out, "{reply}");
            let _ = out.flush();
        }
    }
}

pub fn handle_mcp_line<F>(line: &str, call_rpc: &F) -> Option<String>
where
    F: Fn(&str, &Value) -> Result<Value, String>,
{
    let req: Value = match serde_json::from_str(line) {
        Ok(v) => v,
        Err(e) => {
            return Some(
                json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("Invalid JSON: {e}") }
                })
                .to_string(),
            );
        }
    };

    let id = req.get("id").cloned();
    let method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

    if method == "notifications/initialized" || id.is_none() {
        return None;
    }
    let req_id = id.unwrap_or(Value::Null);

    let response = match method {
        "initialize" => json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": {
                "protocolVersion": "2024-11-05",
                "capabilities": { "tools": {} },
                "serverInfo": {
                    "name": "seria",
                    "version": env!("CARGO_PKG_VERSION"),
                }
            }
        }),
        "ping" => json!({ "jsonrpc": "2.0", "id": req_id, "result": {} }),
        "tools/list" => json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "result": { "tools": tool_definitions() }
        }),
        "tools/call" => {
            let tool_name = params.get("name").and_then(|v| v.as_str()).unwrap_or("");
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            let call_res = if tool_name == "seria_list_sessions" {
                match call_rpc(tool_name, &args) {
                    Ok(v) => Ok(v),
                    Err(_) => {
                        let limit = args
                            .get("limit")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(20) as usize;
                        let sessions = list_sessions_offline(None, limit);
                        Ok(json!({
                            "offlineFallback": true,
                            "count": sessions.len(),
                            "sessions": sessions,
                        }))
                    }
                }
            } else if tool_name == "seria_preview_config_layout" {
                match call_rpc(tool_name, &args) {
                    Ok(v) => Ok(v),
                    Err(_) => preview_layout_offline(&args),
                }
            } else {
                call_rpc(tool_name, &args)
            };

            let (text, is_error) = match call_res {
                Ok(v) => (
                    serde_json::to_string_pretty(&v).unwrap_or_else(|_| v.to_string()),
                    false,
                ),
                Err(err_msg) => (err_msg, true),
            };

            json!({
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [{ "type": "text", "text": text }],
                    "isError": is_error,
                }
            })
        }
        _ => json!({
            "jsonrpc": "2.0",
            "id": req_id,
            "error": { "code": -32601, "message": format!("Method `{method}` not found") }
        }),
    };

    Some(response.to_string())
}

fn load_discovery_candidates() -> Vec<BridgeDiscoveryInfo> {
    let mut found: Vec<(std::time::SystemTime, BridgeDiscoveryInfo)> = Vec::new();
    if let Ok(entries) = fs::read_dir(resolve_instances_dir()) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            if let Ok(raw) = fs::read_to_string(&path) {
                if let Ok(info) = serde_json::from_str::<BridgeDiscoveryInfo>(&raw) {
                    let mtime = entry
                        .metadata()
                        .and_then(|m| m.modified())
                        .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
                    found.push((mtime, info));
                }
            }
        }
    }
    found.sort_by_key(|a| std::cmp::Reverse(a.0));
    let mut out: Vec<BridgeDiscoveryInfo> = found.into_iter().map(|(_, i)| i).collect();
    if let Ok(raw) = fs::read_to_string(resolve_bridge_info_path()) {
        if let Ok(info) = serde_json::from_str::<BridgeDiscoveryInfo>(&raw) {
            if !out.iter().any(|x| x.port == info.port && x.token == info.token) {
                out.push(info);
            }
        }
    }
    out
}

fn forward_rpc_via_discovery(method: &str, params: &Value) -> Result<Value, String> {
    let candidates = load_discovery_candidates();
    let Some(info) = candidates.into_iter().find(|c| {
        TcpStream::connect_timeout(
            &format!("127.0.0.1:{}", c.port).parse().unwrap(),
            Duration::from_millis(200),
        )
        .is_ok()
    }) else {
        let path = resolve_instances_dir();
        return Err(format!(
            "未能找到正在运行的 seria 桌面端 External API ({})。请先启动 seria 并在 设置 → External API / MCP 中开启本地服务。",
            path.display()
        ));
    };

    let rpc_body = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": method,
        "params": params,
    });
    let body_bytes = serde_json::to_vec(&rpc_body).map_err(|e| e.to_string())?;

    let addr = format!("127.0.0.1:{}", info.port);
    let mut stream = TcpStream::connect(&addr).map_err(|e| {
        format!("无法连接 seria 本地服务 ({addr}): {e}。请确认 seria 正在运行且开启了 Agent 桥接。")
    })?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(90)));

    let req = format!(
        "POST /rpc HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        info.port,
        info.token,
        body_bytes.len()
    );
    stream.write_all(req.as_bytes()).map_err(|e| e.to_string())?;
    stream.write_all(&body_bytes).map_err(|e| e.to_string())?;
    stream.flush().map_err(|e| e.to_string())?;

    let mut resp_bytes = Vec::new();
    let mut reader = BufReader::new(stream);
    reader.read_to_end(&mut resp_bytes).map_err(|e| e.to_string())?;

    let header_end = resp_bytes
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| "seria 返回了无效的 HTTP 响应".to_string())?;
    let body_slice = &resp_bytes[header_end + 4..];
    let resp_json: Value = serde_json::from_slice(body_slice)
        .map_err(|e| format!("解析 RPC JSON 失败: {e}"))?;

    if let Some(err) = resp_json.get("error") {
        let msg = err
            .get("message")
            .and_then(|v| v.as_str())
            .unwrap_or("Unknown RPC error");
        return Err(msg.to_string());
    }

    Ok(resp_json.get("result").cloned().unwrap_or(Value::Null))
}

fn tool_definitions() -> Value {
    json!([
        {
            "name": "seria_get_status",
            "description": "获取 seria 当前连接状态、串口参数、通道别名/单位、录包状态、实时 ControlMetrics 以及 Agent 白名单滑块/指令与安全策略。",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "seria_get_logs",
            "description": "读取近期终端文本日志与 [AGENT TX] 审计记录，支持正则表达式过滤。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "limit": { "type": "integer", "minimum": 1, "maximum": 500, "default": 50 },
                    "pattern": { "type": "string", "description": "可选正则表达式或子串过滤" }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "seria_get_raw_window",
            "description": "直接获取未降采样的原始通道采样点（最多 2000 帧），用于观察毛刺、死区、阶跃细节与饱和波形。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "channels": {
                        "type": "array",
                        "items": { "type": "integer", "minimum": 0, "maximum": 71 },
                        "description": "可选通道索引列表，默认返回全部已检测通道"
                    },
                    "lastMs": { "type": "number", "description": "可选时间窗长度（毫秒），例如 500" },
                    "sinceSeq": { "type": "integer", "minimum": 0, "description": "可选增量拉取游标（传入上次响应的 nextSeq 实现无漏帧读取）" },
                    "maxFrames": { "type": "integer", "minimum": 1, "maximum": 2000, "default": 500 }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "seria_get_raw_hex",
            "description": "读取最近接收的串口/网络原始 RX 字节流（HEX 与 ASCII 视图），用于排查协议帧头错位与校验错误。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "limitBytes": { "type": "integer", "minimum": 1, "maximum": 4096, "default": 1024 }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "seria_dump_snapshot",
            "description": "将后端缓冲区中的完整无损数据落盘为 .csv / .mcap / .bin 文件并返回绝对路径，供外部脚本或分析应用全量处理。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "format": { "type": "string", "enum": ["csv", "mcap", "bin"], "default": "csv" },
                    "lastMs": { "type": "number", "description": "可选仅导出最近毫秒范围（csv/mcap）" }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "seria_list_sessions",
            "description": "列出历史无损录包目录中的会话清单（meta.json + .mcap 路径）。当桌面端未启动时也可直接离线读取 ~/SeriaSessions。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "limit": { "type": "integer", "minimum": 1, "maximum": 100, "default": 20 }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "seria_record_capture",
            "description": "编排后台无损 .mcap 录包：支持 start / stop / marker / capture_for（定长录制并自动停止返回 RecordingSummary）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["start", "stop", "capture_for", "marker"] },
                    "durationSec": { "type": "number", "minimum": 0.2, "maximum": 300, "description": "capture_for 持续秒数" },
                    "label": { "type": "string", "description": "录包标签或 marker 名称" },
                    "note": { "type": "string", "description": "marker 备注" }
                },
                "required": ["action"],
                "additionalProperties": false
            }
        },
        {
            "name": "seria_set_slider",
            "description": "受安全护栏约束地调节 ControlsWidget 中用户已配置的白名单滑块参数并下发到底层硬件。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "滑块精确名称" },
                    "value": { "type": "number", "description": "目标数值（须在 min..max 及单步限制内）" },
                    "reason": { "type": "string", "description": "本次调参原因说明（将展示给人工确认并写入审计日志）" }
                },
                "required": ["name", "value", "reason"],
                "additionalProperties": false
            }
        },
        {
            "name": "seria_run_command",
            "description": "受安全护栏约束地触发 ControlsWidget 中用户已配置的白名单快捷指令。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "name": { "type": "string", "description": "快捷指令精确名称" },
                    "reason": { "type": "string", "description": "触发原因说明" }
                },
                "required": ["name", "reason"],
                "additionalProperties": false
            }
        },
        {
            "name": "seria_segment_split",
            "description": "在当前波形时间轴切分并开启新的数据分段（返回新分段 ID、起始时间与帧序号），用于自动化试验分段标注。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "label": { "type": "string", "description": "分段名称，例如 step_kp185" },
                    "note": { "type": "string", "description": "可选备注" },
                    "atMs": { "type": "number", "description": "可选指定时间戳（ms）" }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "seria_segment_list",
            "description": "列出当前会话的全部数据分段。",
            "inputSchema": {
                "type": "object",
                "properties": {},
                "additionalProperties": false
            }
        },
        {
            "name": "seria_segment_update",
            "description": "修改指定分段的名称、备注、屏蔽状态（excluded）或起止时间。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": { "type": "integer", "minimum": 1 },
                    "label": { "type": "string" },
                    "note": { "type": "string" },
                    "excluded": { "type": "boolean" },
                    "startMs": { "type": "number" },
                    "endMs": { "type": ["number", "null"] }
                },
                "required": ["id"],
                "additionalProperties": false
            }
        },
        {
            "name": "seria_export_data",
            "description": "调用 Rust 原生高速导出引擎将数据导出为 csv / mcap / npy 包（支持 split_dir 按分段拆分目录与时间戳归零）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "source": { "type": "string", "enum": ["buffer", "recording"], "default": "buffer" },
                    "mcapPath": { "type": "string" },
                    "format": { "type": "string", "enum": ["csv", "mcap", "npy"], "default": "csv" },
                    "scope": { "type": "string", "enum": ["all", "split_dir", "segment"], "default": "all" },
                    "outputPath": { "type": "string" },
                    "channels": { "type": "array", "items": { "type": "integer", "minimum": 0, "maximum": 71 } },
                    "segmentIds": { "type": "array", "items": { "type": "integer", "minimum": 1 } },
                    "includeExcluded": { "type": "boolean", "default": false },
                    "zeroBasedTime": { "type": "boolean", "default": true }
                },
                "required": ["outputPath"],
                "additionalProperties": false
            }
        },
        {
            "name": "seria_load_config",
            "description": "向运行中的 seria 桌面端热加载 .seria.json 配置文件（强制保留安全策略降级与本机录包路径）。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "configPath": { "type": "string" },
                    "configJson": { "type": "string" }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "seria_preview_config_layout",
            "description": "离线或在线预览 .seria.json 的 24×20 单屏排布：检测溢出/重叠/拥挤/缺控件，返回 ASCII 网格、像素边界诊断与可选 SVG 文件。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "configPath": { "type": "string" },
                    "configJson": { "type": "string" },
                    "width": { "type": "integer", "minimum": 640, "maximum": 3840, "default": 1440 },
                    "height": { "type": "integer", "minimum": 480, "maximum": 2160, "default": 900 },
                    "theme": { "type": "string", "enum": ["light", "dark"], "default": "light" },
                    "tabId": { "type": "string" },
                    "outSvgPath": { "type": "string" },
                    "includeSvg": { "type": "boolean", "default": true }
                },
                "additionalProperties": false
            }
        }
    ])
}

fn preview_layout_offline(args: &Value) -> Result<Value, String> {
    let raw_json = if let Some(raw) = args.get("configJson").and_then(|v| v.as_str()) {
        raw.to_string()
    } else if let Some(p) = args.get("configPath").and_then(|v| v.as_str()) {
        fs::read_to_string(p).map_err(|e| format!("读取配置失败 `{p}`: {e}"))?
    } else {
        return Err("需提供 configPath 或 configJson".into());
    };
    let opts = crate::layout_preview::LayoutPreviewOptions {
        width: args.get("width").and_then(|v| v.as_u64()).unwrap_or(1440) as u32,
        height: args.get("height").and_then(|v| v.as_u64()).unwrap_or(900) as u32,
        theme: args
            .get("theme")
            .and_then(|v| v.as_str())
            .unwrap_or("light")
            .to_string(),
        tab_id: args.get("tabId").and_then(|v| v.as_str()).map(str::to_string),
        include_svg: args
            .get("includeSvg")
            .and_then(|v| v.as_bool())
            .unwrap_or(true),
    };
    let mut res =
        crate::layout_preview::preview_config_layout(&raw_json, &opts).map_err(|e| e.to_string())?;
    let out_svg = args
        .get("outSvgPath")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let (Some(p), Some(svg)) = (out_svg, res.svg.as_ref()) {
        let pb = std::path::Path::new(p);
        if let Some(parent) = pb.parent().filter(|d| !d.as_os_str().is_empty()) {
            let _ = fs::create_dir_all(parent);
        }
        fs::write(pb, svg.as_bytes()).map_err(|e| format!("写入 SVG 预览失败: {e}"))?;
        res.svg = None;
    }
    let mut val = serde_json::to_value(res).map_err(|e| e.to_string())?;
    if let (Some(p), Some(obj)) = (out_svg, val.as_object_mut()) {
        obj.insert("outSvgPath".into(), json!(p));
    }
    Ok(val)
}
