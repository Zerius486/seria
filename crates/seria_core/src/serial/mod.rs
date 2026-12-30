pub mod mirror;
pub mod mock;
pub mod ports;

use crate::agent::server::{AgentBridgeServer, AgentHost};
use crate::agent::state::{
    AgentBridgeConfig, AgentBridgeStatus, AgentSharedState, ConnectionSnapshot,
    WorkspaceSyncPayload,
};
use mirror::{UdpMirrorConfig, UdpMirrorManager, UdpMirrorStatus, UdpMirrorTap};
use crate::analytics::derived::{
    DerivedChannelDef, DerivedEvaluator, MAX_DERIVED_CHANNELS, MAX_RAW_CHANNELS,
    TOTAL_STREAM_CHANNELS,
};
use crate::analytics::fft::{FftAnalyzer, FftFrame};
use crate::analytics::{ControlAnalytics, ControlMetrics};
use crate::error::AppError;
use crate::protocol::checksum::{append_checksum, parse_hex_bytes, ChecksumKind};
use crate::protocol::custom_struct::StructSchema;
use crate::protocol::tx_template::render_template_bytes;
use crate::protocol::{FrameDecoder, StreamProtocol};
use crate::recorder::{
    RecordMarker, RecordStartConfig, RecorderManager, RecorderTap, RecordingStatus,
    RecordingSummary,
};
use crate::{TelemetrySink, UiEventEmitter};
use crossbeam_channel::{bounded, Receiver, Sender, TrySendError};
use mock::{MockMode, MockPlant};
use ports::PortInfo;
use serde::{Deserialize, Serialize};
use serialport::{DataBits, FlowControl, Location, Parity, SerialPortInfo, SerialPortType, StopBits};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, ToSocketAddrs, UdpSocket};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Condvar, Mutex,
};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const MAX_STREAM_CHANNELS: usize = MAX_RAW_CHANNELS;
const MAX_HEX_FLUSH_BYTES: usize = 65_536;
const FLUSH_INTERVAL: Duration = Duration::from_micros(8_000);
const METRICS_INTERVAL: Duration = Duration::from_millis(80);
const FFT_INTERVAL: Duration = Duration::from_millis(100);
const HEX_INTERVAL: Duration = Duration::from_millis(40);

fn default_timebase_mode() -> String {
    "fixed_rate".to_string()
}

fn default_sample_rate() -> f32 {
    1000.0
}

fn default_true() -> bool {
    true
}

fn default_data_bits() -> u8 {
    8
}

fn default_parity() -> String {
    "none".to_string()
}

fn default_stop_bits() -> u8 {
    1
}

fn default_flow_control() -> String {
    "none".to_string()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectConfig {
    pub source_kind: String, // "serial" | "udp" | "tcp_server" | "tcp_client" | "mock"
    pub endpoint: String,
    pub baud_rate: u32,
    #[serde(default = "default_data_bits")]
    pub data_bits: u8,
    #[serde(default = "default_parity")]
    pub parity: String,
    #[serde(default = "default_stop_bits")]
    pub stop_bits: u8,
    #[serde(default = "default_flow_control")]
    pub flow_control: String,
    pub protocol: StreamProtocol,
    #[serde(default = "default_timebase_mode")]
    pub timebase_mode: String, // "fixed_rate" | "host_time" | "channel"
    #[serde(default = "default_sample_rate")]
    pub sample_rate_hz: f32,
    #[serde(default)]
    pub timestamp_channel: usize,
    #[serde(default = "default_true")]
    pub auto_reconnect: bool,
    #[serde(default)]
    pub regex_pattern: Option<String>,
    #[serde(default)]
    pub struct_schema: Option<StructSchema>,
    #[serde(default)]
    pub echo_parsed_lines: bool,
    #[serde(default)]
    pub derived_channels: Vec<DerivedChannelDef>,
    #[serde(default)]
    pub dtr: Option<bool>,
    #[serde(default)]
    pub rts: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeriodicTxSpec {
    pub id: String,
    pub payload: String,
    pub mode: String,
    pub line_ending: String,
    pub checksum: ChecksumKind,
    pub interval_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionStateSnapshot {
    pub connected: bool,
    pub source_kind: String,
    pub endpoint: String,
    pub protocol: String,
    pub estop_locked: bool,
    pub active_periodic_ids: Vec<String>,
    pub recording: RecordingStatus,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TelemetryEvent {
    Batch {
        #[serde(rename = "timestampsMs")]
        timestamps_ms: Vec<f64>,
        #[serde(rename = "channelCount")]
        channel_count: usize,
        channels: Vec<Vec<f32>>,
        #[serde(rename = "derivedChannels")]
        derived_channels: Vec<Vec<f32>>,
        metrics: ControlMetrics,
        #[serde(rename = "frameRateHz")]
        frame_rate_hz: f32,
        #[serde(rename = "droppedFrames")]
        dropped_frames: u64,
        #[serde(rename = "rxBytesPerSec")]
        rx_bytes_per_sec: f32,
    },
    Fft {
        frame: FftFrame,
    },
    RawHex {
        bytes: Vec<u8>,
    },
    ChannelNames {
        names: Vec<String>,
    },
    Status {
        state: String,
        message: String,
    },
    Log {
        level: String,
        message: String,
    },
    Disconnected {
        reason: String,
    },
}

enum SerialIoCmd {
    Write(Vec<u8>),
    SetSignals { dtr: Option<bool>, rts: Option<bool> },
}

const SERIAL_CMD_QUEUE_CAP: usize = 256;

#[derive(Clone)]
enum TxSink {
    None,
    Serial {
        cmd_tx: Sender<SerialIoCmd>,
        ready: Arc<AtomicBool>,
    },
    Tcp(Arc<Mutex<Option<TcpStream>>>),
    Udp {
        socket: Arc<UdpSocket>,
        last_peer: Arc<Mutex<Option<SocketAddr>>>,
    },
}

impl TxSink {
    fn write_bytes(&self, data: &[u8]) -> Result<(), AppError> {
        match self {
            Self::None => Ok(()),
            Self::Serial { cmd_tx, ready } => {
                if !ready.load(Ordering::Acquire) {
                    return Err(AppError::Message("串口正在重连中，请稍候".into()));
                }
                match cmd_tx.try_send(SerialIoCmd::Write(data.to_vec())) {
                    Ok(()) => Ok(()),
                    Err(TrySendError::Full(_)) => {
                        Err(AppError::Message("串口发送队列已满，请降低发包频率".into()))
                    }
                    Err(TrySendError::Disconnected(_)) => {
                        Err(AppError::Message("串口 I/O 线程已退出".into()))
                    }
                }
            }
            Self::Tcp(stream_slot) => {
                let mut guard = stream_slot
                    .lock()
                    .map_err(|_| AppError::Message("TCP TX lock poisoned".into()))?;
                if let Some(stream) = guard.as_mut() {
                    stream.write_all(data)?;
                    stream.flush()?;
                    Ok(())
                } else {
                    Err(AppError::Message("当前尚无 TCP 客户端连入".into()))
                }
            }
            Self::Udp { socket, last_peer } => {
                let peer = last_peer
                    .lock()
                    .map_err(|_| AppError::Message("UDP peer lock poisoned".into()))?;
                if let Some(addr) = *peer {
                    socket.send_to(data, addr)?;
                    Ok(())
                } else {
                    Err(AppError::Message("UDP 尚未收到外部数据包，无法回传".into()))
                }
            }
        }
    }

    fn set_control_signals(&self, dtr: Option<bool>, rts: Option<bool>) -> Result<(), AppError> {
        if let Self::Serial { cmd_tx, .. } = self {
            match cmd_tx.try_send(SerialIoCmd::SetSignals { dtr, rts }) {
                Ok(()) => {}
                Err(TrySendError::Full(_)) => {
                    return Err(AppError::Message("串口控制队列已满，请稍后重试".into()));
                }
                Err(TrySendError::Disconnected(_)) => {
                    return Err(AppError::Message("串口 I/O 线程已退出".into()));
                }
            }
        }
        Ok(())
    }
}

struct ActivePeriodicLoop {
    bytes: Vec<u8>,
    interval: Duration,
    next_due: Instant,
}

type PeriodicSendFn = Arc<dyn Fn(&[u8]) -> Result<(), AppError> + Send + Sync>;

struct PeriodicInner {
    loops: HashMap<String, ActivePeriodicLoop>,
    sender: Option<PeriodicSendFn>,
    generation: u64,
    shutdown: bool,
}

struct PeriodicTxManager {
    state: Arc<(Mutex<PeriodicInner>, Condvar)>,
    worker: Mutex<Option<JoinHandle<()>>>,
}

impl Default for PeriodicTxManager {
    fn default() -> Self {
        Self {
            state: Arc::new((
                Mutex::new(PeriodicInner {
                    loops: HashMap::new(),
                    sender: None,
                    generation: 0,
                    shutdown: false,
                }),
                Condvar::new(),
            )),
            worker: Mutex::new(None),
        }
    }
}

impl Drop for PeriodicTxManager {
    fn drop(&mut self) {
        if let Ok(mut inner) = self.state.0.lock() {
            inner.shutdown = true;
            inner.loops.clear();
            inner.sender = None;
            self.state.1.notify_all();
        }
        if let Ok(mut worker) = self.worker.lock() {
            if let Some(h) = worker.take() {
                let _ = h.join();
            }
        }
    }
}

impl PeriodicTxManager {
    fn ensure_worker(&self) {
        let Ok(mut slot) = self.worker.lock() else {
            return;
        };
        if slot.is_some() {
            return;
        }
        let shared = self.state.clone();
        if let Ok(handle) = thread::Builder::new()
            .name("seria-periodic-tx".into())
            .spawn(move || {
                let (lock, cvar) = &*shared;
                loop {
                    let mut due_sends: Vec<(String, Vec<u8>, PeriodicSendFn)> = Vec::new();
                    {
                        let mut guard = match lock.lock() {
                            Ok(g) => g,
                            Err(_) => break,
                        };
                        while guard.loops.is_empty() && !guard.shutdown {
                            guard = match cvar.wait(guard) {
                                Ok(g) => g,
                                Err(_) => return,
                            };
                        }
                        if guard.shutdown {
                            break;
                        }

                        let now = Instant::now();
                        let mut earliest: Option<Instant> = None;
                        let sender_opt = guard.sender.clone();
                        for (id, entry) in guard.loops.iter_mut() {
                            if now >= entry.next_due {
                                if let Some(sender) = sender_opt.clone() {
                                    due_sends.push((id.clone(), entry.bytes.clone(), sender));
                                }
                                entry.next_due = now + entry.interval;
                            }
                            earliest = Some(match earliest {
                                Some(cur) => cur.min(entry.next_due),
                                None => entry.next_due,
                            });
                        }

                        if due_sends.is_empty() {
                            if let Some(deadline) = earliest {
                                let wait = deadline.saturating_duration_since(Instant::now());
                                if !wait.is_zero() {
                                    let _ = cvar.wait_timeout(guard, wait);
                                }
                            }
                            continue;
                        }
                    }

                    let mut drop_ids: Vec<String> = Vec::new();
                    let mut disconnected = false;
                    for (id, bytes, sender) in due_sends {
                        match sender(&bytes) {
                            Ok(()) => {}
                            Err(AppError::NotConnected) => {
                                disconnected = true;
                                break;
                            }
                            Err(_) => {
                                drop_ids.push(id);
                            }
                        }
                    }

                    if disconnected || !drop_ids.is_empty() {
                        if let Ok(mut guard) = lock.lock() {
                            if disconnected {
                                guard.loops.clear();
                                guard.generation = guard.generation.wrapping_add(1);
                            } else {
                                for id in drop_ids {
                                    guard.loops.remove(&id);
                                }
                            }
                        }
                    }
                }
            })
        {
            *slot = Some(handle);
        }
    }

    fn current_generation(&self) -> u64 {
        self.state.0.lock().map(|g| g.generation).unwrap_or(0)
    }

    fn start(
        &self,
        id: String,
        bytes: Vec<u8>,
        interval_ms: u64,
        sender: PeriodicSendFn,
        expected_gen: u64,
    ) {
        if bytes.is_empty() {
            return;
        }
        self.ensure_worker();
        let interval = Duration::from_millis(interval_ms.max(20));
        if let Ok(mut guard) = self.state.0.lock() {
            if guard.shutdown || guard.generation != expected_gen {
                return;
            }
            guard.sender = Some(sender);
            guard.loops.insert(
                id,
                ActivePeriodicLoop {
                    bytes,
                    interval,
                    next_due: Instant::now() + interval,
                },
            );
            self.state.1.notify_all();
        }
    }

    fn stop(&self, id: &str) {
        if let Ok(mut guard) = self.state.0.lock() {
            guard.loops.remove(id);
            self.state.1.notify_all();
        }
    }

    fn stop_all(&self) {
        if let Ok(mut guard) = self.state.0.lock() {
            guard.generation = guard.generation.wrapping_add(1);
            guard.loops.clear();
            self.state.1.notify_all();
        }
    }

    fn active_ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = self
            .state
            .0
            .lock()
            .map(|g| g.loops.keys().cloned().collect())
            .unwrap_or_default();
        ids.sort();
        ids
    }
}

#[derive(Debug, Clone, Copy)]
struct FftConfig {
    enabled: bool,
    channel: usize,
    window_size: usize,
}

impl Default for FftConfig {
    fn default() -> Self {
        Self {
            enabled: false,
            channel: 0,
            window_size: 1024,
        }
    }
}

#[derive(Debug, Clone)]
struct TimebaseConfig {
    timebase_mode: String,
    sample_rate_hz: f32,
    timestamp_channel: usize,
}

impl Default for TimebaseConfig {
    fn default() -> Self {
        Self {
            timebase_mode: "fixed_rate".into(),
            sample_rate_hz: 1000.0,
            timestamp_channel: 0,
        }
    }
}

#[derive(Clone)]
struct RuntimeHandles {
    ch_cfg: Arc<Mutex<(usize, usize)>>,
    ch_dirty: Arc<AtomicBool>,
    fft_cfg: Arc<Mutex<FftConfig>>,
    fft_dirty: Arc<AtomicBool>,
    derived_cfg: Arc<Mutex<Vec<DerivedChannelDef>>>,
    derived_dirty: Arc<AtomicBool>,
    timebase_cfg: Arc<Mutex<TimebaseConfig>>,
    timebase_dirty: Arc<AtomicBool>,
    hex_cap: Arc<AtomicBool>,
}

struct ActiveSession {
    source_kind: String,
    endpoint: String,
    protocol: String,
    stop_flag: Arc<AtomicBool>,
    tx_sink: TxSink,
    join_handle: Option<JoinHandle<()>>,
}

pub struct SessionManager {
    active: Mutex<Option<ActiveSession>>,
    periodic_tx: PeriodicTxManager,
    analytics_channels: Arc<Mutex<(usize, usize)>>,
    analytics_dirty: Arc<AtomicBool>,
    fft_config: Arc<Mutex<FftConfig>>,
    fft_dirty: Arc<AtomicBool>,
    derived_config: Arc<Mutex<Vec<DerivedChannelDef>>>,
    derived_dirty: Arc<AtomicBool>,
    timebase_config: Arc<Mutex<TimebaseConfig>>,
    timebase_dirty: Arc<AtomicBool>,
    hex_capture: Arc<AtomicBool>,
    pub recorder: RecorderManager,
    pub udp_mirror: UdpMirrorManager,
    pub agent_state: Arc<AgentSharedState>,
    agent_server: Mutex<AgentBridgeServer>,
    ui_emitter: Mutex<Option<Arc<dyn UiEventEmitter>>>,
}

impl Default for SessionManager {
    fn default() -> Self {
        Self {
            active: Mutex::new(None),
            periodic_tx: PeriodicTxManager::default(),
            analytics_channels: Arc::new(Mutex::new((0, 1))),
            analytics_dirty: Arc::new(AtomicBool::new(false)),
            fft_config: Arc::new(Mutex::new(FftConfig::default())),
            fft_dirty: Arc::new(AtomicBool::new(false)),
            derived_config: Arc::new(Mutex::new(Vec::new())),
            derived_dirty: Arc::new(AtomicBool::new(false)),
            timebase_config: Arc::new(Mutex::new(TimebaseConfig::default())),
            timebase_dirty: Arc::new(AtomicBool::new(false)),
            hex_capture: Arc::new(AtomicBool::new(false)),
            recorder: RecorderManager::default(),
            udp_mirror: UdpMirrorManager::default(),
            agent_state: Arc::new(AgentSharedState::default()),
            agent_server: Mutex::new(AgentBridgeServer::default()),
            ui_emitter: Mutex::new(None),
        }
    }
}

impl AgentHost for SessionManager {
    fn agent_state(&self) -> &Arc<AgentSharedState> {
        &self.agent_state
    }

    fn recording_status(&self) -> Result<RecordingStatus, AppError> {
        self.recorder.status()
    }

    fn start_recording(&self, config: RecordStartConfig) -> Result<RecordingStatus, AppError> {
        self.recorder.start(config)
    }

    fn stop_recording(&self) -> Result<RecordingSummary, AppError> {
        self.recorder.stop()
    }

    fn add_record_marker(&self, label: String, note: String) -> Result<(), AppError> {
        let _: RecordMarker = self.recorder.add_marker(label, note)?;
        Ok(())
    }

    fn send_payload(
        &self,
        payload: String,
        mode: String,
        line_ending: String,
        checksum: ChecksumKind,
    ) -> Result<(), AppError> {
        SessionManager::send_payload(self, payload, mode, line_ending, checksum)
    }

    fn set_metrics_channels_optional(
        &self,
        ref_channel: Option<usize>,
        actual_channel: Option<usize>,
    ) -> Result<(), AppError> {
        SessionManager::set_metrics_channels_optional(self, ref_channel, actual_channel)
    }

    fn set_timebase_config(
        &self,
        timebase_mode: Option<String>,
        sample_rate_hz: Option<f32>,
        timestamp_channel: Option<usize>,
    ) -> Result<(), AppError> {
        SessionManager::set_timebase_config(self, timebase_mode, sample_rate_hz, timestamp_channel)
    }

    fn ui_emitter(&self) -> Option<Arc<dyn UiEventEmitter>> {
        self.ui_emitter.lock().ok().and_then(|g| g.clone())
    }
}

impl SessionManager {
    pub fn list_ports(&self) -> Result<Vec<PortInfo>, AppError> {
        Ok(ports::enumerate_ports())
    }

    pub fn set_metrics_channels(
        &self,
        ref_channel: usize,
        actual_channel: usize,
    ) -> Result<(), AppError> {
        let mut guard = self
            .analytics_channels
            .lock()
            .map_err(|_| AppError::Message("Analytics lock poisoned".into()))?;
        *guard = (
            ref_channel.min(TOTAL_STREAM_CHANNELS - 1),
            actual_channel.min(TOTAL_STREAM_CHANNELS - 1),
        );
        self.analytics_dirty.store(true, Ordering::SeqCst);
        self.agent_state.reset_metrics();
        Ok(())
    }

    pub fn set_metrics_channels_optional(
        &self,
        ref_channel: Option<usize>,
        actual_channel: Option<usize>,
    ) -> Result<(), AppError> {
        let mut guard = self
            .analytics_channels
            .lock()
            .map_err(|_| AppError::Message("Analytics lock poisoned".into()))?;
        if let Some(ref_ch) = ref_channel {
            guard.0 = ref_ch.min(TOTAL_STREAM_CHANNELS - 1);
        }
        if let Some(act_ch) = actual_channel {
            guard.1 = act_ch.min(TOTAL_STREAM_CHANNELS - 1);
        }
        self.analytics_dirty.store(true, Ordering::SeqCst);
        self.agent_state.reset_metrics();
        Ok(())
    }

    pub fn set_timebase_config(
        &self,
        timebase_mode: Option<String>,
        sample_rate_hz: Option<f32>,
        timestamp_channel: Option<usize>,
    ) -> Result<(), AppError> {
        let (updated_mode, updated_hz) = {
            let mut guard = self
                .timebase_config
                .lock()
                .map_err(|_| AppError::Message("Timebase lock poisoned".into()))?;
            if let Some(mode) = timebase_mode {
                guard.timebase_mode = match mode.trim() {
                    "host_time" => "host_time".into(),
                    "channel" => "channel".into(),
                    _ => "fixed_rate".into(),
                };
            }
            if let Some(hz) = sample_rate_hz {
                if hz.is_finite() && hz >= 1.0 {
                    guard.sample_rate_hz = hz;
                }
            }
            if let Some(ch) = timestamp_channel {
                guard.timestamp_channel = ch.min(MAX_STREAM_CHANNELS - 1);
            }
            (guard.timebase_mode.clone(), guard.sample_rate_hz)
        };
        self.timebase_dirty.store(true, Ordering::SeqCst);
        self.analytics_dirty.store(true, Ordering::SeqCst);
        self.agent_state
            .update_timebase(Some(&updated_mode), Some(updated_hz));
        self.agent_state.reset_metrics();
        Ok(())
    }

    pub fn set_fft_config(
        &self,
        enabled: bool,
        channel: usize,
        window_size: usize,
    ) -> Result<(), AppError> {
        let mut guard = self
            .fft_config
            .lock()
            .map_err(|_| AppError::Message("FFT lock poisoned".into()))?;
        *guard = FftConfig {
            enabled,
            channel: channel.min(TOTAL_STREAM_CHANNELS - 1),
            window_size,
        };
        self.fft_dirty.store(true, Ordering::SeqCst);
        Ok(())
    }

    pub fn set_derived_channels(&self, defs: Vec<DerivedChannelDef>) -> Result<(), AppError> {
        let mut guard = self
            .derived_config
            .lock()
            .map_err(|_| AppError::Message("Derived channel lock poisoned".into()))?;
        *guard = defs;
        self.derived_dirty.store(true, Ordering::SeqCst);
        Ok(())
    }

    pub fn set_hex_capture(&self, enabled: bool) -> Result<(), AppError> {
        self.hex_capture.store(enabled, Ordering::SeqCst);
        Ok(())
    }

    pub fn reset_metrics(&self) -> Result<(), AppError> {
        self.analytics_dirty.store(true, Ordering::SeqCst);
        self.agent_state.reset_metrics();
        Ok(())
    }

    pub fn set_control_signals(&self, dtr: Option<bool>, rts: Option<bool>) -> Result<(), AppError> {
        let guard = self
            .active
            .lock()
            .map_err(|_| AppError::Message("Session lock poisoned".into()))?;
        if let Some(session) = guard.as_ref() {
            session.tx_sink.set_control_signals(dtr, rts)?;
        }
        Ok(())
    }

    pub fn set_ui_emitter(&self, emitter: Arc<dyn UiEventEmitter>) {
        if let Ok(mut g) = self.ui_emitter.lock() {
            *g = Some(emitter);
        }
    }

    pub fn configure_agent_bridge(
        self: &Arc<Self>,
        cfg: AgentBridgeConfig,
    ) -> Result<AgentBridgeStatus, AppError> {
        let prev = self.agent_state.config();
        self.agent_state.set_config(cfg.clone());
        let mut srv = self
            .agent_server
            .lock()
            .map_err(|_| AppError::Message("Agent server lock poisoned".into()))?;
        let need_rebind =
            srv.is_running() != cfg.enabled || (cfg.enabled && srv.bound_port() != cfg.port) || prev.port != cfg.port;
        if !cfg.enabled {
            srv.stop();
        } else if need_rebind || !srv.is_running() {
            srv.start(&cfg, self.clone(), None)?;
        }
        Ok(self.agent_state.status_with_runtime(
            srv.is_running(),
            if srv.is_running() {
                Some(srv.bound_port())
            } else {
                None
            },
            srv.token(),
            srv.discovery_path(),
            srv.port_fallback(),
        ))
    }

    pub fn get_agent_bridge_status(&self) -> Result<AgentBridgeStatus, AppError> {
        let srv = self
            .agent_server
            .lock()
            .map_err(|_| AppError::Message("Agent server lock poisoned".into()))?;
        Ok(self.agent_state.status_with_runtime(
            srv.is_running(),
            if srv.is_running() {
                Some(srv.bound_port())
            } else {
                None
            },
            srv.token(),
            srv.discovery_path(),
            srv.port_fallback(),
        ))
    }

    pub fn sync_agent_workspace(&self, payload: WorkspaceSyncPayload) -> Result<(), AppError> {
        self.agent_state.sync_workspace(payload);
        Ok(())
    }

    pub fn resolve_agent_action(&self, id: &str, approved: bool) -> Result<(), AppError> {
        self.agent_state.resolve_pending_action(id, approved)
    }

    pub fn shutdown_agent_bridge(&self) {
        self.udp_mirror.stop();
        if let Ok(mut srv) = self.agent_server.lock() {
            srv.stop();
        }
    }

    pub fn configure_udp_mirror(&self, cfg: UdpMirrorConfig) -> Result<UdpMirrorStatus, AppError> {
        self.udp_mirror.configure(cfg)
    }

    pub fn get_udp_mirror_status(&self) -> Result<UdpMirrorStatus, AppError> {
        self.udp_mirror.status()
    }

    pub fn disconnect(&self) -> Result<(), AppError> {
        self.periodic_tx.stop_all();
        let _ = self.recorder.stop_if_active();
        self.agent_state.on_disconnect();
        let mut guard = self
            .active
            .lock()
            .map_err(|_| AppError::Message("Session lock poisoned".into()))?;
        if let Some(mut session) = guard.take() {
            session.stop_flag.store(true, Ordering::SeqCst);
            if let Some(h) = session.join_handle.take() {
                let _ = h.join();
            }
        }
        Ok(())
    }

    pub fn connect(
        &self,
        config: ConnectConfig,
        on_event: Arc<dyn TelemetrySink>,
    ) -> Result<(), AppError> {
        self.disconnect()?;

        // Validate protocol configuration (e.g. Regex KV syntax) before opening ports or spawning threads.
        let _ = FrameDecoder::try_new(
            config.protocol,
            config.regex_pattern.as_deref(),
            config.struct_schema.clone(),
            config.echo_parsed_lines,
        )?;

        if !config.derived_channels.is_empty() {
            if let Ok(mut d) = self.derived_config.lock() {
                *d = config.derived_channels.clone();
            }
            self.derived_dirty.store(true, Ordering::SeqCst);
        }

        if let Ok(mut tb) = self.timebase_config.lock() {
            *tb = TimebaseConfig {
                timebase_mode: config.timebase_mode.clone(),
                sample_rate_hz: config.sample_rate_hz.max(1.0),
                timestamp_channel: config.timestamp_channel.min(MAX_STREAM_CHANNELS - 1),
            };
        }
        self.timebase_dirty.store(false, Ordering::SeqCst);

        let source_kind = config.source_kind.clone();
        let endpoint = config.endpoint.clone();
        let protocol_label = format!("{:?}", config.protocol).to_ascii_lowercase();

        self.agent_state.on_connect(ConnectionSnapshot {
            connected: true,
            source_kind: source_kind.clone(),
            endpoint: endpoint.clone(),
            protocol: protocol_label.clone(),
            baud_rate: config.baud_rate,
            data_bits: config.data_bits,
            parity: config.parity.clone(),
            stop_bits: config.stop_bits,
            flow_control: config.flow_control.clone(),
            sample_rate_hz: config.sample_rate_hz,
            timebase_mode: config.timebase_mode.clone(),
        });

        let stop_flag = Arc::new(AtomicBool::new(false));
        let stop_clone = stop_flag.clone();
        let runtime = RuntimeHandles {
            ch_cfg: self.analytics_channels.clone(),
            ch_dirty: self.analytics_dirty.clone(),
            fft_cfg: self.fft_config.clone(),
            fft_dirty: self.fft_dirty.clone(),
            derived_cfg: self.derived_config.clone(),
            derived_dirty: self.derived_dirty.clone(),
            timebase_cfg: self.timebase_config.clone(),
            timebase_dirty: self.timebase_dirty.clone(),
            hex_cap: self.hex_capture.clone(),
        };
        let rec_tap = self.recorder.tap();
        let mirror_tap = self.udp_mirror.tap();
        let agent_st = self.agent_state.clone();

        let (tx_sink, handle) = match config.source_kind.as_str() {
            "mock" => {
                let mode = if config.endpoint.contains("imu") {
                    MockMode::Vibration6Ch
                } else {
                    MockMode::StepDemo6Ch
                };
                let h = thread::Builder::new()
                    .name("seria-mock-rx".into())
                    .spawn(move || {
                        run_mock_loop(
                            mode,
                            config,
                            stop_clone,
                            runtime,
                            rec_tap,
                            mirror_tap,
                            agent_st,
                            on_event,
                        );
                    })
                    .map_err(AppError::Io)?;
                (TxSink::None, h)
            }
            "udp" => {
                let sock = UdpSocket::bind(&config.endpoint).map_err(|e| {
                    self.agent_state.on_disconnect();
                    AppError::Message(format!("UDP 绑定失败 ({}): {e}", config.endpoint))
                })?;
                sock.set_read_timeout(Some(Duration::from_millis(4)))
                    .map_err(AppError::Io)?;
                let sock = Arc::new(sock);
                let sock_rx = sock.clone();
                let last_peer = Arc::new(Mutex::new(None));
                let last_peer_rx = last_peer.clone();

                let h = thread::Builder::new()
                    .name("seria-udp-rx".into())
                    .spawn(move || {
                        run_udp_loop(
                            config,
                            sock_rx,
                            last_peer_rx,
                            stop_clone,
                            runtime,
                            rec_tap,
                            mirror_tap,
                            agent_st,
                            on_event,
                        );
                    })
                    .map_err(AppError::Io)?;
                (
                    TxSink::Udp {
                        socket: sock,
                        last_peer,
                    },
                    h,
                )
            }
            "tcp_server" => {
                let listener = TcpListener::bind(&config.endpoint).map_err(|e| {
                    self.agent_state.on_disconnect();
                    AppError::Message(format!("TCP 监听失败 ({}): {e}", config.endpoint))
                })?;
                listener.set_nonblocking(true).map_err(AppError::Io)?;
                let tx_slot = Arc::new(Mutex::new(None));
                let tx_slot_rx = tx_slot.clone();

                let h = thread::Builder::new()
                    .name("seria-tcp-srv".into())
                    .spawn(move || {
                        run_tcp_server_loop(
                            config,
                            listener,
                            tx_slot_rx,
                            stop_clone,
                            runtime,
                            rec_tap,
                            mirror_tap,
                            agent_st,
                            on_event,
                        );
                    })
                    .map_err(AppError::Io)?;
                (TxSink::Tcp(tx_slot), h)
            }
            "tcp_client" => {
                let addrs: Vec<SocketAddr> = config
                    .endpoint
                    .to_socket_addrs()
                    .map_err(|e| {
                        self.agent_state.on_disconnect();
                        AppError::Message(format!("TCP 地址解析失败 ({}): {e}", config.endpoint))
                    })?
                    .collect();
                if addrs.is_empty() {
                    self.agent_state.on_disconnect();
                    return Err(AppError::Message(format!(
                        "TCP 地址解析结果为空 ({})",
                        config.endpoint
                    )));
                }
                let mut connected_stream: Option<TcpStream> = None;
                let mut last_err: Option<std::io::Error> = None;
                for addr in addrs {
                    match TcpStream::connect_timeout(&addr, Duration::from_secs(3)) {
                        Ok(s) => {
                            connected_stream = Some(s);
                            break;
                        }
                        Err(e) => last_err = Some(e),
                    }
                }
                let stream = connected_stream.ok_or_else(|| {
                    self.agent_state.on_disconnect();
                    let detail = last_err
                        .map(|e| e.to_string())
                        .unwrap_or_else(|| "连接超时".into());
                    AppError::Message(format!("TCP 连接失败 ({}): {detail}", config.endpoint))
                })?;
                stream
                    .set_read_timeout(Some(Duration::from_millis(4)))
                    .map_err(AppError::Io)?;
                let tx_clone = stream.try_clone().map_err(AppError::Io)?;
                let tx_slot = Arc::new(Mutex::new(Some(tx_clone)));

                let h = thread::Builder::new()
                    .name("seria-tcp-cli".into())
                    .spawn(move || {
                        run_tcp_client_loop(
                            config,
                            stream,
                            stop_clone,
                            runtime,
                            rec_tap,
                            mirror_tap,
                            agent_st,
                            on_event,
                        );
                    })
                    .map_err(AppError::Io)?;
                (TxSink::Tcp(tx_slot), h)
            }
            _ => {
                let usb_fingerprint = find_usb_fingerprint(&config.endpoint);
                let initial_port = open_configured_serial(
                    &config.endpoint,
                    &config,
                    config.dtr,
                    config.rts,
                )
                .map_err(|e| {
                    self.agent_state.on_disconnect();
                    AppError::from_serial_error(&config.endpoint, e)
                })?;
                let (cmd_tx, cmd_rx) = bounded::<SerialIoCmd>(SERIAL_CMD_QUEUE_CAP);
                let ready = Arc::new(AtomicBool::new(true));
                let ready_rx = ready.clone();

                let h = thread::Builder::new()
                    .name("seria-serial-io".into())
                    .spawn(move || {
                        run_serial_loop(
                            config,
                            usb_fingerprint,
                            initial_port,
                            cmd_rx,
                            ready_rx,
                            stop_clone,
                            runtime,
                            rec_tap,
                            mirror_tap,
                            agent_st,
                            on_event,
                        );
                    })
                    .map_err(AppError::Io)?;
                (TxSink::Serial { cmd_tx, ready }, h)
            }
        };

        let mut guard = self
            .active
            .lock()
            .map_err(|_| AppError::Message("Session lock poisoned".into()))?;
        *guard = Some(ActiveSession {
            source_kind,
            endpoint,
            protocol: protocol_label,
            stop_flag,
            tx_sink,
            join_handle: Some(handle),
        });
        Ok(())
    }

    fn write_raw_bytes(&self, bytes: &[u8]) -> Result<(), AppError> {
        if bytes.is_empty() {
            return Ok(());
        }
        let guard = self
            .active
            .lock()
            .map_err(|_| AppError::Message("Session lock poisoned".into()))?;
        let session = guard.as_ref().ok_or(AppError::NotConnected)?;
        session.tx_sink.write_bytes(bytes)
    }

    pub fn send_payload(
        &self,
        payload: String,
        mode: String,
        line_ending: String,
        checksum: ChecksumKind,
    ) -> Result<(), AppError> {
        let bytes = build_tx_bytes(&payload, &mode, &line_ending, checksum)?;
        self.write_raw_bytes(&bytes)?;
        self.recorder.tap().push_tx("manual", &mode, &payload, &bytes);
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    pub fn send_template_payload(
        &self,
        template: String,
        name: String,
        value: f64,
        digits: usize,
        mode: String,
        line_ending: String,
        checksum: ChecksumKind,
    ) -> Result<(), AppError> {
        let bytes = render_template_bytes(
            &template,
            &name,
            value,
            digits,
            &mode,
            &line_ending,
            checksum,
        )?;
        self.write_raw_bytes(&bytes)?;
        let preview = format!("{name}={value:.digits$}");
        self.recorder.tap().push_tx("slider", &mode, &preview, &bytes);
        Ok(())
    }

    pub fn start_periodic_tx(self: &Arc<Self>, spec: PeriodicTxSpec) -> Result<(), AppError> {
        let id = spec.id.trim().to_string();
        if id.is_empty() {
            return Err(AppError::Message("定时发包任务 ID 不能为空".into()));
        }
        let bytes = build_tx_bytes(&spec.payload, &spec.mode, &spec.line_ending, spec.checksum)?;
        if bytes.is_empty() {
            return Err(AppError::Message("定时发包内容不能为空".into()));
        }
        let expected_gen = self.periodic_tx.current_generation();
        self.write_raw_bytes(&bytes)?;
        self.recorder.tap().push_tx("periodic", &spec.mode, &spec.payload, &bytes);
        let weak = Arc::downgrade(self);
        let mode_c = spec.mode.clone();
        let payload_c = spec.payload.clone();
        let sender: PeriodicSendFn = Arc::new(move |data: &[u8]| {
            let mgr = weak.upgrade().ok_or(AppError::NotConnected)?;
            mgr.write_raw_bytes(data)?;
            mgr.recorder.tap().push_tx("periodic", &mode_c, &payload_c, data);
            Ok(())
        });
        self.periodic_tx
            .start(id, bytes, spec.interval_ms, sender, expected_gen);
        Ok(())
    }

    pub fn stop_periodic_tx(&self, id: &str) -> Result<(), AppError> {
        self.periodic_tx.stop(id);
        Ok(())
    }

    pub fn stop_all_periodic_tx(&self) {
        self.periodic_tx.stop_all();
    }

    pub fn active_periodic_tx_ids(&self) -> Vec<String> {
        self.periodic_tx.active_ids()
    }

    pub fn trigger_estop(
        &self,
        payload: Option<String>,
        mode: Option<String>,
        checksum: Option<ChecksumKind>,
    ) -> Result<(), AppError> {
        self.periodic_tx.stop_all();
        let emitter = self.ui_emitter();
        self.agent_state.lock_by_estop(emitter.as_deref());
        let p = payload.unwrap_or_else(|| "ESTOP".to_string());
        let m = mode.unwrap_or_else(|| "text".to_string());
        let le = if m == "text" { "lf" } else { "none" };
        let ck = checksum.unwrap_or(ChecksumKind::None);
        let bytes = build_tx_bytes(&p, &m, le, ck)?;
        self.write_raw_bytes(&bytes)?;
        self.recorder.tap().push_tx("estop", &m, &p, &bytes);
        Ok(())
    }

    pub fn reset_estop(&self) -> Result<(), AppError> {
        let emitter = self.ui_emitter();
        self.agent_state.unlock_estop(emitter.as_deref());
        Ok(())
    }

    pub fn get_session_state(&self) -> SessionStateSnapshot {
        let (connected, source_kind, endpoint, protocol) = match self.active.lock() {
            Ok(g) => match g.as_ref() {
                Some(s) => (
                    true,
                    s.source_kind.clone(),
                    s.endpoint.clone(),
                    s.protocol.clone(),
                ),
                None => (false, String::new(), String::new(), String::new()),
            },
            Err(_) => (false, String::new(), String::new(), String::new()),
        };
        SessionStateSnapshot {
            connected,
            source_kind,
            endpoint,
            protocol,
            estop_locked: self.agent_state.is_estop_locked(),
            active_periodic_ids: self.periodic_tx.active_ids(),
            recording: self.recorder.status().unwrap_or_default(),
        }
    }

    pub fn send_command(&self, payload: String) -> Result<(), AppError> {
        self.send_payload(
            payload,
            "text".into(),
            "none".into(),
            ChecksumKind::None,
        )
    }
}

pub fn build_tx_bytes(
    payload: &str,
    mode: &str,
    line_ending: &str,
    checksum: ChecksumKind,
) -> Result<Vec<u8>, AppError> {
    let mut bytes = if mode.eq_ignore_ascii_case("hex") {
        parse_hex_bytes(payload).map_err(AppError::Message)?
    } else {
        let mut out = payload.as_bytes().to_vec();
        match line_ending {
            "lf" => {
                if !out.ends_with(b"\n") {
                    out.push(b'\n');
                }
            }
            "crlf" if !out.ends_with(b"\r\n") => {
                out.extend_from_slice(b"\r\n");
            }
            _ => {}
        }
        out
    };
    if !bytes.is_empty() {
        append_checksum(checksum, &mut bytes);
    }
    Ok(bytes)
}

#[derive(Debug, Clone)]
struct UsbFingerprint {
    vid: u16,
    pid: u16,
    serial_number: Option<String>,
    interface: Option<u8>,
    location: Option<Location>,
}

fn find_usb_fingerprint(port_name: &str) -> Option<UsbFingerprint> {
    let ports = serialport::available_ports().ok()?;
    for p in ports {
        if p.port_name == port_name {
            if let SerialPortType::UsbPort(usb) = p.port_type {
                return Some(UsbFingerprint {
                    vid: usb.vid,
                    pid: usb.pid,
                    serial_number: usb.serial_number,
                    interface: usb.interface,
                    location: usb.location,
                });
            }
        }
    }
    None
}

/// Filters out empty strings and Windows PnP pseudo serial numbers (e.g. `"6"`, `"7"`, `"6&1A2B&0&2"`)
/// emitted by `serialport` for SN-less USB chips like CH340/CP2102.
fn is_reliable_serial_number(sn: Option<&str>) -> bool {
    let Some(s) = sn.map(str::trim) else {
        return false;
    };
    if s.is_empty() || s.contains('&') {
        return false;
    }
    if s.len() <= 2 && s.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    true
}

fn match_port_from_list(
    preferred_name: &str,
    fp: Option<&UsbFingerprint>,
    ports: &[SerialPortInfo],
) -> Option<String> {
    // Priority 1: keep exact port name when hardware fingerprint still matches (or non-USB port)
    if let Some(same_name) = ports.iter().find(|p| p.port_name == preferred_name) {
        match fp {
            None => return Some(same_name.port_name.clone()),
            Some(target) => {
                if let SerialPortType::UsbPort(usb) = &same_name.port_type {
                    if usb.vid == target.vid
                        && usb.pid == target.pid
                        && usb.interface == target.interface
                    {
                        return Some(same_name.port_name.clone());
                    }
                }
            }
        }
    }

    // Priority 2: allow cross-port-name migration ONLY on verified unique SN or exact physical USB location
    if let Some(target) = fp {
        let target_sn_ok = is_reliable_serial_number(target.serial_number.as_deref());
        for p in ports {
            if let SerialPortType::UsbPort(usb) = &p.port_type {
                if usb.vid != target.vid
                    || usb.pid != target.pid
                    || usb.interface != target.interface
                {
                    continue;
                }
                let sn_match = target_sn_ok
                    && is_reliable_serial_number(usb.serial_number.as_deref())
                    && usb.serial_number == target.serial_number;
                let loc_match = match (&target.location, &usb.location) {
                    (Some(a), Some(b)) => a == b,
                    _ => false,
                };
                if sn_match || loc_match {
                    return Some(p.port_name.clone());
                }
            }
        }
    }

    None
}

fn find_matching_port(preferred_name: &str, fp: Option<&UsbFingerprint>) -> Option<String> {
    let ports = serialport::available_ports().ok()?;
    match_port_from_list(preferred_name, fp, &ports)
}

fn parse_data_bits(bits: u8) -> DataBits {
    match bits {
        7 => DataBits::Seven,
        _ => DataBits::Eight,
    }
}

fn parse_parity(parity: &str) -> Parity {
    match parity.to_ascii_lowercase().as_str() {
        "odd" => Parity::Odd,
        "even" => Parity::Even,
        _ => Parity::None,
    }
}

fn parse_stop_bits(bits: u8) -> StopBits {
    match bits {
        2 => StopBits::Two,
        _ => StopBits::One,
    }
}

fn parse_flow_control(fc: &str) -> FlowControl {
    match fc.to_ascii_lowercase().as_str() {
        "hardware" | "rts_cts" => FlowControl::Hardware,
        "software" | "xon_xoff" => FlowControl::Software,
        _ => FlowControl::None,
    }
}

fn open_configured_serial(
    port_name: &str,
    config: &ConnectConfig,
    dtr_override: Option<bool>,
    rts_override: Option<bool>,
) -> Result<Box<dyn serialport::SerialPort>, serialport::Error> {
    let flow = parse_flow_control(&config.flow_control);
    let mut builder = serialport::new(port_name, config.baud_rate)
        .data_bits(parse_data_bits(config.data_bits))
        .parity(parse_parity(&config.parity))
        .stop_bits(parse_stop_bits(config.stop_bits))
        .flow_control(flow)
        .timeout(Duration::from_millis(4));

    if let Some(dtr) = dtr_override {
        builder = builder.dtr_on_open(dtr);
    }

    let mut port = builder.open()?;

    if let Some(dtr) = dtr_override {
        let _ = port.write_data_terminal_ready(dtr);
    }
    if flow != FlowControl::Hardware {
        if let Some(rts) = rts_override {
            let _ = port.write_request_to_send(rts);
        }
    }
    Ok(port)
}

/// 1D phase-locked de-jitter filter for `host_time` bursts.
/// Smooths USB-CDC 4..16ms read chunking and sub-millisecond back-to-back reads into
/// strictly monotonic timestamps while preserving genuine physical dropouts.
struct HostTimePll {
    est_dt_ms: f64,
    last_burst_ms: Option<f64>,
    last_emitted_ms: Option<f64>,
}

impl HostTimePll {
    fn new(nominal_rate_hz: f32) -> Self {
        let est_dt_ms = (1000.0 / nominal_rate_hz.max(1.0) as f64).clamp(0.02, 1000.0);
        Self {
            est_dt_ms,
            last_burst_ms: None,
            last_emitted_ms: None,
        }
    }

    fn reconfigure(&mut self, nominal_rate_hz: f32) {
        self.est_dt_ms = (1000.0 / nominal_rate_hz.max(1.0) as f64).clamp(0.02, 1000.0);
        self.last_burst_ms = None;
    }

    fn assign_burst(&mut self, burst_now_ms: f64, count: usize) -> Vec<f64> {
        if count == 0 {
            return Vec::new();
        }
        let Some(prev_burst) = self.last_burst_ms else {
            let floor = self
                .last_emitted_ms
                .map(|p| p + self.est_dt_ms)
                .unwrap_or(0.0);
            let start = (burst_now_ms - (count - 1) as f64 * self.est_dt_ms).max(floor);
            let out: Vec<f64> = (0..count).map(|i| start + i as f64 * self.est_dt_ms).collect();
            self.last_burst_ms = Some(burst_now_ms);
            self.last_emitted_ms = out.last().copied();
            return out;
        };

        let prev_out = self.last_emitted_ms.unwrap_or(prev_burst);
        let elapsed = (burst_now_ms - prev_burst).max(0.0);
        let expected_span = self.est_dt_ms * count as f64;
        self.last_burst_ms = Some(burst_now_ms);

        if elapsed > (expected_span + self.est_dt_ms * 4.0).max(25.0) {
            let start = (burst_now_ms - (count - 1) as f64 * self.est_dt_ms)
                .max(prev_out + self.est_dt_ms);
            let out: Vec<f64> = (0..count).map(|i| start + i as f64 * self.est_dt_ms).collect();
            self.last_emitted_ms = out.last().copied();
            return out;
        }

        if elapsed > 0.05 {
            let sample_dt = elapsed / count as f64;
            self.est_dt_ms = (0.92 * self.est_dt_ms + 0.08 * sample_dt).clamp(0.02, 1000.0);
        }

        let err_ms = burst_now_ms - (prev_out + self.est_dt_ms * count as f64);
        let step_ms = (self.est_dt_ms + (err_ms * 0.05) / count as f64)
            .clamp(self.est_dt_ms * 0.8, self.est_dt_ms * 1.25)
            .max(0.005);

        let out: Vec<f64> = (0..count)
            .map(|i| prev_out + (i + 1) as f64 * step_ms)
            .collect();
        self.last_emitted_ms = out.last().copied();
        out
    }
}

struct StreamPipeline {
    decoder: FrameDecoder,
    analytics: ControlAnalytics,
    fft: FftAnalyzer,
    derived: DerivedEvaluator,
    host_pll: HostTimePll,
    recorder_tap: RecorderTap,
    mirror_tap: UdpMirrorTap,
    agent_state: Arc<AgentSharedState>,
    timebase_mode: String,
    sample_rate_hz: f32,
    timestamp_channel: usize,
    fixed_time_ms: f64,
    last_raw_ch_ts: Option<f64>,
    ch_ts_wrap_offset: f64,
    last_emitted_t_ms: Option<f64>,
    prev_frame_t_ms: Option<f64>,
    effective_dt_ms: f64,
    dt_samples: u32,
    frame_seq: u32,
    batch_t: Vec<f64>,
    batch_ch: Vec<Vec<f32>>,
    batch_derived: Vec<Vec<f32>>,
    detected_channels: usize,
    hex_buf: Vec<u8>,
    last_flush: Instant,
    stats_timer: Instant,
    metrics_timer: Instant,
    fft_timer: Instant,
    hex_timer: Instant,
    cached_metrics: ControlMetrics,
    bytes_in_window: usize,
    frames_in_window: usize,
    frame_rate_hz: f32,
    rx_bytes_per_sec: f32,
}

impl StreamPipeline {
    fn new(
        config: &ConnectConfig,
        initial_channels: usize,
        recorder_tap: RecorderTap,
        mirror_tap: UdpMirrorTap,
        agent_state: Arc<AgentSharedState>,
    ) -> Self {
        let mut derived = DerivedEvaluator::new();
        derived.set_defs(config.derived_channels.clone());
        let nominal_hz = config.sample_rate_hz.max(1.0);
        let decoder = FrameDecoder::try_new(
            config.protocol,
            config.regex_pattern.as_deref(),
            config.struct_schema.clone(),
            config.echo_parsed_lines,
        )
        .unwrap_or_else(|_| FrameDecoder::RawData(crate::protocol::raw_data::RawDataParser::new()));
        Self {
            decoder,
            analytics: ControlAnalytics::new(2000, 0.0),
            fft: FftAnalyzer::new(),
            derived,
            host_pll: HostTimePll::new(nominal_hz),
            recorder_tap,
            mirror_tap,
            agent_state,
            timebase_mode: config.timebase_mode.clone(),
            sample_rate_hz: nominal_hz,
            timestamp_channel: config.timestamp_channel.min(MAX_STREAM_CHANNELS - 1),
            fixed_time_ms: 0.0,
            last_raw_ch_ts: None,
            ch_ts_wrap_offset: 0.0,
            last_emitted_t_ms: None,
            prev_frame_t_ms: None,
            effective_dt_ms: (1000.0 / nominal_hz as f64).clamp(0.02, 1000.0),
            dt_samples: 0,
            frame_seq: 0,
            batch_t: Vec::with_capacity(64),
            batch_ch: (0..MAX_STREAM_CHANNELS)
                .map(|_| Vec::with_capacity(64))
                .collect(),
            batch_derived: (0..MAX_DERIVED_CHANNELS)
                .map(|_| Vec::with_capacity(64))
                .collect(),
            detected_channels: initial_channels.clamp(1, MAX_STREAM_CHANNELS),
            hex_buf: Vec::with_capacity(4096),
            last_flush: Instant::now(),
            stats_timer: Instant::now(),
            metrics_timer: Instant::now(),
            fft_timer: Instant::now(),
            hex_timer: Instant::now(),
            cached_metrics: ControlMetrics::default(),
            bytes_in_window: 0,
            frames_in_window: 0,
            frame_rate_hz: 0.0,
            rx_bytes_per_sec: 0.0,
        }
    }

    fn resolve_channel_time_ms(&mut self, raw: f64, dt_ms: f64) -> f64 {
        if !raw.is_finite() {
            return self.last_emitted_t_ms.map(|v| v + dt_ms).unwrap_or(0.0);
        }
        if let Some(prev) = self.last_raw_ch_ts {
            if raw < prev {
                if prev > 60_000.0 && prev <= 65_536.0 && raw < 5_000.0 {
                    self.ch_ts_wrap_offset += 65_536.0;
                } else if prev > 4_000_000_000.0 && raw < 100_000_000.0 {
                    self.ch_ts_wrap_offset += 4_294_967_296.0;
                }
            }
        }
        self.last_raw_ch_ts = Some(raw);
        let mut candidate = raw + self.ch_ts_wrap_offset;
        if let Some(prev_out) = self.last_emitted_t_ms {
            if candidate < prev_out {
                candidate = prev_out + dt_ms;
            }
        }
        self.last_emitted_t_ms = Some(candidate);
        candidate
    }

    fn apply_runtime_updates(&mut self, runtime: &RuntimeHandles) {
        if runtime.timebase_dirty.swap(false, Ordering::SeqCst) {
            let maybe_cfg = runtime.timebase_cfg.lock().ok().map(|g| g.clone());
            if let Some(cfg) = maybe_cfg {
                let mode_changed = self.timebase_mode != cfg.timebase_mode;
                let ch_changed = self.timestamp_channel != cfg.timestamp_channel;
                let nominal_hz = cfg.sample_rate_hz.max(1.0);
                let nominal_dt_ms = (1000.0 / nominal_hz as f64).clamp(0.02, 1000.0);
                self.timebase_mode = cfg.timebase_mode;
                self.sample_rate_hz = nominal_hz;
                self.timestamp_channel = cfg.timestamp_channel.min(MAX_STREAM_CHANNELS - 1);
                self.effective_dt_ms = nominal_dt_ms;
                self.dt_samples = 0;
                self.host_pll.reconfigure(nominal_hz);
                if self.timebase_mode == "fixed_rate" && mode_changed {
                    if let Some(prev_t) = self.prev_frame_t_ms {
                        self.fixed_time_ms = self.fixed_time_ms.max(prev_t + nominal_dt_ms);
                    }
                } else if self.timebase_mode == "channel" && (mode_changed || ch_changed) {
                    self.last_raw_ch_ts = None;
                    self.ch_ts_wrap_offset = 0.0;
                    self.last_emitted_t_ms = self.prev_frame_t_ms;
                }
                self.analytics = ControlAnalytics::new(2000, 0.0);
                self.cached_metrics = ControlMetrics::default();
            }
        }

        if runtime.ch_dirty.swap(false, Ordering::SeqCst) {
            self.analytics = ControlAnalytics::new(2000, 0.0);
            self.cached_metrics = ControlMetrics::default();
        }

        if runtime.fft_dirty.swap(false, Ordering::SeqCst) {
            if let Ok(cfg) = runtime.fft_cfg.lock() {
                self.fft.configure(cfg.enabled, cfg.channel, cfg.window_size);
            }
        }

        if runtime.derived_dirty.swap(false, Ordering::SeqCst) {
            if let Ok(defs) = runtime.derived_cfg.lock() {
                self.derived.set_defs(defs.clone());
            }
        }
    }

    fn ingest_bytes(
        &mut self,
        bytes: &[u8],
        base_ms: f64,
        runtime: &RuntimeHandles,
        on_event: &Arc<dyn TelemetrySink>,
    ) {
        self.apply_runtime_updates(runtime);
        let (ref_ch, act_ch) = runtime.ch_cfg.lock().map(|g| *g).unwrap_or((0, 1));
        let hex_capture = runtime.hex_cap.load(Ordering::Relaxed);

        self.bytes_in_window += bytes.len();
        self.mirror_tap.forward_raw(bytes);
        self.agent_state.push_raw_rx(bytes);
        if hex_capture && !bytes.is_empty() {
            if bytes.len() >= MAX_HEX_FLUSH_BYTES {
                self.hex_buf.clear();
                self.hex_buf
                    .extend_from_slice(&bytes[bytes.len() - MAX_HEX_FLUSH_BYTES..]);
            } else {
                let overflow =
                    (self.hex_buf.len() + bytes.len()).saturating_sub(MAX_HEX_FLUSH_BYTES);
                if overflow > 0 {
                    self.hex_buf.drain(..overflow);
                }
                self.hex_buf.extend_from_slice(bytes);
            }
        }

        let (frames, logs) = self.decoder.push_bytes(bytes);

        if let Some(names) = self.decoder.take_detected_names() {
            let _ = on_event.send(TelemetryEvent::ChannelNames { names });
        }

        for line in logs {
            self.recorder_tap.push_log("INFO", &line);
            self.agent_state.push_log("INFO", &line);
            let _ = on_event.send(TelemetryEvent::Log {
                level: "INFO".into(),
                message: line,
            });
        }

        if frames.is_empty() {
            return;
        }

        let nominal_dt_ms = 1000.0 / self.sample_rate_hz as f64;
        let host_times = if self.timebase_mode == "host_time" {
            self.host_pll.assign_burst(base_ms, frames.len())
        } else {
            Vec::new()
        };
        let rec_active = self.recorder_tap.is_active();
        let mut rec_batch: Vec<(f64, u32, Vec<f32>)> = if rec_active {
            Vec::with_capacity(frames.len())
        } else {
            Vec::new()
        };

        for (i, frame) in frames.into_iter().enumerate() {
            let n = frame.len().min(MAX_STREAM_CHANNELS);
            if n > self.detected_channels {
                // Backfill earlier frames in the current batch so channel slices stay aligned
                let prev_len = self.batch_t.len();
                for ch_idx in self.detected_channels..n {
                    self.batch_ch[ch_idx].resize(prev_len, 0.0);
                }
                self.detected_channels = n;
            }

            let t_ms = match self.timebase_mode.as_str() {
                "host_time" => host_times.get(i).copied().unwrap_or(base_ms),
                "channel" => {
                    if let Some(&raw_ts) = frame.get(self.timestamp_channel) {
                        self.resolve_channel_time_ms(raw_ts as f64, nominal_dt_ms)
                    } else {
                        let cur = self.fixed_time_ms;
                        self.fixed_time_ms += nominal_dt_ms;
                        cur
                    }
                }
                _ => {
                    let cur = self.fixed_time_ms;
                    self.fixed_time_ms += nominal_dt_ms;
                    cur
                }
            };

            let dt_s = if let Some(prev_t) = self.prev_frame_t_ms {
                let raw_dt_ms = t_ms - prev_t;
                if raw_dt_ms > 0.0 && raw_dt_ms < 500.0 {
                    self.effective_dt_ms =
                        (self.effective_dt_ms * 0.95 + raw_dt_ms * 0.05).clamp(0.02, 1000.0);
                    self.dt_samples = self.dt_samples.saturating_add(1);
                }
                (raw_dt_ms / 1000.0).clamp(1e-5, 1.0) as f32
            } else {
                (nominal_dt_ms / 1000.0).clamp(1e-5, 1.0) as f32
            };
            self.prev_frame_t_ms = Some(t_ms);

            let derived_vals = self.derived.eval(&frame[..n], dt_s);
            let get_ch = |idx: usize| -> f32 {
                if idx < MAX_STREAM_CHANNELS {
                    frame.get(idx).copied().unwrap_or(0.0)
                } else {
                    derived_vals
                        .get(idx - MAX_STREAM_CHANNELS)
                        .copied()
                        .unwrap_or(0.0)
                }
            };

            self.analytics.push_sample(get_ch(ref_ch), get_ch(act_ch), dt_s);
            self.fft.push_sample(get_ch(self.fft.channel));

            if rec_active {
                rec_batch.push((t_ms, self.frame_seq, frame[..n].to_vec()));
            }
            if self.mirror_tap.is_justfloat_active() {
                self.mirror_tap.forward_frame(&frame[..n]);
            }
            self.frame_seq = self.frame_seq.wrapping_add(1);

            self.batch_t.push(t_ms);
            for (ch_idx, buf) in self
                .batch_ch
                .iter_mut()
                .enumerate()
                .take(self.detected_channels)
            {
                buf.push(frame.get(ch_idx).copied().unwrap_or(0.0));
            }
            for (d_idx, buf) in self
                .batch_derived
                .iter_mut()
                .enumerate()
                .take(MAX_DERIVED_CHANNELS)
            {
                buf.push(derived_vals[d_idx]);
            }
            self.frames_in_window += 1;
        }

        if rec_active {
            self.recorder_tap.push_batch_frames(rec_batch);
        }
    }

    fn tick_and_flush(
        &mut self,
        runtime: &RuntimeHandles,
        on_event: &Arc<dyn TelemetrySink>,
    ) {
        self.apply_runtime_updates(runtime);

        if self.stats_timer.elapsed() >= Duration::from_millis(250) {
            let secs = self.stats_timer.elapsed().as_secs_f32().max(0.001);
            self.frame_rate_hz = self.frames_in_window as f32 / secs;
            self.rx_bytes_per_sec = self.bytes_in_window as f32 / secs;
            self.frames_in_window = 0;
            self.bytes_in_window = 0;
            self.stats_timer = Instant::now();
        }

        if self.metrics_timer.elapsed() >= METRICS_INTERVAL {
            self.cached_metrics = self.analytics.metrics();
            self.metrics_timer = Instant::now();
        }

        if self.fft.enabled && self.fft_timer.elapsed() >= FFT_INTERVAL {
            let fs = if self.timebase_mode != "fixed_rate" && self.dt_samples >= 16 {
                (1000.0 / self.effective_dt_ms) as f32
            } else {
                self.sample_rate_hz
            };
            if let Some(frame) = self.fft.compute(fs) {
                let _ = on_event.send(TelemetryEvent::Fft { frame });
            }
            self.fft_timer = Instant::now();
        }

        if !self.hex_buf.is_empty() && self.hex_timer.elapsed() >= HEX_INTERVAL {
            let bytes = std::mem::take(&mut self.hex_buf);
            let _ = on_event.send(TelemetryEvent::RawHex { bytes });
            self.hex_timer = Instant::now();
        }

        if self.last_flush.elapsed() >= FLUSH_INTERVAL && !self.batch_t.is_empty() {
            let send_t = std::mem::take(&mut self.batch_t);
            let send_ch: Vec<Vec<f32>> = self
                .batch_ch
                .iter_mut()
                .take(self.detected_channels)
                .map(std::mem::take)
                .collect();
            for v in &mut self.batch_ch {
                v.clear();
            }
            let send_derived: Vec<Vec<f32>> = self
                .batch_derived
                .iter_mut()
                .map(std::mem::take)
                .collect();

            let dropped = self.decoder.dropped_frames();
            if self.recorder_tap.is_active() {
                self.recorder_tap.set_decoder_dropped(dropped);
            }

            let has_active_derived = self.derived.defs().iter().any(|d| d.enabled);
            if has_active_derived {
                let mut combined: Vec<Vec<f32>> = Vec::with_capacity(TOTAL_STREAM_CHANNELS);
                for c in 0..MAX_STREAM_CHANNELS {
                    combined.push(send_ch.get(c).cloned().unwrap_or_default());
                }
                for d in &send_derived {
                    combined.push(d.clone());
                }
                self.agent_state.push_batch(
                    &send_t,
                    &combined,
                    self.detected_channels,
                    self.cached_metrics.clone(),
                    self.frame_rate_hz,
                    dropped,
                    self.rx_bytes_per_sec,
                );
            } else {
                self.agent_state.push_batch(
                    &send_t,
                    &send_ch,
                    self.detected_channels,
                    self.cached_metrics.clone(),
                    self.frame_rate_hz,
                    dropped,
                    self.rx_bytes_per_sec,
                );
            }

            let _ = on_event.send(TelemetryEvent::Batch {
                timestamps_ms: send_t,
                channel_count: self.detected_channels,
                channels: send_ch,
                derived_channels: send_derived,
                metrics: self.cached_metrics.clone(),
                frame_rate_hz: self.frame_rate_hz,
                dropped_frames: dropped,
                rx_bytes_per_sec: self.rx_bytes_per_sec,
            });
            self.last_flush = Instant::now();
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run_mock_loop(
    mode: MockMode,
    config: ConnectConfig,
    stop_flag: Arc<AtomicBool>,
    runtime: RuntimeHandles,
    rec_tap: RecorderTap,
    mirror_tap: UdpMirrorTap,
    agent_state: Arc<AgentSharedState>,
    on_event: Arc<dyn TelemetrySink>,
) {
    let mut plant = MockPlant::new(mode);
    let mut pipeline = StreamPipeline::new(&config, 6, rec_tap, mirror_tap, agent_state);
    if let Ok(cfg) = runtime.fft_cfg.lock() {
        pipeline.fft.configure(cfg.enabled, cfg.channel, cfg.window_size);
    }

    let _ = on_event.send(TelemetryEvent::Log {
        level: "OK".into(),
        message: match mode {
            MockMode::StepDemo6Ch => {
                "Connected MOCK://demo-6ch-1khz (JustFloat f32 · CH0..CH5 · 1000 Hz)".into()
            }
            MockMode::Vibration6Ch => {
                "Connected MOCK://imu-6ch-1khz (JustFloat f32 · CH0..CH5 · 1000 Hz)".into()
            }
        },
    });

    let mut next_tick = Instant::now();
    let start = Instant::now();

    while !stop_flag.load(Ordering::Relaxed) {
        let now = Instant::now();
        let mut steps = 0;

        while now >= next_tick && steps < 32 {
            let raw = plant.step_encoded();
            let base_ms = start.elapsed().as_secs_f64() * 1000.0;
            pipeline.ingest_bytes(&raw, base_ms, &runtime, &on_event);
            next_tick += Duration::from_millis(1);
            steps += 1;
        }
        if steps == 32 && now > next_tick {
            next_tick = now;
        }

        pipeline.tick_and_flush(&runtime, &on_event);
        thread::sleep(Duration::from_millis(1));
    }
}

#[allow(clippy::too_many_arguments)]
fn run_udp_loop(
    config: ConnectConfig,
    socket: Arc<UdpSocket>,
    last_peer: Arc<Mutex<Option<SocketAddr>>>,
    stop_flag: Arc<AtomicBool>,
    runtime: RuntimeHandles,
    rec_tap: RecorderTap,
    mirror_tap: UdpMirrorTap,
    agent_state: Arc<AgentSharedState>,
    on_event: Arc<dyn TelemetrySink>,
) {
    let mut pipeline = StreamPipeline::new(&config, 1, rec_tap, mirror_tap, agent_state);
    if let Ok(cfg) = runtime.fft_cfg.lock() {
        pipeline.fft.configure(cfg.enabled, cfg.channel, cfg.window_size);
    }
    let mut buf = vec![0u8; 65_536];
    let start = Instant::now();

    let _ = on_event.send(TelemetryEvent::Log {
        level: "OK".into(),
        message: format!("Listening UDP {} ({:?})", config.endpoint, config.protocol),
    });

    while !stop_flag.load(Ordering::Relaxed) {
        match socket.recv_from(&mut buf) {
            Ok((n, peer)) if n > 0 => {
                if let Ok(mut lp) = last_peer.lock() {
                    *lp = Some(peer);
                }
                let base_ms = start.elapsed().as_secs_f64() * 1000.0;
                if matches!(
                    config.protocol,
                    StreamProtocol::FireWater | StreamProtocol::RegexKv
                ) && buf[n - 1] != b'\n'
                {
                    let mut pkt = Vec::with_capacity(n + 1);
                    pkt.extend_from_slice(&buf[..n]);
                    pkt.push(b'\n');
                    pipeline.ingest_bytes(&pkt, base_ms, &runtime, &on_event);
                } else {
                    pipeline.ingest_bytes(&buf[..n], base_ms, &runtime, &on_event);
                }
            }
            Ok(_) => {}
            Err(ref e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut
                    || e.kind() == std::io::ErrorKind::ConnectionReset
                    || matches!(e.raw_os_error(), Some(10054) | Some(10040)) => {}
            Err(e) => {
                pipeline.agent_state.on_disconnect();
                let _ = on_event.send(TelemetryEvent::Disconnected {
                    reason: format!("UDP 接收异常: {e}"),
                });
                break;
            }
        }

        pipeline.tick_and_flush(&runtime, &on_event);
    }
}

#[allow(clippy::too_many_arguments)]
fn run_tcp_server_loop(
    config: ConnectConfig,
    listener: TcpListener,
    tx_slot: Arc<Mutex<Option<TcpStream>>>,
    stop_flag: Arc<AtomicBool>,
    runtime: RuntimeHandles,
    rec_tap: RecorderTap,
    mirror_tap: UdpMirrorTap,
    agent_state: Arc<AgentSharedState>,
    on_event: Arc<dyn TelemetrySink>,
) {
    let mut pipeline = StreamPipeline::new(&config, 1, rec_tap, mirror_tap, agent_state);
    if let Ok(cfg) = runtime.fft_cfg.lock() {
        pipeline.fft.configure(cfg.enabled, cfg.channel, cfg.window_size);
    }
    let mut buf = [0u8; 8192];
    let start = Instant::now();

    let _ = on_event.send(TelemetryEvent::Log {
        level: "OK".into(),
        message: format!("TCP Server listening on {} ({:?})", config.endpoint, config.protocol),
    });

    while !stop_flag.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((mut stream, peer)) => {
                let _ = stream.set_nonblocking(false);
                let _ = stream.set_read_timeout(Some(Duration::from_millis(4)));
                if let Ok(cloned) = stream.try_clone() {
                    if let Ok(mut guard) = tx_slot.lock() {
                        *guard = Some(cloned);
                    }
                }
                let _ = on_event.send(TelemetryEvent::Log {
                    level: "OK".into(),
                    message: format!("TCP client connected: {peer}"),
                });

                while !stop_flag.load(Ordering::Relaxed) {
                    match stream.read(&mut buf) {
                        Ok(0) => {
                            let _ = on_event.send(TelemetryEvent::Log {
                                level: "INFO".into(),
                                message: format!("TCP client disconnected ({peer}), waiting..."),
                            });
                            break;
                        }
                        Ok(n) => {
                            let base_ms = start.elapsed().as_secs_f64() * 1000.0;
                            pipeline.ingest_bytes(&buf[..n], base_ms, &runtime, &on_event);
                        }
                        Err(ref e)
                            if e.kind() == std::io::ErrorKind::WouldBlock
                                || e.kind() == std::io::ErrorKind::TimedOut => {}
                        Err(e) => {
                            let _ = on_event.send(TelemetryEvent::Log {
                                level: "ERR".into(),
                                message: format!("TCP client error ({peer}): {e}"),
                            });
                            break;
                        }
                    }
                    pipeline.tick_and_flush(&runtime, &on_event);
                }

                if let Ok(mut guard) = tx_slot.lock() {
                    *guard = None;
                }
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                pipeline.tick_and_flush(&runtime, &on_event);
                thread::sleep(Duration::from_millis(20));
            }
            Err(e) => {
                pipeline.agent_state.on_disconnect();
                let _ = on_event.send(TelemetryEvent::Disconnected {
                    reason: format!("TCP Server 异常: {e}"),
                });
                break;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run_tcp_client_loop(
    config: ConnectConfig,
    mut stream: TcpStream,
    stop_flag: Arc<AtomicBool>,
    runtime: RuntimeHandles,
    rec_tap: RecorderTap,
    mirror_tap: UdpMirrorTap,
    agent_state: Arc<AgentSharedState>,
    on_event: Arc<dyn TelemetrySink>,
) {
    let mut pipeline = StreamPipeline::new(&config, 1, rec_tap, mirror_tap, agent_state);
    if let Ok(cfg) = runtime.fft_cfg.lock() {
        pipeline.fft.configure(cfg.enabled, cfg.channel, cfg.window_size);
    }
    let mut buf = [0u8; 8192];
    let start = Instant::now();

    let _ = on_event.send(TelemetryEvent::Log {
        level: "OK".into(),
        message: format!("Connected TCP server {} ({:?})", config.endpoint, config.protocol),
    });

    while !stop_flag.load(Ordering::Relaxed) {
        match stream.read(&mut buf) {
            Ok(0) => {
                pipeline.agent_state.on_disconnect();
                let _ = on_event.send(TelemetryEvent::Disconnected {
                    reason: format!("对端关闭了 TCP 连接 ({})", config.endpoint),
                });
                break;
            }
            Ok(n) => {
                let base_ms = start.elapsed().as_secs_f64() * 1000.0;
                pipeline.ingest_bytes(&buf[..n], base_ms, &runtime, &on_event);
            }
            Err(ref e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut => {}
            Err(e) => {
                pipeline.agent_state.on_disconnect();
                let _ = on_event.send(TelemetryEvent::Disconnected {
                    reason: format!("TCP 读取中断: {e}"),
                });
                break;
            }
        }
        pipeline.tick_and_flush(&runtime, &on_event);
    }
}

#[allow(clippy::too_many_arguments)]
fn run_serial_loop(
    config: ConnectConfig,
    usb_fp: Option<UsbFingerprint>,
    initial_port: Box<dyn serialport::SerialPort>,
    cmd_rx: Receiver<SerialIoCmd>,
    ready: Arc<AtomicBool>,
    stop_flag: Arc<AtomicBool>,
    runtime: RuntimeHandles,
    rec_tap: RecorderTap,
    mirror_tap: UdpMirrorTap,
    agent_state: Arc<AgentSharedState>,
    on_event: Arc<dyn TelemetrySink>,
) {
    let mut pipeline = StreamPipeline::new(&config, 1, rec_tap, mirror_tap, agent_state);
    if let Ok(cfg) = runtime.fft_cfg.lock() {
        pipeline.fft.configure(cfg.enabled, cfg.channel, cfg.window_size);
    }
    let mut read_buf = [0u8; 4096];
    let start = Instant::now();
    let mut active_name = config.endpoint.clone();
    let mut port: Option<Box<dyn serialport::SerialPort>> = Some(initial_port);
    let mut desired_dtr = config.dtr;
    let mut desired_rts = config.rts;
    let hw_flow = parse_flow_control(&config.flow_control) == FlowControl::Hardware;
    let mut zero_reads = 0u32;

    let _ = on_event.send(TelemetryEvent::Log {
        level: "OK".into(),
        message: format!("Opened hardware port {active_name} ({:?})", config.protocol),
    });

    while !stop_flag.load(Ordering::Relaxed) {
        let mut disconnect_reason: Option<String> = None;

        if let Some(p) = port.as_mut() {
            while let Ok(cmd) = cmd_rx.try_recv() {
                match cmd {
                    SerialIoCmd::Write(bytes) => {
                        // Avoid blocking flush() (`FlushFileBuffers` can hang on unplugged Win11 USB-CDC).
                        if let Err(e) = p.write_all(&bytes) {
                            let _ = on_event.send(TelemetryEvent::Log {
                                level: "ERR".into(),
                                message: format!("串口发送失败: {e}"),
                            });
                            disconnect_reason = Some(format!("串口写入中断: {e}"));
                            break;
                        }
                    }
                    SerialIoCmd::SetSignals { dtr, rts } => {
                        if let Some(v) = dtr {
                            desired_dtr = Some(v);
                            if let Err(e) = p.write_data_terminal_ready(v) {
                                let _ = on_event.send(TelemetryEvent::Log {
                                    level: "ERR".into(),
                                    message: format!("设置 DTR 失败: {e}"),
                                });
                            }
                        }
                        if let Some(v) = rts {
                            desired_rts = Some(v);
                            if !hw_flow {
                                if let Err(e) = p.write_request_to_send(v) {
                                    let _ = on_event.send(TelemetryEvent::Log {
                                        level: "ERR".into(),
                                        message: format!("设置 RTS 失败: {e}"),
                                    });
                                }
                            }
                        }
                    }
                }
            }
        }

        if disconnect_reason.is_none() {
            if let Some(p) = port.as_mut() {
                match p.read(&mut read_buf) {
                    Ok(n) if n > 0 => {
                        zero_reads = 0;
                        let base_ms = start.elapsed().as_secs_f64() * 1000.0;
                        pipeline.ingest_bytes(&read_buf[..n], base_ms, &runtime, &on_event);
                    }
                    Ok(_) => {
                        zero_reads = zero_reads.saturating_add(1);
                        thread::sleep(Duration::from_millis(2));
                        if zero_reads >= 5 && p.bytes_to_read().is_err() {
                            disconnect_reason = Some("串口设备已断开 (EOF/句柄失效)".into());
                        } else if cfg!(unix) && zero_reads >= 25 {
                            disconnect_reason = Some("串口对端已挂断 (EOF)".into());
                        }
                    }
                    Err(ref e) if e.kind() == std::io::ErrorKind::TimedOut => {
                        zero_reads = 0;
                    }
                    Err(e) => {
                        disconnect_reason = Some(format!("串口读取中断: {e}"));
                    }
                }
            }
        }

        if let Some(reason) = disconnect_reason {
            // Drop the exclusive serial handle immediately before reconnect polling so
            // Win11 can tear down the device node and Linux does not shift ttyACM0 -> ttyACM1.
            port = None;
            ready.store(false, Ordering::Release);
            zero_reads = 0;

            if !config.auto_reconnect {
                pipeline.agent_state.on_disconnect();
                let _ = on_event.send(TelemetryEvent::Disconnected { reason });
                break;
            }

            let _ = on_event.send(TelemetryEvent::Status {
                state: "reconnecting".into(),
                message: format!("设备断开 ({active_name})，正在等待热插拔重连..."),
            });
            let _ = on_event.send(TelemetryEvent::Log {
                level: "ERR".into(),
                message: format!("{reason}; handle released, waiting for USB reconnect..."),
            });

            let mut reconnected = false;
            while !stop_flag.load(Ordering::Relaxed) {
                while let Ok(cmd) = cmd_rx.try_recv() {
                    if let SerialIoCmd::SetSignals { dtr, rts } = cmd {
                        if dtr.is_some() {
                            desired_dtr = dtr;
                        }
                        if rts.is_some() {
                            desired_rts = rts;
                        }
                    }
                }
                if let Some(matched) = find_matching_port(&active_name, usb_fp.as_ref()) {
                    if let Ok(new_port) =
                        open_configured_serial(&matched, &config, desired_dtr, desired_rts)
                    {
                        port = Some(new_port);
                        ready.store(true, Ordering::Release);
                        active_name = matched.clone();
                        reconnected = true;
                        let _ = on_event.send(TelemetryEvent::Status {
                            state: "connected".into(),
                            message: active_name.clone(),
                        });
                        let _ = on_event.send(TelemetryEvent::Log {
                            level: "OK".into(),
                            message: format!("Auto-reconnected to {active_name}"),
                        });
                        break;
                    }
                }
                thread::sleep(Duration::from_millis(400));
            }

            if !reconnected {
                break;
            }
        }

        pipeline.tick_and_flush(&runtime, &on_event);
    }

    ready.store(false, Ordering::Release);
    drop(port);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::protocol::justfloat::encode_justfloat;

    #[test]
    fn udp_loopback_decodes_justfloat_and_firewater() {
        let rx = UdpSocket::bind("127.0.0.1:0").unwrap();
        let addr = rx.local_addr().unwrap();
        let tx = UdpSocket::bind("127.0.0.1:0").unwrap();

        let pkt = encode_justfloat(&[1.25, -2.5, 3.75]);
        tx.send_to(&pkt, addr).unwrap();

        let mut buf = [0u8; 1024];
        let (n, _) = rx.recv_from(&mut buf).unwrap();
        let mut jf = FrameDecoder::try_new(StreamProtocol::JustFloat, None, None, false).unwrap();
        let (frames, _) = jf.push_bytes(&buf[..n]);
        assert_eq!(frames, vec![vec![1.25, -2.5, 3.75]]);

        tx.send_to(b"sim: 10.0, 20.5, -3.0\n", addr).unwrap();
        let (n2, _) = rx.recv_from(&mut buf).unwrap();
        let mut fw = FrameDecoder::try_new(StreamProtocol::FireWater, None, None, false).unwrap();
        let (frames2, logs2) = fw.push_bytes(&buf[..n2]);
        assert!(logs2.is_empty());
        assert_eq!(frames2, vec![vec![10.0, 20.5, -3.0]]);
    }

    #[test]
    fn tcp_loopback_decodes_stream() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();

        let handle = thread::spawn(move || {
            let mut client = TcpStream::connect(addr).unwrap();
            client.write_all(&encode_justfloat(&[42.0, 41.5])).unwrap();
            client.flush().unwrap();
        });

        let (mut srv, _) = listener.accept().unwrap();
        let mut buf = [0u8; 256];
        let n = srv.read(&mut buf).unwrap();
        let mut dec = FrameDecoder::try_new(StreamProtocol::JustFloat, None, None, false).unwrap();
        let (frames, _) = dec.push_bytes(&buf[..n]);
        assert_eq!(frames, vec![vec![42.0, 41.5]]);
        handle.join().unwrap();
    }

    #[test]
    fn builds_tx_payload_with_checksum() {
        let hex = build_tx_bytes("AA 55 01", "hex", "none", ChecksumKind::Crc16Modbus).unwrap();
        assert_eq!(hex.len(), 5);
        assert_eq!(&hex[..3], &[0xAA, 0x55, 0x01]);

        let txt = build_tx_bytes("ping", "text", "crlf", ChecksumKind::None).unwrap();
        assert_eq!(txt, b"ping\r\n");
    }

    #[test]
    fn serial_config_parsing_works() {
        assert_eq!(parse_data_bits(7), DataBits::Seven);
        assert_eq!(parse_data_bits(8), DataBits::Eight);
        assert_eq!(parse_parity("odd"), Parity::Odd);
        assert_eq!(parse_parity("even"), Parity::Even);
        assert_eq!(parse_parity("none"), Parity::None);
        assert_eq!(parse_stop_bits(2), StopBits::Two);
        assert_eq!(parse_stop_bits(1), StopBits::One);
        assert_eq!(parse_flow_control("hardware"), FlowControl::Hardware);
        assert_eq!(parse_flow_control("software"), FlowControl::Software);
        assert_eq!(parse_flow_control("none"), FlowControl::None);
    }

    #[test]
    fn channel_timebase_unwraps_u16_wraparound() {
        let cfg = ConnectConfig {
            source_kind: "mock".into(),
            endpoint: "MOCK://demo-6ch-1khz".into(),
            baud_rate: 921600,
            data_bits: 8,
            parity: "none".into(),
            stop_bits: 1,
            flow_control: "none".into(),
            protocol: StreamProtocol::JustFloat,
            timebase_mode: "channel".into(),
            sample_rate_hz: 1000.0,
            timestamp_channel: 0,
            auto_reconnect: true,
            regex_pattern: None,
            struct_schema: None,
            echo_parsed_lines: false,
            derived_channels: Vec::new(),
            dtr: None,
            rts: None,
        };
        let mut p = StreamPipeline::new(
            &cfg,
            1,
            RecorderTap::default(),
            UdpMirrorTap::default(),
            Arc::new(AgentSharedState::default()),
        );
        let t1 = p.resolve_channel_time_ms(65530.0, 1.0);
        let t2 = p.resolve_channel_time_ms(65535.0, 1.0);
        let t3 = p.resolve_channel_time_ms(5.0, 1.0);
        assert_eq!(t1, 65530.0);
        assert_eq!(t2, 65535.0);
        assert!((t3 - 65541.0).abs() < 1e-6, "expected 65541.0, got {t3}");
    }

    #[test]
    fn host_time_pll_smooths_usb_bursts_and_preserves_gaps() {
        let mut pll = HostTimePll::new(1000.0);
        let mut all_t = Vec::new();
        for b in 0..20 {
            let burst_ms = 8.0 * (b + 1) as f64;
            all_t.extend(pll.assign_burst(burst_ms, 8));
        }
        for w in all_t.windows(2) {
            let dt = w[1] - w[0];
            assert!(dt > 0.5 && dt < 1.5, "expected smooth ~1ms dt, got {dt}");
        }

        // Sub-millisecond back-to-back reads must stay strictly monotonic.
        let prev = *all_t.last().unwrap();
        let t_next = pll.assign_burst(prev + 0.1, 1);
        assert!(t_next[0] > prev, "expected monotonic timestamp after sub-ms read");

        // Real 100ms dropout must preserve a >80ms gap.
        let after_gap = pll.assign_burst(t_next[0] + 100.0, 1);
        assert!(
            after_gap[0] - t_next[0] > 80.0,
            "expected physical dropout preserved, got {}",
            after_gap[0] - t_next[0]
        );
    }

    fn make_usb_port(
        name: &str,
        vid: u16,
        pid: u16,
        sn: Option<&str>,
        interface: Option<u8>,
        location: Option<Location>,
    ) -> SerialPortInfo {
        SerialPortInfo {
            port_name: name.into(),
            port_type: SerialPortType::UsbPort(serialport::UsbPortInfo {
                vid,
                pid,
                serial_number: sn.map(str::to_string),
                manufacturer: None,
                product: None,
                interface,
                location,
            }),
        }
    }

    struct NoopSink;
    impl TelemetrySink for NoopSink {
        fn send(&self, _event: TelemetryEvent) -> bool {
            true
        }
    }

    #[test]
    fn reconnect_matching_guards_snless_and_pseudo_sn_devices() {
        assert!(!is_reliable_serial_number(None));
        assert!(!is_reliable_serial_number(Some("")));
        assert!(!is_reliable_serial_number(Some("6")));
        assert!(!is_reliable_serial_number(Some("6&1A2B3C&0&2")));
        assert!(is_reliable_serial_number(Some("STM32-0042ABCDEF")));

        let fp_pseudo = UsbFingerprint {
            vid: 0x1A86,
            pid: 0x7523,
            serial_number: Some("6".into()),
            interface: None,
            location: None,
        };
        let other_board = vec![make_usb_port("COM5", 0x1A86, 0x7523, Some("6"), None, None)];
        assert_eq!(
            match_port_from_list("COM3", Some(&fp_pseudo), &other_board),
            None
        );

        let same_name = vec![make_usb_port("COM3", 0x1A86, 0x7523, Some("6"), None, None)];
        assert_eq!(
            match_port_from_list("COM3", Some(&fp_pseudo), &same_name),
            Some("COM3".into())
        );
    }

    #[test]
    fn reconnect_matching_follows_location_real_sn_and_interface() {
        let loc_a = Location::new("1".into(), vec![1, 2]);
        let loc_b = Location::new("1".into(), vec![1, 3]);
        let fp_loc = UsbFingerprint {
            vid: 0x1A86,
            pid: 0x7523,
            serial_number: None,
            interface: Some(0),
            location: Some(loc_a.clone()),
        };
        let shifted = vec![
            make_usb_port("/dev/ttyUSB1", 0x1A86, 0x7523, None, Some(0), Some(loc_b)),
            make_usb_port("/dev/ttyUSB2", 0x1A86, 0x7523, None, Some(0), Some(loc_a)),
        ];
        assert_eq!(
            match_port_from_list("/dev/ttyUSB0", Some(&fp_loc), &shifted),
            Some("/dev/ttyUSB2".into())
        );

        let fp_composite = UsbFingerprint {
            vid: 0x0483,
            pid: 0x5740,
            serial_number: Some("REALSN123456".into()),
            interface: Some(2),
            location: None,
        };
        let composite_ports = vec![
            make_usb_port("/dev/ttyACM0", 0x0483, 0x5740, Some("REALSN123456"), Some(0), None),
            make_usb_port("/dev/ttyACM1", 0x0483, 0x5740, Some("REALSN123456"), Some(2), None),
        ];
        assert_eq!(
            match_port_from_list("/dev/ttyACM9", Some(&fp_composite), &composite_ports),
            Some("/dev/ttyACM1".into())
        );
    }

    #[test]
    fn periodic_tx_manager_repeats_and_stops_cleanly() {
        let mgr = PeriodicTxManager::default();
        let hits = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let hits_bg = hits.clone();
        let sender: PeriodicSendFn = Arc::new(move |_bytes: &[u8]| {
            hits_bg.fetch_add(1, Ordering::Relaxed);
            Ok(())
        });

        let gen = mgr.current_generation();
        mgr.start("loop1".into(), b"PING\n".to_vec(), 25, sender, gen);
        assert_eq!(mgr.active_ids(), vec!["loop1".to_string()]);
        thread::sleep(Duration::from_millis(95));
        mgr.stop("loop1");
        assert!(mgr.active_ids().is_empty());
        let count_after_stop = hits.load(Ordering::Relaxed);
        assert!(count_after_stop >= 2, "expected >=2 ticks, got {count_after_stop}");

        thread::sleep(Duration::from_millis(60));
        assert_eq!(hits.load(Ordering::Relaxed), count_after_stop);
    }

    #[test]
    fn estop_and_disconnect_clear_periodic_tx_and_reset_unlocks() {
        let mgr = Arc::new(SessionManager::default());
        let sink: Arc<dyn TelemetrySink> = Arc::new(NoopSink);
        let cfg = ConnectConfig {
            source_kind: "mock".into(),
            endpoint: "MOCK://demo-6ch-1khz".into(),
            baud_rate: 921600,
            data_bits: 8,
            parity: "none".into(),
            stop_bits: 1,
            flow_control: "none".into(),
            protocol: StreamProtocol::JustFloat,
            timebase_mode: "fixed_rate".into(),
            sample_rate_hz: 1000.0,
            timestamp_channel: 0,
            auto_reconnect: false,
            regex_pattern: None,
            struct_schema: None,
            echo_parsed_lines: false,
            derived_channels: Vec::new(),
            dtr: None,
            rts: None,
        };
        mgr.connect(cfg, sink).unwrap();
        mgr.start_periodic_tx(PeriodicTxSpec {
            id: "hb".into(),
            payload: "HB".into(),
            mode: "text".into(),
            line_ending: "lf".into(),
            checksum: ChecksumKind::None,
            interval_ms: 30,
        })
        .unwrap();
        assert_eq!(mgr.get_session_state().active_periodic_ids, vec!["hb".to_string()]);

        mgr.trigger_estop(Some("ESTOP".into()), Some("text".into()), Some(ChecksumKind::Sum8))
            .unwrap();
        let st = mgr.get_session_state();
        assert!(st.estop_locked);
        assert!(st.active_periodic_ids.is_empty());

        mgr.reset_estop().unwrap();
        assert!(!mgr.get_session_state().estop_locked);

        mgr.start_periodic_tx(PeriodicTxSpec {
            id: "hb2".into(),
            payload: "HB".into(),
            mode: "text".into(),
            line_ending: "lf".into(),
            checksum: ChecksumKind::None,
            interval_ms: 30,
        })
        .unwrap();
        mgr.disconnect().unwrap();
        let st2 = mgr.get_session_state();
        assert!(!st2.connected);
        assert!(st2.active_periodic_ids.is_empty());
    }

    #[test]
    fn hot_timebase_and_metrics_sync_updates_pipeline_and_agent_state() {
        let cfg = ConnectConfig {
            source_kind: "mock".into(),
            endpoint: "MOCK://demo-6ch-1khz".into(),
            baud_rate: 921600,
            data_bits: 8,
            parity: "none".into(),
            stop_bits: 1,
            flow_control: "none".into(),
            protocol: StreamProtocol::JustFloat,
            timebase_mode: "fixed_rate".into(),
            sample_rate_hz: 50.0,
            timestamp_channel: 0,
            auto_reconnect: false,
            regex_pattern: None,
            struct_schema: None,
            echo_parsed_lines: false,
            derived_channels: Vec::new(),
            dtr: None,
            rts: None,
        };
        let agent_state = Arc::new(AgentSharedState::default());
        let mut p = StreamPipeline::new(
            &cfg,
            5,
            RecorderTap::default(),
            UdpMirrorTap::default(),
            agent_state.clone(),
        );
        let runtime = RuntimeHandles {
            ch_cfg: Arc::new(Mutex::new((0, 1))),
            ch_dirty: Arc::new(AtomicBool::new(false)),
            fft_cfg: Arc::new(Mutex::new(FftConfig::default())),
            fft_dirty: Arc::new(AtomicBool::new(false)),
            derived_cfg: Arc::new(Mutex::new(Vec::new())),
            derived_dirty: Arc::new(AtomicBool::new(false)),
            timebase_cfg: Arc::new(Mutex::new(TimebaseConfig {
                timebase_mode: "fixed_rate".into(),
                sample_rate_hz: 50.0,
                timestamp_channel: 0,
            })),
            timebase_dirty: Arc::new(AtomicBool::new(false)),
            hex_cap: Arc::new(AtomicBool::new(false)),
        };
        let sink: Arc<dyn TelemetrySink> = Arc::new(NoopSink);

        // Old frame pair: ch0=10, ch1=10 (err=0), ch2=2, ch4=5 (err=-3 if misbound)
        let pkt = encode_justfloat(&[10.0, 10.0, 2.0, 0.0, 5.0]);
        for _ in 0..3 {
            p.ingest_bytes(&pkt, 0.0, &runtime, &sink);
        }
        assert_eq!(p.batch_t.len(), 3);
        assert!((p.batch_t[1] - p.batch_t[0] - 20.0).abs() < 1e-6);
        assert!((p.batch_t[2] - p.batch_t[1] - 20.0).abs() < 1e-6);
        assert!(p.analytics.metrics().current_err.abs() < 1e-5);

        // Hot-switch to 200 Hz (5 ms step) and rebind metrics to (2, 4)
        {
            let mut tb = runtime.timebase_cfg.lock().unwrap();
            tb.sample_rate_hz = 200.0;
        }
        runtime.timebase_dirty.store(true, Ordering::SeqCst);
        *runtime.ch_cfg.lock().unwrap() = (2, 4);
        runtime.ch_dirty.store(true, Ordering::SeqCst);

        let pkt2 = encode_justfloat(&[10.0, 10.0, 2.0, 0.0, 5.0]);
        for _ in 0..3 {
            p.ingest_bytes(&pkt2, 0.0, &runtime, &sink);
        }
        assert_eq!(p.batch_t.len(), 6);
        assert!(p.batch_t[3] > p.batch_t[2], "timestamp must stay strictly monotonic");
        assert!((p.batch_t[4] - p.batch_t[3] - 5.0).abs() < 1e-6);
        assert!((p.batch_t[5] - p.batch_t[4] - 5.0).abs() < 1e-6);
        assert!((p.analytics.metrics().current_err - (-3.0)).abs() < 1e-5);

        // Verify SessionManager updates agent_state nominalSampleRateHz and resets ring metrics
        let mgr = SessionManager::default();
        mgr.agent_state.on_connect(ConnectionSnapshot {
            connected: true,
            source_kind: "mock".into(),
            endpoint: "MOCK://demo-6ch-1khz".into(),
            protocol: "just_float".into(),
            sample_rate_hz: 50.0,
            timebase_mode: "fixed_rate".into(),
            ..ConnectionSnapshot::default()
        });
        mgr.agent_state.push_batch(
            &[0.0],
            &[vec![1.0]],
            1,
            ControlMetrics {
                current_err: 9.5,
                ..ControlMetrics::default()
            },
            50.0,
            0,
            100.0,
        );
        mgr.set_timebase_config(Some("fixed_rate".into()), Some(200.0), Some(1))
            .unwrap();
        let snap = mgr.agent_state.get_status_json(RecordingStatus::default());
        assert_eq!(snap["nominalSampleRateHz"], 200.0);
        assert_eq!(snap["metrics"]["currentErr"], 0.0);
    }
}
