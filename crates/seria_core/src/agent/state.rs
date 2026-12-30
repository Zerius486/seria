use crate::analytics::ControlMetrics;
use crate::error::AppError;
use crate::protocol::checksum::ChecksumKind;
use crate::protocol::tx_template::render_template_preview;
use crate::recorder::{
    build_telemetry_schema, build_unique_alias_keys, encode_frame_json, escape_csv,
    new_zstd_mcap_writer, resolve_sessions_base_dir, utc_now_parts, ChannelMetaInfo,
    DataSegmentMeta, RecordingStatus,
};
use crate::UiEventEmitter;
use crossbeam_channel::{bounded, Receiver, Sender, TrySendError};
use mcap::records::{MessageHeader, Metadata};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, VecDeque};
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::sync::{
    atomic::{AtomicU64, AtomicUsize, Ordering},
    Arc, Mutex, RwLock,
};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const BACKEND_RING_CAP: usize = 65_536;
pub const BACKEND_MAX_CHANNELS: usize = crate::analytics::derived::TOTAL_STREAM_CHANNELS;
pub const BACKEND_RAW_HEX_CAP: usize = 16_384;
pub const BACKEND_LOG_CAP: usize = 512;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum AgentTxPolicy {
    #[default]
    Disabled,
    Confirm,
    WhitelistAuto,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentBridgeConfig {
    pub enabled: bool,
    pub port: u16,
    pub tx_policy: AgentTxPolicy,
    pub max_step_ratio: f64,
    pub min_cooldown_ms: u64,
}

impl Default for AgentBridgeConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            port: 17420,
            tx_policy: AgentTxPolicy::Disabled,
            max_step_ratio: 0.25,
            min_cooldown_ms: 300,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PendingAgentActionView {
    pub id: String,
    pub kind: String,
    pub target_name: String,
    pub current_val: Option<f64>,
    pub requested_val: Option<f64>,
    pub preview_payload: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentBridgeStatus {
    pub running: bool,
    pub port: u16,
    pub tx_policy: AgentTxPolicy,
    pub estop_locked: bool,
    pub pending_action: Option<PendingAgentActionView>,
    pub token: Option<String>,
    pub discovery_path: Option<String>,
    pub port_fallback: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhitelistSlider {
    pub id: String,
    pub name: String,
    pub val: f64,
    pub min: f64,
    pub max: f64,
    pub step: f64,
    pub digits: usize,
    pub template: String,
    pub mode: String,
    pub line_ending: String,
    pub checksum: ChecksumKind,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhitelistCommand {
    pub id: String,
    pub name: String,
    pub payload: String,
    pub mode: String,
    pub line_ending: String,
    pub checksum: ChecksumKind,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSyncPayload {
    #[serde(default)]
    pub sliders: Vec<WhitelistSlider>,
    #[serde(default)]
    pub commands: Vec<WhitelistCommand>,
    #[serde(default)]
    pub channel_aliases: HashMap<usize, String>,
    #[serde(default)]
    pub channel_units: HashMap<usize, String>,
    #[serde(default)]
    pub sessions_dir: String,
}

#[derive(Debug, Clone)]
pub struct ConnectionSnapshot {
    pub connected: bool,
    pub source_kind: String,
    pub endpoint: String,
    pub protocol: String,
    pub baud_rate: u32,
    pub data_bits: u8,
    pub parity: String,
    pub stop_bits: u8,
    pub flow_control: String,
    pub sample_rate_hz: f32,
    pub timebase_mode: String,
}

impl Default for ConnectionSnapshot {
    fn default() -> Self {
        Self {
            connected: false,
            source_kind: "mock".into(),
            endpoint: String::new(),
            protocol: "just_float".into(),
            baud_rate: 921600,
            data_bits: 8,
            parity: "none".into(),
            stop_bits: 1,
            flow_control: "none".into(),
            sample_rate_hz: 1000.0,
            timebase_mode: "fixed_rate".into(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentLogEntry {
    pub ts_ms: u64,
    pub level: String,
    pub message: String,
}

#[derive(Debug, Clone)]
pub struct PreparedTx {
    pub slider_id: Option<String>,
    pub kind: &'static str,
    pub target_name: String,
    pub current_val: Option<f64>,
    pub requested_val: Option<f64>,
    pub payload: String,
    pub mode: String,
    pub line_ending: String,
    pub checksum: ChecksumKind,
    pub reason: String,
}

#[derive(Debug, Clone)]
pub struct StreamBatch {
    pub first_seq: u64,
    pub channel_count: usize,
    pub timestamps_ms: Vec<f64>,
    pub channels: Vec<Vec<f32>>,
}

const STREAM_SUB_CAP: usize = 128;

#[derive(Default)]
pub struct StreamHub {
    subscriber_count: AtomicUsize,
    next_id: AtomicU64,
    subs: Mutex<Vec<(u64, Sender<Arc<StreamBatch>>)>>,
}

impl StreamHub {
    #[inline]
    pub fn has_subscribers(&self) -> bool {
        self.subscriber_count.load(Ordering::Relaxed) > 0
    }

    pub fn subscribe_arc(self: &Arc<Self>) -> OwnedStreamSubscription {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = bounded::<Arc<StreamBatch>>(STREAM_SUB_CAP);
        if let Ok(mut g) = self.subs.lock() {
            g.push((id, tx));
            self.subscriber_count.store(g.len(), Ordering::Release);
        }
        OwnedStreamSubscription {
            id,
            rx,
            hub: Arc::clone(self),
        }
    }

    pub fn unsubscribe(&self, id: u64) {
        if let Ok(mut g) = self.subs.lock() {
            g.retain(|(sid, _)| *sid != id);
            self.subscriber_count.store(g.len(), Ordering::Release);
        }
    }

    pub fn publish(&self, batch: Arc<StreamBatch>) {
        if !self.has_subscribers() {
            return;
        }
        if let Ok(mut g) = self.subs.lock() {
            g.retain(|(_, tx)| match tx.try_send(Arc::clone(&batch)) {
                Ok(()) => true,
                Err(TrySendError::Full(_)) => true, // drop only for slow subscriber, keep alive
                Err(TrySendError::Disconnected(_)) => false,
            });
            self.subscriber_count.store(g.len(), Ordering::Release);
        }
    }
}

pub struct OwnedStreamSubscription {
    id: u64,
    pub rx: Receiver<Arc<StreamBatch>>,
    hub: Arc<StreamHub>,
}

impl Drop for OwnedStreamSubscription {
    fn drop(&mut self) {
        self.hub.unsubscribe(self.id);
    }
}

struct CaptureRing {
    timestamps: Vec<f64>,
    channels: Vec<Vec<f32>>,
    head: usize,
    count: usize,
    total_seq: u64,
    detected_channels: usize,
    frame_rate_hz: f32,
    dropped_frames: u64,
    rx_bytes_per_sec: f32,
    metrics: ControlMetrics,
    connection: ConnectionSnapshot,
}

impl Default for CaptureRing {
    fn default() -> Self {
        Self {
            timestamps: Vec::new(),
            channels: Vec::new(),
            head: 0,
            count: 0,
            total_seq: 0,
            detected_channels: 0,
            frame_rate_hz: 0.0,
            dropped_frames: 0,
            rx_bytes_per_sec: 0.0,
            metrics: ControlMetrics::default(),
            connection: ConnectionSnapshot::default(),
        }
    }
}

impl CaptureRing {
    fn ensure_allocated(&mut self) {
        if self.timestamps.is_empty() {
            self.timestamps = vec![0.0; BACKEND_RING_CAP];
            self.channels = (0..BACKEND_MAX_CHANNELS).map(|_| Vec::new()).collect();
        }
    }

    fn ensure_channel(&mut self, ch: usize) {
        if ch < self.channels.len() && self.channels[ch].is_empty() {
            self.channels[ch] = vec![0.0; BACKEND_RING_CAP];
        }
    }

    fn clear_samples(&mut self) {
        self.head = 0;
        self.count = 0;
        self.detected_channels = 0;
        self.frame_rate_hz = 0.0;
        self.dropped_frames = 0;
        self.rx_bytes_per_sec = 0.0;
        self.metrics = ControlMetrics::default();
    }

    #[allow(clippy::too_many_arguments)]
    fn push_batch(
        &mut self,
        timestamps_ms: &[f64],
        incoming_ch: &[Vec<f32>],
        channel_count: usize,
        metrics: ControlMetrics,
        frame_rate_hz: f32,
        dropped_frames: u64,
        rx_bytes_per_sec: f32,
    ) {
        self.metrics = metrics;
        self.frame_rate_hz = frame_rate_hz;
        self.dropped_frames = dropped_frames;
        self.rx_bytes_per_sec = rx_bytes_per_sec;
        if timestamps_ms.is_empty() {
            return;
        }
        self.ensure_allocated();

        let ch_n = channel_count.clamp(1, BACKEND_MAX_CHANNELS);
        if ch_n > self.detected_channels {
            self.detected_channels = ch_n;
        }

        // Lazily allocate only channels present in this batch so low-channel streams stay lean.
        let mut active_channels: Vec<usize> = Vec::new();
        for (c, arr) in incoming_ch.iter().enumerate().take(BACKEND_MAX_CHANNELS) {
            if !arr.is_empty() {
                self.ensure_channel(c);
                active_channels.push(c);
            }
        }
        for c in 0..ch_n {
            self.ensure_channel(c);
        }

        for (i, &ts) in timestamps_ms.iter().enumerate() {
            let slot = self.head;
            self.timestamps[slot] = ts;
            for &c in &active_channels {
                self.channels[c][slot] = incoming_ch[c].get(i).copied().unwrap_or(0.0);
            }
            for (c, ch_buf) in self.channels.iter_mut().enumerate().take(ch_n) {
                if incoming_ch.get(c).map(|a| a.is_empty()).unwrap_or(true) {
                    ch_buf[slot] = 0.0;
                }
            }
            self.head = (slot + 1) % BACKEND_RING_CAP;
            if self.count < BACKEND_RING_CAP {
                self.count += 1;
            }
            self.total_seq = self.total_seq.saturating_add(1);
        }
    }

    /// Collects chronological indices inside the ring matching `last_ms` and capped at `max_frames`.
    fn collect_indices(&self, last_ms: Option<f64>, max_frames: Option<usize>) -> (Vec<usize>, bool) {
        if self.count == 0 {
            return (Vec::new(), false);
        }
        let oldest = (self.head + BACKEND_RING_CAP - self.count) % BACKEND_RING_CAP;
        let latest_slot = (self.head + BACKEND_RING_CAP - 1) % BACKEND_RING_CAP;
        let latest_ts = self.timestamps[latest_slot];

        let mut start_logical = 0usize;
        if let Some(ms) = last_ms.filter(|v| v.is_finite() && *v > 0.0) {
            let cutoff = latest_ts - ms;
            // Binary search earliest frame >= cutoff
            let mut lo = 0usize;
            let mut hi = self.count - 1;
            start_logical = self.count - 1;
            while lo <= hi {
                let mid = (lo + hi) / 2;
                let slot = (oldest + mid) % BACKEND_RING_CAP;
                if self.timestamps[slot] >= cutoff {
                    start_logical = mid;
                    if mid == 0 {
                        break;
                    }
                    hi = mid - 1;
                } else {
                    lo = mid + 1;
                }
            }
        }

        let available = self.count.saturating_sub(start_logical);
        let mut truncated = false;
        let effective_start = if let Some(cap) = max_frames {
            if available > cap {
                truncated = true;
                self.count - cap
            } else {
                start_logical
            }
        } else {
            start_logical
        };

        let len = self.count - effective_start;
        let mut slots = Vec::with_capacity(len);
        for logical in effective_start..self.count {
            slots.push((oldest + logical) % BACKEND_RING_CAP);
        }
        (slots, truncated)
    }
}

#[derive(Default)]
struct SafetyGate {
    config: AgentBridgeConfig,
    estop_locked: bool,
    last_tx_at: Option<Instant>,
    workspace: WorkspaceSyncPayload,
    pending: Option<PendingApproval>,
}

struct PendingApproval {
    view: PendingAgentActionView,
    responder: Sender<bool>,
}

pub struct AgentSharedState {
    ring: RwLock<CaptureRing>,
    stream_hub: Arc<StreamHub>,
    raw_rx: Mutex<VecDeque<u8>>,
    logs: Mutex<VecDeque<AgentLogEntry>>,
    segments: Mutex<Vec<DataSegmentMeta>>,
    next_segment_id: AtomicU64,
    gate: Mutex<SafetyGate>,
    action_seq: AtomicU64,
    dump_seq: AtomicU64,
    started_at: Instant,
}

impl Default for AgentSharedState {
    fn default() -> Self {
        Self {
            ring: RwLock::new(CaptureRing::default()),
            stream_hub: Arc::new(StreamHub::default()),
            raw_rx: Mutex::new(VecDeque::with_capacity(BACKEND_RAW_HEX_CAP)),
            logs: Mutex::new(VecDeque::with_capacity(BACKEND_LOG_CAP)),
            segments: Mutex::new(Vec::new()),
            next_segment_id: AtomicU64::new(1),
            gate: Mutex::new(SafetyGate::default()),
            action_seq: AtomicU64::new(1),
            dump_seq: AtomicU64::new(1),
            started_at: Instant::now(),
        }
    }
}

impl AgentSharedState {
    pub fn subscribe_stream(&self) -> OwnedStreamSubscription {
        self.stream_hub.subscribe_arc()
    }

    pub fn stream_handshake_meta(&self) -> Value {
        let (conn, det_ch, total_seq) = match self.ring.read() {
            Ok(r) => (r.connection.clone(), r.detected_channels, r.total_seq),
            Err(_) => (ConnectionSnapshot::default(), 0, 0),
        };
        let ch_count = det_ch.max(1);
        let channels = self
            .channel_meta_infos(ch_count)
            .into_iter()
            .map(|c| {
                let label = if c.alias.trim().is_empty() {
                    format!("CH{}", c.index)
                } else {
                    c.alias.trim().to_string()
                };
                serde_json::json!({ "index": c.index, "label": label, "unit": c.unit.trim() })
            })
            .collect::<Vec<_>>();
        serde_json::json!({
            "type": "meta",
            "protocol": conn.protocol,
            "sourceKind": conn.source_kind,
            "sampleRateHz": conn.sample_rate_hz,
            "channelCount": ch_count,
            "nextSeq": total_seq,
            "channels": channels,
        })
    }
    pub fn on_connect(&self, conn: ConnectionSnapshot) {
        if let Ok(mut ring) = self.ring.write() {
            ring.clear_samples();
            ring.connection = conn;
        }
        if let Ok(mut raw) = self.raw_rx.lock() {
            raw.clear();
        }
        self.clear_segments();
    }

    pub fn on_disconnect(&self) {
        if let Ok(mut ring) = self.ring.write() {
            ring.connection.connected = false;
            ring.frame_rate_hz = 0.0;
            ring.rx_bytes_per_sec = 0.0;
        }
    }

    pub fn update_timebase(&self, timebase_mode: Option<&str>, sample_rate_hz: Option<f32>) {
        if let Ok(mut ring) = self.ring.write() {
            if let Some(mode) = timebase_mode {
                ring.connection.timebase_mode = mode.to_string();
            }
            if let Some(hz) = sample_rate_hz {
                if hz.is_finite() && hz >= 1.0 {
                    ring.connection.sample_rate_hz = hz;
                }
            }
        }
    }

    pub fn reset_metrics(&self) {
        if let Ok(mut ring) = self.ring.write() {
            ring.metrics = ControlMetrics::default();
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn push_batch(
        &self,
        timestamps_ms: &[f64],
        channels: &[Vec<f32>],
        channel_count: usize,
        metrics: ControlMetrics,
        frame_rate_hz: f32,
        dropped_frames: u64,
        rx_bytes_per_sec: f32,
    ) {
        let first_seq = if let Ok(mut ring) = self.ring.write() {
            let seq = ring.total_seq;
            ring.push_batch(
                timestamps_ms,
                channels,
                channel_count,
                metrics,
                frame_rate_hz,
                dropped_frames,
                rx_bytes_per_sec,
            );
            Some(seq)
        } else {
            None
        };

        if let Some(seq) = first_seq {
            if !timestamps_ms.is_empty() && self.stream_hub.has_subscribers() {
                let batch = Arc::new(StreamBatch {
                    first_seq: seq,
                    channel_count: channel_count.clamp(1, BACKEND_MAX_CHANNELS),
                    timestamps_ms: timestamps_ms.to_vec(),
                    channels: channels.to_vec(),
                });
                self.stream_hub.publish(batch);
            }
        }
    }

    pub fn push_raw_rx(&self, bytes: &[u8]) {
        if bytes.is_empty() {
            return;
        }
        if let Ok(mut raw) = self.raw_rx.lock() {
            let take = if bytes.len() > BACKEND_RAW_HEX_CAP {
                &bytes[bytes.len() - BACKEND_RAW_HEX_CAP..]
            } else {
                bytes
            };
            let overflow = (raw.len() + take.len()).saturating_sub(BACKEND_RAW_HEX_CAP);
            for _ in 0..overflow {
                raw.pop_front();
            }
            raw.extend(take.iter().copied());
        }
    }

    pub fn push_log(&self, level: &str, message: impl Into<String>) {
        let entry = AgentLogEntry {
            ts_ms: self.started_at.elapsed().as_millis() as u64,
            level: level.to_string(),
            message: message.into(),
        };
        if let Ok(mut logs) = self.logs.lock() {
            if logs.len() >= BACKEND_LOG_CAP {
                logs.pop_front();
            }
            logs.push_back(entry);
        }
    }

    pub fn set_config(&self, cfg: AgentBridgeConfig) {
        if let Ok(mut gate) = self.gate.lock() {
            if cfg.tx_policy != AgentTxPolicy::Disabled {
                gate.estop_locked = false;
            }
            gate.config = cfg;
        }
    }

    pub fn config(&self) -> AgentBridgeConfig {
        self.gate
            .lock()
            .map(|g| g.config.clone())
            .unwrap_or_default()
    }

    pub fn status_with_runtime(
        &self,
        running: bool,
        bound_port: Option<u16>,
        token: Option<String>,
        discovery_path: Option<String>,
        port_fallback: bool,
    ) -> AgentBridgeStatus {
        let gate = self.gate.lock();
        match gate {
            Ok(g) => AgentBridgeStatus {
                running,
                port: bound_port.unwrap_or(g.config.port),
                tx_policy: g.config.tx_policy,
                estop_locked: g.estop_locked,
                pending_action: g.pending.as_ref().map(|p| p.view.clone()),
                token,
                discovery_path,
                port_fallback,
            },
            Err(_) => AgentBridgeStatus {
                running,
                port: bound_port.unwrap_or(17420),
                tx_policy: AgentTxPolicy::Disabled,
                estop_locked: false,
                pending_action: None,
                token,
                discovery_path,
                port_fallback,
            },
        }
    }

    pub fn status(&self, running: bool) -> AgentBridgeStatus {
        self.status_with_runtime(running, None, None, None, false)
    }

    pub fn sync_workspace(&self, payload: WorkspaceSyncPayload) {
        if let Ok(mut gate) = self.gate.lock() {
            gate.workspace = payload;
        }
    }

    pub fn sessions_dir(&self) -> Option<String> {
        self.gate
            .lock()
            .ok()
            .map(|g| g.workspace.sessions_dir.clone())
            .filter(|s| !s.trim().is_empty())
    }

    pub fn channel_meta_infos(&self, count: usize) -> Vec<ChannelMetaInfo> {
        let gate = self.gate.lock();
        let (aliases, units) = match gate {
            Ok(g) => (
                g.workspace.channel_aliases.clone(),
                g.workspace.channel_units.clone(),
            ),
            Err(_) => (HashMap::new(), HashMap::new()),
        };
        (0..count.min(BACKEND_MAX_CHANNELS))
            .map(|i| ChannelMetaInfo {
                index: i,
                alias: aliases.get(&i).cloned().unwrap_or_default(),
                unit: units.get(&i).cloned().unwrap_or_default(),
            })
            .collect()
    }

    pub fn get_status_json(&self, rec_status: RecordingStatus) -> Value {
        let (conn, det_ch, count, fps, drop, rx_bps, metrics) = match self.ring.read() {
            Ok(r) => (
                r.connection.clone(),
                r.detected_channels,
                r.count,
                r.frame_rate_hz,
                r.dropped_frames,
                r.rx_bytes_per_sec,
                r.metrics.clone(),
            ),
            Err(_) => (
                ConnectionSnapshot::default(),
                0,
                0,
                0.0,
                0,
                0.0,
                ControlMetrics::default(),
            ),
        };

        let (
            tx_policy,
            estop_locked,
            max_step_ratio,
            min_cooldown_ms,
            sliders,
            commands,
            channels,
            sessions_dir,
        ) = match self.gate.lock() {
            Ok(g) => {
                let ch_count = det_ch.max(1);
                let ch_list: Vec<Value> = (0..ch_count)
                    .map(|i| {
                        let alias = g
                            .workspace
                            .channel_aliases
                            .get(&i)
                            .map(|s| s.trim())
                            .filter(|s| !s.is_empty())
                            .map(|s| s.to_string())
                            .unwrap_or_else(|| format!("CH{i}"));
                        let unit = g
                            .workspace
                            .channel_units
                            .get(&i)
                            .map(|s| s.trim().to_string())
                            .unwrap_or_default();
                        serde_json::json!({ "index": i, "label": alias, "unit": unit })
                    })
                    .collect();
                let sliders: Vec<Value> = g
                    .workspace
                    .sliders
                    .iter()
                    .map(|s| {
                        serde_json::json!({
                            "name": s.name,
                            "val": s.val,
                            "min": s.min,
                            "max": s.max,
                            "step": s.step,
                            "digits": s.digits,
                        })
                    })
                    .collect();
                let cmds: Vec<Value> = g
                    .workspace
                    .commands
                    .iter()
                    .map(|c| {
                        serde_json::json!({
                            "name": c.name,
                            "mode": c.mode,
                            "payload": c.payload,
                        })
                    })
                    .collect();
                let base = resolve_sessions_base_dir(
                    Some(g.workspace.sessions_dir.as_str()).filter(|s| !s.trim().is_empty()),
                );
                (
                    g.config.tx_policy,
                    g.estop_locked,
                    g.config.max_step_ratio,
                    g.config.min_cooldown_ms,
                    sliders,
                    cmds,
                    ch_list,
                    base.to_string_lossy().into_owned(),
                )
            }
            Err(_) => (
                AgentTxPolicy::Disabled,
                false,
                0.25,
                300,
                Vec::new(),
                Vec::new(),
                Vec::new(),
                String::new(),
            ),
        };

        serde_json::json!({
            "connected": conn.connected,
            "sourceKind": conn.source_kind,
            "endpoint": conn.endpoint,
            "protocol": conn.protocol,
            "serialFraming": {
                "baudRate": conn.baud_rate,
                "dataBits": conn.data_bits,
                "parity": conn.parity,
                "stopBits": conn.stop_bits,
                "flowControl": conn.flow_control,
            },
            "timebaseMode": conn.timebase_mode,
            "nominalSampleRateHz": conn.sample_rate_hz,
            "detectedChannels": det_ch,
            "bufferedFrames": count,
            "frameRateHz": fps,
            "droppedFrames": drop,
            "rxBytesPerSec": rx_bps,
            "metrics": metrics,
            "recording": rec_status,
            "sessionsDir": sessions_dir,
            "channels": channels,
            "agentSafety": {
                "txPolicy": tx_policy,
                "estopLocked": estop_locked,
                "maxStepRatio": max_step_ratio,
                "minCooldownMs": min_cooldown_ms,
                "whitelistSliders": sliders,
                "whitelistCommands": commands,
            }
        })
    }

    pub fn get_raw_window(
        &self,
        channels: Option<Vec<usize>>,
        last_ms: Option<f64>,
        since_seq: Option<u64>,
        max_frames: usize,
    ) -> Value {
        let cap = max_frames.clamp(1, 2000);
        let (aliases, units) = self
            .gate
            .lock()
            .map(|g| {
                (
                    g.workspace.channel_aliases.clone(),
                    g.workspace.channel_units.clone(),
                )
            })
            .unwrap_or_default();

        let ring = match self.ring.read() {
            Ok(r) => r,
            Err(_) => {
                return serde_json::json!({
                    "channels": [],
                    "timestampsMs": [],
                    "values": [],
                    "returnedFrames": 0,
                    "totalBufferedFrames": 0,
                    "nextSeq": 0,
                    "missedFrames": 0,
                    "truncated": false
                });
            }
        };

        let ch_count = ring.detected_channels.clamp(1, BACKEND_MAX_CHANNELS);
        let selected: Vec<usize> = match channels {
            Some(list) if !list.is_empty() => list
                .into_iter()
                .filter(|&c| c < BACKEND_MAX_CHANNELS)
                .collect(),
            _ => (0..ch_count).collect(),
        };

        let (slots, truncated, next_seq, missed_frames) = if let Some(req_seq) = since_seq {
            let earliest_seq = ring.total_seq.saturating_sub(ring.count as u64);
            if req_seq >= ring.total_seq || ring.count == 0 {
                (Vec::new(), false, ring.total_seq, 0u64)
            } else {
                let oldest = (ring.head + BACKEND_RING_CAP - ring.count) % BACKEND_RING_CAP;
                let (start_logical, missed, base_seq) = if req_seq < earliest_seq {
                    (0usize, earliest_seq - req_seq, earliest_seq)
                } else {
                    ((req_seq - earliest_seq) as usize, 0u64, req_seq)
                };
                let avail = ring.count.saturating_sub(start_logical);
                let take = avail.min(cap);
                let mut out_slots = Vec::with_capacity(take);
                for logical in start_logical..(start_logical + take) {
                    out_slots.push((oldest + logical) % BACKEND_RING_CAP);
                }
                (
                    out_slots,
                    avail > take,
                    base_seq.saturating_add(take as u64),
                    missed,
                )
            }
        } else {
            let (s, trunc) = ring.collect_indices(last_ms, Some(cap));
            (s, trunc, ring.total_seq, 0u64)
        };

        let mut timestamps_ms = Vec::with_capacity(slots.len());
        let mut values: Vec<Vec<f32>> = selected
            .iter()
            .map(|_| Vec::with_capacity(slots.len()))
            .collect();

        for &slot in &slots {
            timestamps_ms.push(ring.timestamps[slot]);
            for (out_idx, &ch_idx) in selected.iter().enumerate() {
                values[out_idx].push(
                    ring.channels
                        .get(ch_idx)
                        .and_then(|arr| arr.get(slot))
                        .copied()
                        .unwrap_or(0.0),
                );
            }
        }

        let ch_meta: Vec<Value> = selected
            .iter()
            .map(|&idx| {
                let label = aliases
                    .get(&idx)
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| format!("CH{idx}"));
                let unit = units
                    .get(&idx)
                    .map(|s| s.trim().to_string())
                    .unwrap_or_default();
                serde_json::json!({ "index": idx, "label": label, "unit": unit })
            })
            .collect();

        serde_json::json!({
            "channels": ch_meta,
            "timestampsMs": timestamps_ms,
            "values": values,
            "returnedFrames": slots.len(),
            "totalBufferedFrames": ring.count,
            "nextSeq": next_seq,
            "missedFrames": missed_frames,
            "truncated": truncated,
        })
    }

    pub fn get_raw_hex(&self, limit_bytes: usize) -> Value {
        let cap = limit_bytes.clamp(1, 4096);
        let slice: Vec<u8> = match self.raw_rx.lock() {
            Ok(buf) => {
                let skip = buf.len().saturating_sub(cap);
                buf.iter().skip(skip).copied().collect()
            }
            Err(_) => Vec::new(),
        };

        let hex = slice
            .iter()
            .map(|b| format!("{b:02X}"))
            .collect::<Vec<_>>()
            .join(" ");
        let ascii: String = slice
            .iter()
            .map(|&b| {
                if (32..=126).contains(&b) {
                    b as char
                } else {
                    '.'
                }
            })
            .collect();

        serde_json::json!({
            "byteCount": slice.len(),
            "hex": hex,
            "ascii": ascii,
        })
    }

    pub fn get_logs(&self, limit: usize, pattern: Option<&str>) -> Value {
        let cap = limit.clamp(1, 500);
        let entries: Vec<AgentLogEntry> = match self.logs.lock() {
            Ok(q) => q.iter().cloned().collect(),
            Err(_) => Vec::new(),
        };

        let filtered: Vec<AgentLogEntry> = if let Some(pat) = pattern.map(str::trim).filter(|s| !s.is_empty()) {
            if let Ok(re) = Regex::new(pat) {
                entries
                    .into_iter()
                    .filter(|e| re.is_match(&e.message) || re.is_match(&e.level))
                    .collect()
            } else {
                let lower = pat.to_ascii_lowercase();
                entries
                    .into_iter()
                    .filter(|e| e.message.to_ascii_lowercase().contains(&lower))
                    .collect()
            }
        } else {
            entries
        };

        let skip = filtered.len().saturating_sub(cap);
        let tail: Vec<AgentLogEntry> = filtered.into_iter().skip(skip).collect();

        serde_json::json!({
            "count": tail.len(),
            "logs": tail,
        })
    }

    pub fn dump_snapshot(
        &self,
        format: &str,
        last_ms: Option<f64>,
        override_dir: Option<&str>,
    ) -> Result<Value, AppError> {
        let fmt = format.trim().to_ascii_lowercase();
        if !matches!(fmt.as_str(), "csv" | "mcap" | "bin") {
            return Err(AppError::Message(format!(
                "不支持的快照格式 `{format}`，请使用 csv / mcap / bin"
            )));
        }

        let custom_dir = override_dir.map(str::to_string).or_else(|| self.sessions_dir());
        let base = resolve_sessions_base_dir(custom_dir.as_deref());
        let dump_dir = base.join("_agent_dumps");
        fs::create_dir_all(&dump_dir)?;

        let (date_str, time_str, _) = utc_now_parts();
        let seq = self.dump_seq.fetch_add(1, Ordering::Relaxed);
        let file_name = format!("dump_{date_str}_{time_str}_{seq}.{fmt}");
        let full_path = dump_dir.join(file_name);

        if fmt == "bin" {
            let bytes: Vec<u8> = self
                .raw_rx
                .lock()
                .map(|b| b.iter().copied().collect())
                .unwrap_or_default();
            fs::write(&full_path, &bytes)?;
            return Ok(serde_json::json!({
                "path": full_path.to_string_lossy().into_owned(),
                "format": "bin",
                "frames": 0,
                "bytes": bytes.len(),
            }));
        }

        let (aliases, units) = self
            .gate
            .lock()
            .map(|g| {
                (
                    g.workspace.channel_aliases.clone(),
                    g.workspace.channel_units.clone(),
                )
            })
            .unwrap_or_default();

        let (ch_count, rows): (usize, Vec<(f64, Vec<f32>)>) = {
            let ring = self
                .ring
                .read()
                .map_err(|_| AppError::Message("Capture ring lock poisoned".into()))?;
            let ch_n = ring.detected_channels.clamp(1, BACKEND_MAX_CHANNELS);
            let (slots, _) = ring.collect_indices(last_ms, None);
            let mut out = Vec::with_capacity(slots.len());
            for slot in slots {
                let mut vals = Vec::with_capacity(ch_n);
                for ch_buf in ring.channels.iter().take(ch_n) {
                    vals.push(ch_buf.get(slot).copied().unwrap_or(0.0));
                }
                out.push((ring.timestamps[slot], vals));
            }
            (ch_n, out)
        };

        let ch_infos: Vec<ChannelMetaInfo> = (0..ch_count)
            .map(|i| ChannelMetaInfo {
                index: i,
                alias: aliases.get(&i).cloned().unwrap_or_default(),
                unit: units.get(&i).cloned().unwrap_or_default(),
            })
            .collect();

        if fmt == "csv" {
            let file = File::create(&full_path)?;
            let mut bw = BufWriter::new(file);
            write!(bw, "time_s")?;
            for c in &ch_infos {
                let name = if c.alias.trim().is_empty() {
                    format!("CH{}", c.index)
                } else {
                    c.alias.trim().to_string()
                };
                if c.unit.trim().is_empty() {
                    write!(bw, ",{}", escape_csv(&name))?;
                } else {
                    write!(bw, ",{}", escape_csv(&format!("{name} ({})", c.unit.trim())))?;
                }
            }
            writeln!(bw)?;

            let t0 = rows.first().map(|(t, _)| *t).unwrap_or(0.0);
            for (t_ms, vals) in &rows {
                write!(bw, "{}", (t_ms - t0) / 1000.0)?;
                for v in vals {
                    let clean = if v.is_finite() { *v } else { 0.0 };
                    write!(bw, ",{clean}")?;
                }
                writeln!(bw)?;
            }
            bw.flush()?;
        } else {
            let conn = self
                .ring
                .read()
                .map(|r| r.connection.clone())
                .unwrap_or_default();
            let file = File::create(&full_path)?;
            let mut writer = new_zstd_mcap_writer(BufWriter::new(file))?;
            let schema_json = build_telemetry_schema(&ch_infos);
            let schema_id = writer
                .add_schema("seria.TelemetryFrame", "jsonschema", schema_json.as_bytes())
                .map_err(|e| AppError::Message(format!("写入 MCAP schema 失败: {e}")))?;
            let ch_id = writer
                .add_channel(schema_id, "/seria/telemetry", "json", &BTreeMap::new())
                .map_err(|e| AppError::Message(format!("添加 MCAP 通道失败: {e}")))?;
            let alias_keys = build_unique_alias_keys(&ch_infos);

            let start_ns = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos().min(u64::MAX as u128) as u64)
                .unwrap_or(0);
            let t0 = rows.first().map(|(t, _)| *t).unwrap_or(0.0);
            let mut last_ns = start_ns;
            for (seq_i, (t_ms, vals)) in rows.iter().enumerate() {
                let rel_t_ms = if t_ms.is_finite() {
                    (*t_ms - t0).max(0.0)
                } else {
                    0.0
                };
                let log_ns = start_ns
                    .saturating_add((rel_t_ms * 1_000_000.0).round() as u64)
                    .max(last_ns);
                last_ns = log_ns;
                let payload = encode_frame_json(rel_t_ms, seq_i as u32, vals, &alias_keys);
                let header = MessageHeader {
                    channel_id: ch_id,
                    sequence: seq_i as u32,
                    log_time: log_ns,
                    publish_time: log_ns,
                };
                writer
                    .write_to_known_channel(&header, payload.as_bytes())
                    .map_err(|e| AppError::Message(format!("MCAP 写入失败: {e}")))?;
            }

            let mut md_fields = BTreeMap::new();
            md_fields.insert("schemaVersion".to_string(), "1.0".to_string());
            md_fields.insert(
                "source".to_string(),
                serde_json::json!({
                    "sourceKind": conn.source_kind,
                    "endpoint": conn.endpoint,
                    "protocol": conn.protocol,
                    "timebaseMode": conn.timebase_mode,
                    "nominalRateHz": conn.sample_rate_hz,
                })
                .to_string(),
            );
            md_fields.insert(
                "channels".to_string(),
                serde_json::to_string(&ch_infos).unwrap_or_default(),
            );
            md_fields.insert(
                "quality".to_string(),
                serde_json::json!({ "totalFrames": rows.len(), "snapshot": true }).to_string(),
            );
            md_fields.insert("markers".to_string(), "[]".to_string());
            writer
                .write_metadata(&Metadata {
                    name: "seria.session".to_string(),
                    metadata: md_fields,
                })
                .map_err(|e| AppError::Message(format!("写入 MCAP 元数据失败: {e}")))?;
            writer
                .finish()
                .map_err(|e| AppError::Message(format!("MCAP 关闭失败: {e}")))?;
        }

        let byte_len = fs::metadata(&full_path).map(|m| m.len()).unwrap_or(0);
        Ok(serde_json::json!({
            "path": full_path.to_string_lossy().into_owned(),
            "format": fmt,
            "frames": rows.len(),
            "bytes": byte_len,
        }))
    }

    pub fn prepare_slider_tx(
        &self,
        name: &str,
        value: f64,
        reason: &str,
    ) -> Result<(AgentTxPolicy, PreparedTx), AppError> {
        if !value.is_finite() {
            return Err(AppError::Message("目标值必须是有限数值".into()));
        }
        let connected = self.ring.read().map(|r| r.connection.connected).unwrap_or(false);
        if !connected {
            return Err(AppError::NotConnected);
        }

        let gate = self
            .gate
            .lock()
            .map_err(|_| AppError::Message("Safety gate lock poisoned".into()))?;

        if gate.estop_locked {
            return Err(AppError::Message(
                "E-STOP 已触发熔断锁死 Agent 下发，请在桌面端重新手动解锁策略".into(),
            ));
        }
        if gate.config.tx_policy == AgentTxPolicy::Disabled {
            return Err(AppError::Message(
                "当前为只读安全模式 (txPolicy=disabled)，请在设置 → Agent 桥接中解锁".into(),
            ));
        }
        if let Some(last) = gate.last_tx_at {
            let elapsed = last.elapsed().as_millis() as u64;
            if elapsed < gate.config.min_cooldown_ms {
                return Err(AppError::Message(format!(
                    "触发最小发送冷却保护 ({elapsed}ms < {}ms)",
                    gate.config.min_cooldown_ms
                )));
            }
        }

        let slider = gate
            .workspace
            .sliders
            .iter()
            .find(|s| s.name == name)
            .ok_or_else(|| AppError::Message(format!("未在控制面板白名单中找到滑块 `{name}`")))?;

        if value < slider.min - 1e-9 || value > slider.max + 1e-9 {
            return Err(AppError::Message(format!(
                "目标值 {value} 超出滑块 `{name}` 允许区间 [{}..{}]",
                slider.min, slider.max
            )));
        }

        let clamped = value.clamp(slider.min, slider.max);
        let span = slider.max - slider.min;
        if span > 0.0 {
            let max_delta = span * gate.config.max_step_ratio.clamp(0.01, 1.0);
            let delta = (clamped - slider.val).abs();
            if delta > max_delta + 1e-9 {
                return Err(AppError::Message(format!(
                    "单步变动 {delta:.4} 超过安全上限 {max_delta:.4} (maxStepRatio={:.0}%)",
                    gate.config.max_step_ratio * 100.0
                )));
            }
        }

        let payload = render_template_preview(
            &slider.template,
            &slider.name,
            clamped,
            slider.digits.min(8),
            &slider.mode,
        )?;

        Ok((
            gate.config.tx_policy,
            PreparedTx {
                slider_id: Some(slider.id.clone()),
                kind: "slider",
                target_name: slider.name.clone(),
                current_val: Some(slider.val),
                requested_val: Some(clamped),
                payload,
                mode: slider.mode.clone(),
                line_ending: slider.line_ending.clone(),
                checksum: slider.checksum,
                reason: reason.to_string(),
            },
        ))
    }

    pub fn prepare_command_tx(
        &self,
        name: &str,
        reason: &str,
    ) -> Result<(AgentTxPolicy, PreparedTx), AppError> {
        let connected = self.ring.read().map(|r| r.connection.connected).unwrap_or(false);
        if !connected {
            return Err(AppError::NotConnected);
        }

        let gate = self
            .gate
            .lock()
            .map_err(|_| AppError::Message("Safety gate lock poisoned".into()))?;

        if gate.estop_locked {
            return Err(AppError::Message(
                "E-STOP 已触发熔断锁死 Agent 下发，请在桌面端重新手动解锁策略".into(),
            ));
        }
        if gate.config.tx_policy == AgentTxPolicy::Disabled {
            return Err(AppError::Message(
                "当前为只读安全模式 (txPolicy=disabled)，请在设置 → Agent 桥接中解锁".into(),
            ));
        }
        if let Some(last) = gate.last_tx_at {
            let elapsed = last.elapsed().as_millis() as u64;
            if elapsed < gate.config.min_cooldown_ms {
                return Err(AppError::Message(format!(
                    "触发最小发送冷却保护 ({elapsed}ms < {}ms)",
                    gate.config.min_cooldown_ms
                )));
            }
        }

        let cmd = gate
            .workspace
            .commands
            .iter()
            .find(|c| c.name == name)
            .ok_or_else(|| AppError::Message(format!("未在快捷指令白名单中找到 `{name}`")))?;

        Ok((
            gate.config.tx_policy,
            PreparedTx {
                slider_id: None,
                kind: "command",
                target_name: cmd.name.clone(),
                current_val: None,
                requested_val: None,
                payload: cmd.payload.clone(),
                mode: cmd.mode.clone(),
                line_ending: cmd.line_ending.clone(),
                checksum: cmd.checksum,
                reason: reason.to_string(),
            },
        ))
    }

    pub fn request_human_approval(
        &self,
        tx: &PreparedTx,
        emitter: Option<&dyn UiEventEmitter>,
    ) -> Result<bool, AppError> {
        let id = format!(
            "act_{}_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0),
            self.action_seq.fetch_add(1, Ordering::Relaxed)
        );
        let view = PendingAgentActionView {
            id: id.clone(),
            kind: tx.kind.to_string(),
            target_name: tx.target_name.clone(),
            current_val: tx.current_val,
            requested_val: tx.requested_val,
            preview_payload: tx.payload.clone(),
            reason: tx.reason.clone(),
        };

        let (resp_tx, resp_rx) = bounded::<bool>(1);
        {
            let mut gate = self
                .gate
                .lock()
                .map_err(|_| AppError::Message("Safety gate lock poisoned".into()))?;
            if gate.pending.is_some() {
                return Err(AppError::Message(
                    "已有另一条 Agent 下发请求正在等待人工确认".into(),
                ));
            }
            gate.pending = Some(PendingApproval {
                view: view.clone(),
                responder: resp_tx,
            });
        }

        if let Some(em) = emitter {
            em.emit_event(
                "agent-action-request",
                serde_json::to_value(&view).unwrap_or(Value::Null),
            );
        }

        let approved = resp_rx.recv_timeout(Duration::from_secs(60)).unwrap_or(false);

        if let Ok(mut gate) = self.gate.lock() {
            if gate
                .pending
                .as_ref()
                .is_some_and(|p| p.view.id == id)
            {
                gate.pending = None;
            }
        }
        Ok(approved)
    }

    pub fn resolve_pending_action(&self, id: &str, approved: bool) -> Result<(), AppError> {
        let mut gate = self
            .gate
            .lock()
            .map_err(|_| AppError::Message("Safety gate lock poisoned".into()))?;
        let pending = gate
            .pending
            .take()
            .ok_or_else(|| AppError::Message("当前没有待确认的 Agent 请求".into()))?;
        if pending.view.id != id {
            let view_id = pending.view.id.clone();
            gate.pending = Some(pending);
            return Err(AppError::Message(format!(
                "请求 ID 不匹配 (当前等待 {view_id})"
            )));
        }
        let _ = pending.responder.send(approved);
        Ok(())
    }

    pub fn mark_tx_executed(&self, tx: &PreparedTx, emitter: Option<&dyn UiEventEmitter>) {
        if let Ok(mut gate) = self.gate.lock() {
            gate.last_tx_at = Some(Instant::now());
            if let (Some(sid), Some(val)) = (&tx.slider_id, tx.requested_val) {
                if let Some(sl) = gate.workspace.sliders.iter_mut().find(|s| &s.id == sid) {
                    sl.val = val;
                }
                if let Some(em) = emitter {
                    em.emit_event(
                        "agent-slider-updated",
                        serde_json::json!({ "id": sid, "val": val }),
                    );
                }
            }
        }

        let log_msg = if let Some(val) = tx.requested_val {
            format!(
                "[AGENT TX] slider `{}` -> {val} ({}) | payload: {}",
                tx.target_name, tx.reason, tx.payload
            )
        } else {
            format!(
                "[AGENT TX] command `{}` ({}) | payload: {}",
                tx.target_name, tx.reason, tx.payload
            )
        };
        self.push_log("INFO", &log_msg);
        if let Some(em) = emitter {
            em.emit_event(
                "agent-tx-log",
                serde_json::json!({ "level": "INFO", "message": log_msg }),
            );
        }
    }

    pub fn lock_by_estop(&self, emitter: Option<&dyn UiEventEmitter>) {
        if let Ok(mut gate) = self.gate.lock() {
            gate.estop_locked = true;
            gate.config.tx_policy = AgentTxPolicy::Disabled;
            if let Some(pending) = gate.pending.take() {
                let _ = pending.responder.send(false);
            }
        }
        self.push_log("ERR", "[AGENT SAFETY] E-STOP triggered -> Agent TX locked");
        if let Some(em) = emitter {
            em.emit_event("agent-policy-locked", serde_json::json!({ "locked": true }));
        }
    }

    pub fn unlock_estop(&self, emitter: Option<&dyn UiEventEmitter>) {
        if let Ok(mut gate) = self.gate.lock() {
            gate.estop_locked = false;
        }
        self.push_log("INFO", "[AGENT SAFETY] E-STOP lock cleared");
        if let Some(em) = emitter {
            em.emit_event("agent-policy-locked", serde_json::json!({ "locked": false }));
        }
    }

    pub fn is_estop_locked(&self) -> bool {
        self.gate.lock().map(|g| g.estop_locked).unwrap_or(false)
    }

    pub fn latest_timestamp_and_seq(&self) -> (f64, u64) {
        match self.ring.read() {
            Ok(r) if r.count > 0 => {
                let latest_slot = (r.head + BACKEND_RING_CAP - 1) % BACKEND_RING_CAP;
                (r.timestamps[latest_slot], r.total_seq)
            }
            Ok(r) => (0.0, r.total_seq),
            Err(_) => (0.0, 0),
        }
    }

    pub fn list_segments(&self) -> Vec<DataSegmentMeta> {
        self.segments.lock().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn clear_segments(&self) {
        if let Ok(mut segs) = self.segments.lock() {
            segs.clear();
        }
        self.next_segment_id.store(1, Ordering::Relaxed);
    }

    pub fn replace_segments(&self, segments: Vec<DataSegmentMeta>) {
        let max_id = segments.iter().map(|s| s.id).max().unwrap_or(0);
        if let Ok(mut g) = self.segments.lock() {
            *g = segments;
        }
        if max_id >= self.next_segment_id.load(Ordering::Relaxed) {
            self.next_segment_id.store(max_id + 1, Ordering::Relaxed);
        }
    }

    pub fn split_segment(
        &self,
        label: Option<String>,
        note: Option<String>,
        source: &str,
        at_ms: Option<f64>,
        emitter: Option<&dyn UiEventEmitter>,
    ) -> (DataSegmentMeta, Vec<DataSegmentMeta>, u64) {
        let (latest_t_ms, seq) = self.latest_timestamp_and_seq();
        let split_t = at_ms.filter(|v| v.is_finite()).unwrap_or(latest_t_ms);
        let id = self.next_segment_id.fetch_add(1, Ordering::Relaxed);
        let clean_label = label
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("Seg {id}"));
        let new_seg = DataSegmentMeta {
            id,
            label: clean_label,
            start_ms: split_t,
            end_ms: None,
            excluded: false,
            note: note.unwrap_or_default(),
            source: source.to_string(),
            frame_count: None,
        };
        let all = match self.segments.lock() {
            Ok(mut g) => {
                if let Some(last) = g.iter_mut().rev().find(|s| s.end_ms.is_none()) {
                    last.end_ms = Some(split_t.max(last.start_ms));
                }
                g.push(new_seg.clone());
                g.clone()
            }
            Err(_) => vec![new_seg.clone()],
        };
        if let Some(em) = emitter {
            em.emit_event(
                "segments-updated",
                serde_json::json!({ "segments": all, "activeId": new_seg.id }),
            );
        }
        (new_seg, all, seq)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_segment(
        &self,
        id: u64,
        label: Option<String>,
        note: Option<String>,
        excluded: Option<bool>,
        start_ms: Option<f64>,
        end_ms: Option<Option<f64>>,
        emitter: Option<&dyn UiEventEmitter>,
    ) -> Result<(DataSegmentMeta, Vec<DataSegmentMeta>), AppError> {
        let (updated, all) = {
            let mut g = self
                .segments
                .lock()
                .map_err(|_| AppError::Message("Segment lock poisoned".into()))?;
            let seg = g
                .iter_mut()
                .find(|s| s.id == id)
                .ok_or_else(|| AppError::Message(format!("找不到分段 #{id}")))?;
            if let Some(l) = label.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
                seg.label = l;
            }
            if let Some(n) = note {
                seg.note = n;
            }
            if let Some(ex) = excluded {
                seg.excluded = ex;
            }
            if let Some(st) = start_ms.filter(|v| v.is_finite()) {
                seg.start_ms = st;
            }
            if let Some(en) = end_ms {
                seg.end_ms = en.filter(|v| v.is_finite());
            }
            let out = seg.clone();
            (out, g.clone())
        };
        if let Some(em) = emitter {
            em.emit_event("segments-updated", serde_json::json!({ "segments": all }));
        }
        Ok((updated, all))
    }

    pub fn snapshot_for_export(
        &self,
        channels_opt: Option<&[usize]>,
    ) -> (Vec<f64>, Vec<Vec<f32>>, Vec<ChannelMetaInfo>, f32) {
        let ring = match self.ring.read() {
            Ok(r) => r,
            Err(_) => return (Vec::new(), Vec::new(), Vec::new(), 0.0),
        };
        if ring.count == 0 {
            return (Vec::new(), Vec::new(), Vec::new(), ring.frame_rate_hz);
        }
        let detected = ring.detected_channels.clamp(1, BACKEND_MAX_CHANNELS);
        let selected: Vec<usize> = match channels_opt {
            Some(list) if !list.is_empty() => list
                .iter()
                .copied()
                .filter(|&c| c < BACKEND_MAX_CHANNELS)
                .collect(),
            _ => (0..detected).collect(),
        };
        let oldest = (ring.head + BACKEND_RING_CAP - ring.count) % BACKEND_RING_CAP;
        let mut ts = Vec::with_capacity(ring.count);
        let mut cols: Vec<Vec<f32>> = selected
            .iter()
            .map(|_| Vec::with_capacity(ring.count))
            .collect();
        for logical in 0..ring.count {
            let slot = (oldest + logical) % BACKEND_RING_CAP;
            ts.push(ring.timestamps[slot]);
            for (ci, &ch_idx) in selected.iter().enumerate() {
                let v = ring
                    .channels
                    .get(ch_idx)
                    .and_then(|arr| arr.get(slot))
                    .copied()
                    .unwrap_or(0.0);
                cols[ci].push(if v.is_finite() { v } else { 0.0 });
            }
        }
        let meta_all = self.channel_meta_infos(BACKEND_MAX_CHANNELS);
        let ch_meta: Vec<ChannelMetaInfo> = selected
            .iter()
            .map(|&ch_idx| {
                meta_all
                    .iter()
                    .find(|m| m.index == ch_idx)
                    .cloned()
                    .unwrap_or(ChannelMetaInfo {
                        index: ch_idx,
                        alias: String::new(),
                        unit: String::new(),
                    })
            })
            .collect();
        let rate = if ring.frame_rate_hz > 0.0 {
            ring.frame_rate_hz
        } else {
            ring.connection.sample_rate_hz
        };
        (ts, cols, ch_meta, rate)
    }
}
