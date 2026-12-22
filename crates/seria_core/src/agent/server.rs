use crate::agent::state::{AgentBridgeConfig, AgentSharedState, AgentTxPolicy};
use crate::error::AppError;
use crate::protocol::checksum::ChecksumKind;
use crate::recorder::{resolve_sessions_base_dir, RecordStartConfig, RecordingStatus, RecordingSummary};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::thread::{self, JoinHandle};
use crate::UiEventEmitter;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_HTTP_BODY_BYTES: usize = 512 * 1024;

pub trait AgentHost: Send + Sync + 'static {
    fn agent_state(&self) -> &Arc<AgentSharedState>;
    fn recording_status(&self) -> Result<RecordingStatus, AppError>;
    fn start_recording(&self, config: RecordStartConfig) -> Result<RecordingStatus, AppError>;
    fn stop_recording(&self) -> Result<RecordingSummary, AppError>;
    fn add_record_marker(&self, label: String, note: String) -> Result<(), AppError>;
    fn send_payload(
        &self,
        payload: String,
        mode: String,
        line_ending: String,
        checksum: ChecksumKind,
    ) -> Result<(), AppError>;
    fn ui_emitter(&self) -> Option<Arc<dyn UiEventEmitter>>;
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeDiscoveryInfo {
    pub port: u16,
    pub token: String,
    pub pid: u32,
    pub version: String,
}

pub fn resolve_bridge_info_path() -> PathBuf {
    if let Some(xdg) = std::env::var_os("XDG_RUNTIME_DIR") {
        if !xdg.is_empty() {
            return PathBuf::from(xdg).join("seria").join("agent_bridge.json");
        }
    }
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        if !home.is_empty() {
            return PathBuf::from(home)
                .join(".cache")
                .join("seria")
                .join("agent_bridge.json");
        }
    }
    std::env::temp_dir().join("seria_agent_bridge.json")
}

#[derive(Default)]
pub struct AgentBridgeServer {
    running: bool,
    bound_port: u16,
    stop_flag: Option<Arc<AtomicBool>>,
    join_handle: Option<JoinHandle<()>>,
    discovery_path: Option<PathBuf>,
}

impl AgentBridgeServer {
    pub fn is_running(&self) -> bool {
        self.running
    }

    pub fn bound_port(&self) -> u16 {
        self.bound_port
    }

    pub fn stop(&mut self) {
        if let Some(flag) = self.stop_flag.take() {
            flag.store(true, Ordering::SeqCst);
        }
        if let Some(h) = self.join_handle.take() {
            let _ = h.join();
        }
        if let Some(p) = self.discovery_path.take() {
            let _ = fs::remove_file(p);
        }
        self.running = false;
        self.bound_port = 0;
    }

    pub fn start(
        &mut self,
        cfg: &AgentBridgeConfig,
        host: Arc<dyn AgentHost>,
        discovery_override: Option<PathBuf>,
    ) -> Result<(), AppError> {
        self.stop();
        if !cfg.enabled {
            return Ok(());
        }

        let addr = format!("127.0.0.1:{}", cfg.port);
        let listener = TcpListener::bind(&addr).map_err(|e| {
            AppError::Message(format!("Agent Bridge 监听失败 ({addr}): {e}"))
        })?;
        listener.set_nonblocking(true)?;
        let actual_port = listener.local_addr()?.port();
        let token = generate_random_hex_token();

        let disc_path = discovery_override.unwrap_or_else(resolve_bridge_info_path);
        if let Some(parent) = disc_path.parent() {
            fs::create_dir_all(parent)?;
        }
        let info = BridgeDiscoveryInfo {
            port: actual_port,
            token: token.clone(),
            pid: std::process::id(),
            version: env!("CARGO_PKG_VERSION").to_string(),
        };
        let raw_info = serde_json::to_string_pretty(&info)
            .map_err(|e| AppError::Message(format!("写入 bridge 信息失败: {e}")))?;
        fs::write(&disc_path, raw_info.as_bytes())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&disc_path, fs::Permissions::from_mode(0o600));
        }

        let stop_flag = Arc::new(AtomicBool::new(false));
        let stop_rx = stop_flag.clone();

        let handle = thread::Builder::new()
            .name("seria-agent-rpc".into())
            .spawn(move || {
                while !stop_rx.load(Ordering::Relaxed) {
                    match listener.accept() {
                        Ok((stream, _)) => {
                            let h_clone = host.clone();
                            let tok_clone = token.clone();
                            let stop_req = stop_rx.clone();
                            thread::spawn(move || {
                                handle_http_client(stream, &tok_clone, h_clone, stop_req);
                            });
                        }
                        Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            thread::sleep(Duration::from_millis(25));
                        }
                        Err(_) => break,
                    }
                }
            })
            .map_err(AppError::Io)?;

        self.running = true;
        self.bound_port = actual_port;
        self.stop_flag = Some(stop_flag);
        self.join_handle = Some(handle);
        self.discovery_path = Some(disc_path);
        Ok(())
    }
}

impl Drop for AgentBridgeServer {
    fn drop(&mut self) {
        self.stop();
    }
}

fn generate_random_hex_token() -> String {
    let mut bytes = [0u8; 16];
    let mut ok = false;
    #[cfg(unix)]
    {
        if let Ok(mut f) = fs::File::open("/dev/urandom") {
            if f.read_exact(&mut bytes).is_ok() {
                ok = true;
            }
        }
    }
    if !ok {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let pid = std::process::id() as u128;
        let mixed = nanos ^ (pid << 48) ^ 0x9E37_79B9_7F4A_7C15_u128;
        bytes = mixed.to_le_bytes();
    }
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn handle_http_client(
    mut stream: TcpStream,
    expected_token: &str,
    host: Arc<dyn AgentHost>,
    stop_flag: Arc<AtomicBool>,
) {
    let _ = stream.set_nonblocking(false);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));

    let (method, path, auth_header, body) = match read_http_request(&mut stream) {
        Ok(parsed) => parsed,
        Err(status_msg) => {
            write_http_json(&mut stream, 400, "Bad Request", &json!({ "error": status_msg }));
            return;
        }
    };

    if method == "GET" && path == "/health" {
        write_http_json(
            &mut stream,
            200,
            "OK",
            &json!({ "ok": true, "version": env!("CARGO_PKG_VERSION") }),
        );
        return;
    }

    if method != "POST" || path != "/rpc" {
        write_http_json(
            &mut stream,
            404,
            "Not Found",
            &json!({ "error": "Not found" }),
        );
        return;
    }

    let provided = auth_header
        .as_deref()
        .and_then(|h| h.strip_prefix("Bearer ").or_else(|| h.strip_prefix("bearer ")))
        .map(str::trim);
    if provided != Some(expected_token) {
        write_http_json(
            &mut stream,
            401,
            "Unauthorized",
            &json!({ "error": "Invalid or missing Bearer token" }),
        );
        return;
    }

    let req: Value = match serde_json::from_slice(&body) {
        Ok(v) => v,
        Err(e) => {
            write_http_json(
                &mut stream,
                400,
                "Bad Request",
                &json!({
                    "jsonrpc": "2.0",
                    "id": Value::Null,
                    "error": { "code": -32700, "message": format!("Invalid JSON: {e}") }
                }),
            );
            return;
        }
    };

    let id = req.get("id").cloned().unwrap_or(Value::Null);
    let rpc_method = req.get("method").and_then(|v| v.as_str()).unwrap_or("");
    let params = req.get("params").cloned().unwrap_or_else(|| json!({}));

    let resp = match dispatch_rpc_method(rpc_method, &params, host.as_ref(), &stop_flag) {
        Ok(result) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "result": result,
        }),
        Err((code, msg)) => json!({
            "jsonrpc": "2.0",
            "id": id,
            "error": { "code": code, "message": msg },
        }),
    };

    write_http_json(&mut stream, 200, "OK", &resp);
}

fn read_http_request(
    stream: &mut TcpStream,
) -> Result<(String, String, Option<String>, Vec<u8>), String> {
    let mut buf = Vec::with_capacity(4096);
    let mut chunk = [0u8; 2048];
    let mut header_end: Option<usize> = None;

    loop {
        let n = stream.read(&mut chunk).map_err(|e| format!("Read failed: {e}"))?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(pos) = find_header_end(&buf) {
            header_end = Some(pos);
            break;
        }
        if buf.len() > 32 * 1024 {
            return Err("HTTP header too large".into());
        }
    }

    let hdr_end = header_end.ok_or_else(|| "Incomplete HTTP request".to_string())?;
    let header_str = std::str::from_utf8(&buf[..hdr_end])
        .map_err(|_| "Non-UTF8 HTTP header".to_string())?;
    let mut lines = header_str.split("\r\n");
    let req_line = lines.next().ok_or_else(|| "Missing request line".to_string())?;
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_ascii_uppercase();
    let path = parts.next().unwrap_or("").split('?').next().unwrap_or("").to_string();

    let mut content_len = 0usize;
    let mut auth_header: Option<String> = None;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let kl = k.trim().to_ascii_lowercase();
            if kl == "content-length" {
                content_len = v.trim().parse::<usize>().unwrap_or(0);
            } else if kl == "authorization" {
                auth_header = Some(v.trim().to_string());
            }
        }
    }

    if content_len > MAX_HTTP_BODY_BYTES {
        return Err("Request body too large".into());
    }

    let body_start = hdr_end + 4;
    let mut body = if buf.len() > body_start {
        buf[body_start..].to_vec()
    } else {
        Vec::new()
    };

    while body.len() < content_len {
        let n = stream.read(&mut chunk).map_err(|e| format!("Body read failed: {e}"))?;
        if n == 0 {
            break;
        }
        let need = (content_len - body.len()).min(n);
        body.extend_from_slice(&chunk[..need]);
    }
    body.truncate(content_len);

    Ok((method, path, auth_header, body))
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    buf.windows(4).position(|w| w == b"\r\n\r\n")
}

fn write_http_json(stream: &mut TcpStream, code: u16, reason: &str, body: &Value) {
    let payload = serde_json::to_vec(body).unwrap_or_else(|_| b"{}".to_vec());
    let header = format!(
        "HTTP/1.1 {code} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        payload.len()
    );
    let _ = stream.write_all(header.as_bytes());
    let _ = stream.write_all(&payload);
    let _ = stream.flush();
}

pub fn dispatch_rpc_method(
    method: &str,
    params: &Value,
    host: &dyn AgentHost,
    stop_flag: &AtomicBool,
) -> Result<Value, (i32, String)> {
    let state = host.agent_state();
    match method {
        "seria_get_status" => {
            let rec = host
                .recording_status()
                .map_err(|e| (-32000, e.to_string()))?;
            Ok(state.get_status_json(rec))
        }
        "seria_get_logs" => {
            let limit = params
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(50) as usize;
            let pattern = params.get("pattern").and_then(|v| v.as_str());
            Ok(state.get_logs(limit, pattern))
        }
        "seria_get_raw_window" => {
            let channels = params
                .get("channels")
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|x| x.as_u64().map(|n| n as usize))
                        .collect::<Vec<_>>()
                });
            let last_ms = params.get("lastMs").and_then(|v| v.as_f64());
            let max_frames = params
                .get("maxFrames")
                .and_then(|v| v.as_u64())
                .unwrap_or(500) as usize;
            Ok(state.get_raw_window(channels, last_ms, max_frames))
        }
        "seria_get_raw_hex" => {
            let limit_bytes = params
                .get("limitBytes")
                .and_then(|v| v.as_u64())
                .unwrap_or(1024) as usize;
            Ok(state.get_raw_hex(limit_bytes))
        }
        "seria_dump_snapshot" => {
            let format = params
                .get("format")
                .and_then(|v| v.as_str())
                .unwrap_or("csv");
            let last_ms = params.get("lastMs").and_then(|v| v.as_f64());
            state
                .dump_snapshot(format, last_ms, None)
                .map_err(|e| (-32000, e.to_string()))
        }
        "seria_list_sessions" => {
            let limit = params
                .get("limit")
                .and_then(|v| v.as_u64())
                .unwrap_or(20) as usize;
            let dir = state.sessions_dir();
            let list = list_sessions_offline(dir.as_deref(), limit);
            Ok(json!({ "count": list.len(), "sessions": list }))
        }
        "seria_record_capture" => handle_record_capture(params, host, stop_flag),
        "seria_set_slider" => handle_set_slider(params, host),
        "seria_run_command" => handle_run_command(params, host),
        _ => Err((-32601, format!("Unknown method `{method}`"))),
    }
}

fn handle_record_capture(
    params: &Value,
    host: &dyn AgentHost,
    stop_flag: &AtomicBool,
) -> Result<Value, (i32, String)> {
    let action = params
        .get("action")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    let label = params
        .get("label")
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let note = params
        .get("note")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();

    let state = host.agent_state();
    match action.as_str() {
        "start" => {
            let status_json = state.get_status_json(RecordingStatus::default());
            if !status_json
                .get("connected")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
            {
                return Err((-32002, "当前未连接任何数据源，无法开始录制".into()));
            }
            let cfg = build_record_config_from_state(state, label);
            let res = host
                .start_recording(cfg)
                .map_err(|e| (-32000, e.to_string()))?;
            Ok(serde_json::to_value(res).unwrap_or(Value::Null))
        }
        "stop" => {
            let summary = host
                .stop_recording()
                .map_err(|e| (-32000, e.to_string()))?;
            Ok(serde_json::to_value(summary).unwrap_or(Value::Null))
        }
        "marker" => {
            let lbl = label.unwrap_or_else(|| "agent_marker".into());
            host.add_record_marker(lbl.clone(), note.clone())
                .map_err(|e| (-32000, e.to_string()))?;
            Ok(json!({ "ok": true, "label": lbl, "note": note }))
        }
        "capture_for" => {
            let duration_sec = params
                .get("durationSec")
                .and_then(|v| v.as_f64())
                .unwrap_or(3.0)
                .clamp(0.2, 300.0);
            let status_json = state.get_status_json(RecordingStatus::default());
            if !status_json
                .get("connected")
                .and_then(|v| v.as_bool())
                .unwrap_or(false)
            {
                return Err((-32002, "当前未连接任何数据源，无法开始录制".into()));
            }
            let cfg = build_record_config_from_state(state, label.clone());
            host.start_recording(cfg)
                .map_err(|e| (-32000, e.to_string()))?;
            if let Some(lbl) = label {
                let _ = host.add_record_marker(format!("start:{lbl}"), "agent capture_for".into());
            }

            let target = Duration::from_secs_f64(duration_sec);
            let start = Instant::now();
            while start.elapsed() < target && !stop_flag.load(Ordering::Relaxed) {
                let active = host.recording_status().map(|s| s.active).unwrap_or(false);
                if !active {
                    break;
                }
                thread::sleep(Duration::from_millis(50));
            }
            let summary = host
                .stop_recording()
                .map_err(|e| (-32000, e.to_string()))?;
            Ok(serde_json::to_value(summary).unwrap_or(Value::Null))
        }
        _ => Err((
            -32602,
            format!("无效 action `{action}`，可选 start | stop | capture_for | marker"),
        )),
    }
}

fn build_record_config_from_state(
    state: &AgentSharedState,
    label: Option<String>,
) -> RecordStartConfig {
    let snap = state.get_status_json(RecordingStatus::default());
    let det_ch = snap
        .get("detectedChannels")
        .and_then(|v| v.as_u64())
        .unwrap_or(6) as usize;
    RecordStartConfig {
        output_dir: state.sessions_dir(),
        label,
        source_kind: snap
            .get("sourceKind")
            .and_then(|v| v.as_str())
            .unwrap_or("mock")
            .to_string(),
        endpoint: snap
            .get("endpoint")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .to_string(),
        protocol: snap
            .get("protocol")
            .and_then(|v| v.as_str())
            .unwrap_or("just_float")
            .to_string(),
        timebase_mode: snap
            .get("timebaseMode")
            .and_then(|v| v.as_str())
            .unwrap_or("fixed_rate")
            .to_string(),
        nominal_rate_hz: snap
            .get("nominalSampleRateHz")
            .and_then(|v| v.as_f64())
            .unwrap_or(1000.0) as f32,
        channels: state.channel_meta_infos(det_ch.max(1)),
    }
}

fn handle_set_slider(params: &Value, host: &dyn AgentHost) -> Result<Value, (i32, String)> {
    let name = params
        .get("name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| (-32602, "缺少参数 `name`".to_string()))?;
    let value = params
        .get("value")
        .and_then(|v| v.as_f64())
        .ok_or_else(|| (-32602, "缺少数值参数 `value`".to_string()))?;
    let reason = params
        .get("reason")
        .and_then(|v| v.as_str())
        .unwrap_or("agent tuning");

    let state = host.agent_state();
    let (policy, tx) = state
        .prepare_slider_tx(name, value, reason)
        .map_err(|e| (-32003, e.to_string()))?;

    let emitter = host.ui_emitter();
    if policy == AgentTxPolicy::Confirm {
        let approved = state
            .request_human_approval(&tx, emitter.as_deref())
            .map_err(|e| (-32003, e.to_string()))?;
        if !approved {
            return Err((-32004, "操作已被人工拒绝或确认超时".into()));
        }
    }

    host.send_payload(
        tx.payload.clone(),
        tx.mode.clone(),
        tx.line_ending.clone(),
        tx.checksum,
    )
    .map_err(|e| (-32000, e.to_string()))?;

    state.mark_tx_executed(&tx, emitter.as_deref());
    if let Ok(rec) = host.recording_status() {
        if rec.active {
            let _ = host.add_record_marker(
                "agent_tx".into(),
                format!("slider {}={:?} ({})", tx.target_name, tx.requested_val, tx.reason),
            );
        }
    }

    Ok(json!({
        "ok": true,
        "target": tx.target_name,
        "previousValue": tx.current_val,
        "appliedValue": tx.requested_val,
        "payload": tx.payload,
        "policy": policy,
    }))
}

fn handle_run_command(params: &Value, host: &dyn AgentHost) -> Result<Value, (i32, String)> {
    let name = params
        .get("name")
        .and_then(|v| v.as_str())
        .ok_or_else(|| (-32602, "缺少参数 `name`".to_string()))?;
    let reason = params
        .get("reason")
        .and_then(|v| v.as_str())
        .unwrap_or("agent command");

    let state = host.agent_state();
    let (policy, tx) = state
        .prepare_command_tx(name, reason)
        .map_err(|e| (-32003, e.to_string()))?;

    let emitter = host.ui_emitter();
    if policy == AgentTxPolicy::Confirm {
        let approved = state
            .request_human_approval(&tx, emitter.as_deref())
            .map_err(|e| (-32003, e.to_string()))?;
        if !approved {
            return Err((-32004, "操作已被人工拒绝或确认超时".into()));
        }
    }

    host.send_payload(
        tx.payload.clone(),
        tx.mode.clone(),
        tx.line_ending.clone(),
        tx.checksum,
    )
    .map_err(|e| (-32000, e.to_string()))?;

    state.mark_tx_executed(&tx, emitter.as_deref());
    if let Ok(rec) = host.recording_status() {
        if rec.active {
            let _ = host.add_record_marker(
                "agent_tx".into(),
                format!("cmd {} ({})", tx.target_name, tx.reason),
            );
        }
    }

    Ok(json!({
        "ok": true,
        "command": tx.target_name,
        "payload": tx.payload,
        "policy": policy,
    }))
}

/// Scans `~/SeriaSessions` (or custom directory) up to 2 levels deep for `meta.json` session manifests.
pub fn list_sessions_offline(sessions_dir: Option<&str>, limit: usize) -> Vec<Value> {
    let base = resolve_sessions_base_dir(sessions_dir);
    if !base.exists() {
        return Vec::new();
    }

    let cap = limit.clamp(1, 100);
    let mut found: Vec<(String, PathBuf, PathBuf)> = Vec::new();

    if let Ok(days) = fs::read_dir(&base) {
        for day_entry in days.flatten() {
            let day_path = day_entry.path();
            if !day_path.is_dir() {
                continue;
            }
            let day_name = day_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("");
            if day_name.starts_with('_') {
                continue;
            }
            if let Ok(runs) = fs::read_dir(&day_path) {
                for run_entry in runs.flatten() {
                    let run_path = run_entry.path();
                    if !run_path.is_dir() {
                        continue;
                    }
                    let meta_path = run_path.join("meta.json");
                    let mcap_path = run_path.join("recording.mcap");
                    if meta_path.is_file() {
                        let sort_key = format!(
                            "{}/{}",
                            day_name,
                            run_path.file_name().and_then(|s| s.to_str()).unwrap_or("")
                        );
                        found.push((sort_key, meta_path, mcap_path));
                    }
                }
            }
        }
    }

    found.sort_by(|a, b| b.0.cmp(&a.0));
    found.truncate(cap);

    let mut sessions = Vec::with_capacity(found.len());
    for (_, meta_path, mcap_path) in found {
        if let Ok(raw) = fs::read_to_string(&meta_path) {
            if let Ok(mut val) = serde_json::from_str::<Value>(&raw) {
                if let Some(obj) = val.as_object_mut() {
                    obj.insert(
                        "metaPath".into(),
                        Value::String(meta_path.to_string_lossy().into_owned()),
                    );
                    obj.insert(
                        "mcapPath".into(),
                        Value::String(mcap_path.to_string_lossy().into_owned()),
                    );
                }
                sessions.push(val);
            }
        }
    }
    sessions
}
