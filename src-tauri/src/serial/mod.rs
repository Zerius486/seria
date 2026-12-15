pub mod mock;
pub mod ports;

use crate::agent::server::{AgentBridgeServer, AgentHost};
use crate::agent::state::{
    AgentBridgeConfig, AgentBridgeStatus, AgentSharedState, ConnectionSnapshot,
    WorkspaceSyncPayload,
};
use crate::analytics::fft::{FftAnalyzer, FftFrame};
use crate::analytics::{ControlAnalytics, ControlMetrics};
use crate::error::AppError;
use crate::protocol::checksum::{append_checksum, parse_hex_bytes, ChecksumKind};
use crate::protocol::custom_struct::StructSchema;
use crate::protocol::{FrameDecoder, StreamProtocol};
use crate::recorder::{
    RecordMarker, RecordStartConfig, RecorderManager, RecorderTap, RecordingStatus,
    RecordingSummary,
};
use mock::{MockMode, MockPlant};
use ports::PortInfo;
use serde::{Deserialize, Serialize};
use serialport::{DataBits, FlowControl, Parity, SerialPortType, StopBits};
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream, UdpSocket};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;
use tauri::AppHandle;

const MAX_STREAM_CHANNELS: usize = 16;
const FLUSH_INTERVAL: Duration = Duration::from_micros(8_000);
const METRICS_INTERVAL: Duration = Duration::from_millis(80);
const FFT_INTERVAL: Duration = Duration::from_millis(100);
const HEX_INTERVAL: Duration = Duration::from_millis(80);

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

#[derive(Clone)]
enum TxSink {
    None,
    Serial(Arc<Mutex<Option<Box<dyn serialport::SerialPort>>>>),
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
            Self::Serial(slot) => {
                let mut guard = slot
                    .lock()
                    .map_err(|_| AppError::Message("Serial TX lock poisoned".into()))?;
                if let Some(w) = guard.as_mut() {
                    w.write_all(data)?;
                    w.flush()?;
                    Ok(())
                } else {
                    Err(AppError::Message("串口正在重连中，请稍候".into()))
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
        if let Self::Serial(slot) = self {
            let mut guard = slot
                .lock()
                .map_err(|_| AppError::Message("Serial TX lock poisoned".into()))?;
            if let Some(w) = guard.as_mut() {
                if let Some(v) = dtr {
                    w.write_data_terminal_ready(v)
                        .map_err(|e| AppError::Message(format!("设置 DTR 失败: {e}")))?;
                }
                if let Some(v) = rts {
                    w.write_request_to_send(v)
                        .map_err(|e| AppError::Message(format!("设置 RTS 失败: {e}")))?;
                }
            }
        }
        Ok(())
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

struct ActiveSession {
    stop_flag: Arc<AtomicBool>,
    tx_sink: TxSink,
    join_handle: Option<JoinHandle<()>>,
}

pub struct SessionManager {
    active: Mutex<Option<ActiveSession>>,
    analytics_channels: Arc<Mutex<(usize, usize)>>,
    analytics_dirty: Arc<AtomicBool>,
    fft_config: Arc<Mutex<FftConfig>>,
    fft_dirty: Arc<AtomicBool>,
    hex_capture: Arc<AtomicBool>,
    pub recorder: RecorderManager,
    pub agent_state: Arc<AgentSharedState>,
    agent_server: Mutex<AgentBridgeServer>,
    app_handle: Mutex<Option<AppHandle>>,
}

impl Default for SessionManager {
    fn default() -> Self {
        Self {
            active: Mutex::new(None),
            analytics_channels: Arc::new(Mutex::new((0, 1))),
            analytics_dirty: Arc::new(AtomicBool::new(false)),
            fft_config: Arc::new(Mutex::new(FftConfig::default())),
            fft_dirty: Arc::new(AtomicBool::new(false)),
            hex_capture: Arc::new(AtomicBool::new(false)),
            recorder: RecorderManager::default(),
            agent_state: Arc::new(AgentSharedState::default()),
            agent_server: Mutex::new(AgentBridgeServer::default()),
            app_handle: Mutex::new(None),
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

    fn app_handle(&self) -> Option<AppHandle> {
        self.app_handle.lock().ok().and_then(|g| g.clone())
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
            ref_channel.min(MAX_STREAM_CHANNELS - 1),
            actual_channel.min(MAX_STREAM_CHANNELS - 1),
        );
        self.analytics_dirty.store(true, Ordering::SeqCst);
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
            channel: channel.min(MAX_STREAM_CHANNELS - 1),
            window_size,
        };
        self.fft_dirty.store(true, Ordering::SeqCst);
        Ok(())
    }

    pub fn set_hex_capture(&self, enabled: bool) -> Result<(), AppError> {
        self.hex_capture.store(enabled, Ordering::SeqCst);
        Ok(())
    }

    pub fn reset_metrics(&self) -> Result<(), AppError> {
        self.analytics_dirty.store(true, Ordering::SeqCst);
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

    pub fn set_app_handle(&self, handle: AppHandle) {
        if let Ok(mut g) = self.app_handle.lock() {
            *g = Some(handle);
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
        Ok(self.agent_state.status(srv.is_running()))
    }

    pub fn get_agent_bridge_status(&self) -> Result<AgentBridgeStatus, AppError> {
        let srv = self
            .agent_server
            .lock()
            .map_err(|_| AppError::Message("Agent server lock poisoned".into()))?;
        Ok(self.agent_state.status(srv.is_running()))
    }

    pub fn sync_agent_workspace(&self, payload: WorkspaceSyncPayload) -> Result<(), AppError> {
        self.agent_state.sync_workspace(payload);
        Ok(())
    }

    pub fn resolve_agent_action(&self, id: &str, approved: bool) -> Result<(), AppError> {
        self.agent_state.resolve_pending_action(id, approved)
    }

    pub fn shutdown_agent_bridge(&self) {
        if let Ok(mut srv) = self.agent_server.lock() {
            srv.stop();
        }
    }

    pub fn disconnect(&self) -> Result<(), AppError> {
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
        on_event: Channel<TelemetryEvent>,
    ) -> Result<(), AppError> {
        self.disconnect()?;

        self.agent_state.on_connect(ConnectionSnapshot {
            connected: true,
            source_kind: config.source_kind.clone(),
            endpoint: config.endpoint.clone(),
            protocol: format!("{:?}", config.protocol).to_ascii_lowercase(),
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
        let ch_cfg = self.analytics_channels.clone();
        let ch_dirty = self.analytics_dirty.clone();
        let fft_cfg = self.fft_config.clone();
        let fft_dirty = self.fft_dirty.clone();
        let hex_cap = self.hex_capture.clone();
        let rec_tap = self.recorder.tap();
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
                            ch_cfg,
                            ch_dirty,
                            fft_cfg,
                            fft_dirty,
                            hex_cap,
                            rec_tap,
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
                            ch_cfg,
                            ch_dirty,
                            fft_cfg,
                            fft_dirty,
                            hex_cap,
                            rec_tap,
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
                            ch_cfg,
                            ch_dirty,
                            fft_cfg,
                            fft_dirty,
                            hex_cap,
                            rec_tap,
                            agent_st,
                            on_event,
                        );
                    })
                    .map_err(AppError::Io)?;
                (TxSink::Tcp(tx_slot), h)
            }
            "tcp_client" => {
                let stream = TcpStream::connect(&config.endpoint).map_err(|e| {
                    self.agent_state.on_disconnect();
                    AppError::Message(format!("TCP 连接失败 ({}): {e}", config.endpoint))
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
                            ch_cfg,
                            ch_dirty,
                            fft_cfg,
                            fft_dirty,
                            hex_cap,
                            rec_tap,
                            agent_st,
                            on_event,
                        );
                    })
                    .map_err(AppError::Io)?;
                (TxSink::Tcp(tx_slot), h)
            }
            _ => {
                let usb_fingerprint = find_usb_fingerprint(&config.endpoint);
                let port = open_configured_serial(&config.endpoint, &config).map_err(|e| {
                    self.agent_state.on_disconnect();
                    AppError::from_serial_error(&config.endpoint, e)
                })?;
                let rx_port = port.try_clone().map_err(|e| {
                    self.agent_state.on_disconnect();
                    AppError::from_serial_error(&config.endpoint, e)
                })?;
                let tx_slot = Arc::new(Mutex::new(Some(port)));
                let tx_slot_rx = tx_slot.clone();

                let h = thread::Builder::new()
                    .name("seria-serial-rx".into())
                    .spawn(move || {
                        run_serial_loop(
                            config,
                            usb_fingerprint,
                            rx_port,
                            tx_slot_rx,
                            stop_clone,
                            ch_cfg,
                            ch_dirty,
                            fft_cfg,
                            fft_dirty,
                            hex_cap,
                            rec_tap,
                            agent_st,
                            on_event,
                        );
                    })
                    .map_err(AppError::Io)?;
                (TxSink::Serial(tx_slot), h)
            }
        };

        let mut guard = self
            .active
            .lock()
            .map_err(|_| AppError::Message("Session lock poisoned".into()))?;
        *guard = Some(ActiveSession {
            stop_flag,
            tx_sink,
            join_handle: Some(handle),
        });
        Ok(())
    }

    pub fn send_payload(
        &self,
        payload: String,
        mode: String,
        line_ending: String,
        checksum: ChecksumKind,
    ) -> Result<(), AppError> {
        let bytes = build_tx_bytes(&payload, &mode, &line_ending, checksum)?;
        if bytes.is_empty() {
            return Ok(());
        }
        let guard = self
            .active
            .lock()
            .map_err(|_| AppError::Message("Session lock poisoned".into()))?;
        let session = guard.as_ref().ok_or(AppError::NotConnected)?;
        session.tx_sink.write_bytes(&bytes)
    }

    pub fn trigger_estop(
        &self,
        payload: Option<String>,
        mode: Option<String>,
    ) -> Result<(), AppError> {
        let app = self.app_handle();
        self.agent_state.lock_by_estop(app.as_ref());
        let p = payload.unwrap_or_else(|| "ESTOP".to_string());
        let m = mode.unwrap_or_else(|| "text".to_string());
        let le = if m == "text" { "lf" } else { "none" };
        self.send_payload(p, m, le.to_string(), ChecksumKind::None)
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
            "crlf" => {
                if !out.ends_with(b"\r\n") {
                    out.extend_from_slice(b"\r\n");
                }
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
                });
            }
        }
    }
    None
}

fn find_matching_port(preferred_name: &str, fp: Option<&UsbFingerprint>) -> Option<String> {
    let ports = serialport::available_ports().ok()?;
    if let Some(target_fp) = fp {
        for p in &ports {
            if let SerialPortType::UsbPort(usb) = &p.port_type {
                let serial_match = match (&target_fp.serial_number, &usb.serial_number) {
                    (Some(a), Some(b)) => a == b,
                    (None, None) => true,
                    _ => false,
                };
                if usb.vid == target_fp.vid && usb.pid == target_fp.pid && serial_match {
                    return Some(p.port_name.clone());
                }
            }
        }
    }
    ports
        .into_iter()
        .find(|p| p.port_name == preferred_name)
        .map(|p| p.port_name)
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
) -> Result<Box<dyn serialport::SerialPort>, serialport::Error> {
    serialport::new(port_name, config.baud_rate)
        .data_bits(parse_data_bits(config.data_bits))
        .parity(parse_parity(&config.parity))
        .stop_bits(parse_stop_bits(config.stop_bits))
        .flow_control(parse_flow_control(&config.flow_control))
        .timeout(Duration::from_millis(4))
        .open()
}

struct StreamPipeline {
    decoder: FrameDecoder,
    analytics: ControlAnalytics,
    fft: FftAnalyzer,
    recorder_tap: RecorderTap,
    agent_state: Arc<AgentSharedState>,
    timebase_mode: String,
    sample_rate_hz: f32,
    timestamp_channel: usize,
    fixed_time_ms: f64,
    last_raw_ch_ts: Option<f64>,
    ch_ts_wrap_offset: f64,
    last_emitted_t_ms: Option<f64>,
    frame_seq: u32,
    batch_t: Vec<f64>,
    batch_ch: Vec<Vec<f32>>,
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
        agent_state: Arc<AgentSharedState>,
    ) -> Self {
        Self {
            decoder: FrameDecoder::new(
                config.protocol,
                config.regex_pattern.as_deref(),
                config.struct_schema.clone(),
            ),
            analytics: ControlAnalytics::new(2000, 5.0),
            fft: FftAnalyzer::new(),
            recorder_tap,
            agent_state,
            timebase_mode: config.timebase_mode.clone(),
            sample_rate_hz: config.sample_rate_hz.max(1.0),
            timestamp_channel: config.timestamp_channel.min(MAX_STREAM_CHANNELS - 1),
            fixed_time_ms: 0.0,
            last_raw_ch_ts: None,
            ch_ts_wrap_offset: 0.0,
            last_emitted_t_ms: None,
            frame_seq: 0,
            batch_t: Vec::with_capacity(64),
            batch_ch: vec![Vec::with_capacity(64); MAX_STREAM_CHANNELS],
            detected_channels: initial_channels.clamp(1, MAX_STREAM_CHANNELS),
            hex_buf: Vec::with_capacity(1024),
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

    fn ingest_bytes(
        &mut self,
        bytes: &[u8],
        base_ms: f64,
        ref_ch: usize,
        act_ch: usize,
        hex_capture: bool,
        on_event: &Channel<TelemetryEvent>,
    ) {
        self.bytes_in_window += bytes.len();
        self.agent_state.push_raw_rx(bytes);
        if hex_capture && self.hex_buf.len() < 2048 {
            let take = bytes.len().min(2048 - self.hex_buf.len());
            self.hex_buf.extend_from_slice(&bytes[..take]);
        }

        let (frames, logs) = self.decoder.push_bytes(bytes);

        for line in logs {
            self.agent_state.push_log("INFO", &line);
            let _ = on_event.send(TelemetryEvent::Log {
                level: "INFO".into(),
                message: line,
            });
        }

        let dt_s = 1.0 / self.sample_rate_hz;
        let dt_ms = 1000.0 / self.sample_rate_hz as f64;
        let fcount = frames.len().max(1) as f64;
        let rec_active = self.recorder_tap.is_active();

        for (i, frame) in frames.into_iter().enumerate() {
            let n = frame.len().min(MAX_STREAM_CHANNELS);
            if n > self.detected_channels {
                self.detected_channels = n;
            }
            if let (Some(&r), Some(&a)) = (frame.get(ref_ch), frame.get(act_ch)) {
                self.analytics.push_sample(r, a, dt_s);
            }
            if let Some(&fft_val) = frame.get(self.fft.channel) {
                self.fft.push_sample(fft_val);
            }

            let t_ms = match self.timebase_mode.as_str() {
                "host_time" => base_ms + (i as f64 / fcount),
                "channel" => {
                    if let Some(&raw_ts) = frame.get(self.timestamp_channel) {
                        self.resolve_channel_time_ms(raw_ts as f64, dt_ms)
                    } else {
                        let cur = self.fixed_time_ms;
                        self.fixed_time_ms += dt_ms;
                        cur
                    }
                }
                _ => {
                    let cur = self.fixed_time_ms;
                    self.fixed_time_ms += dt_ms;
                    cur
                }
            };

            if rec_active {
                self.recorder_tap
                    .push_frame(t_ms, self.frame_seq, frame[..n].to_vec());
            }
            self.frame_seq = self.frame_seq.wrapping_add(1);

            self.batch_t.push(t_ms);
            for (ch_idx, buf) in self
                .batch_ch
                .iter_mut()
                .enumerate()
                .take(MAX_STREAM_CHANNELS)
            {
                buf.push(frame.get(ch_idx).copied().unwrap_or(0.0));
            }
            self.frames_in_window += 1;
        }
    }

    fn tick_and_flush(
        &mut self,
        ch_dirty: &Arc<AtomicBool>,
        fft_cfg: &Arc<Mutex<FftConfig>>,
        fft_dirty: &Arc<AtomicBool>,
        on_event: &Channel<TelemetryEvent>,
    ) {
        if ch_dirty.swap(false, Ordering::SeqCst) {
            self.analytics = ControlAnalytics::new(2000, 5.0);
            self.cached_metrics = ControlMetrics::default();
        }

        if fft_dirty.swap(false, Ordering::SeqCst) {
            if let Ok(cfg) = fft_cfg.lock() {
                self.fft.configure(cfg.enabled, cfg.channel, cfg.window_size);
            }
        }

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
            let fs = if self.frame_rate_hz > 20.0 && self.timebase_mode == "host_time" {
                self.frame_rate_hz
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

            let dropped = self.decoder.dropped_frames();
            if self.recorder_tap.is_active() {
                self.recorder_tap.set_decoder_dropped(dropped);
            }

            self.agent_state.push_batch(
                &send_t,
                &send_ch,
                self.detected_channels,
                self.cached_metrics.clone(),
                self.frame_rate_hz,
                dropped,
                self.rx_bytes_per_sec,
            );

            let _ = on_event.send(TelemetryEvent::Batch {
                timestamps_ms: send_t,
                channel_count: self.detected_channels,
                channels: send_ch,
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
    ch_cfg: Arc<Mutex<(usize, usize)>>,
    ch_dirty: Arc<AtomicBool>,
    fft_cfg: Arc<Mutex<FftConfig>>,
    fft_dirty: Arc<AtomicBool>,
    hex_cap: Arc<AtomicBool>,
    rec_tap: RecorderTap,
    agent_state: Arc<AgentSharedState>,
    on_event: Channel<TelemetryEvent>,
) {
    let mut plant = MockPlant::new(mode);
    let mut pipeline = StreamPipeline::new(&config, 6, rec_tap, agent_state);
    if let Ok(cfg) = fft_cfg.lock() {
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
        let (ref_ch, act_ch) = ch_cfg.lock().map(|g| *g).unwrap_or((0, 1));
        let hc = hex_cap.load(Ordering::Relaxed);
        let now = Instant::now();
        let mut steps = 0;

        while now >= next_tick && steps < 32 {
            let raw = plant.step_encoded();
            let base_ms = start.elapsed().as_secs_f64() * 1000.0;
            pipeline.ingest_bytes(&raw, base_ms, ref_ch, act_ch, hc, &on_event);
            next_tick += Duration::from_millis(1);
            steps += 1;
        }
        if steps == 32 && now > next_tick {
            next_tick = now;
        }

        pipeline.tick_and_flush(&ch_dirty, &fft_cfg, &fft_dirty, &on_event);
        thread::sleep(Duration::from_millis(1));
    }
}

#[allow(clippy::too_many_arguments)]
fn run_udp_loop(
    config: ConnectConfig,
    socket: Arc<UdpSocket>,
    last_peer: Arc<Mutex<Option<SocketAddr>>>,
    stop_flag: Arc<AtomicBool>,
    ch_cfg: Arc<Mutex<(usize, usize)>>,
    ch_dirty: Arc<AtomicBool>,
    fft_cfg: Arc<Mutex<FftConfig>>,
    fft_dirty: Arc<AtomicBool>,
    hex_cap: Arc<AtomicBool>,
    rec_tap: RecorderTap,
    agent_state: Arc<AgentSharedState>,
    on_event: Channel<TelemetryEvent>,
) {
    let mut pipeline = StreamPipeline::new(&config, 1, rec_tap, agent_state);
    if let Ok(cfg) = fft_cfg.lock() {
        pipeline.fft.configure(cfg.enabled, cfg.channel, cfg.window_size);
    }
    let mut buf = [0u8; 8192];
    let start = Instant::now();

    let _ = on_event.send(TelemetryEvent::Log {
        level: "OK".into(),
        message: format!("Listening UDP {} ({:?})", config.endpoint, config.protocol),
    });

    while !stop_flag.load(Ordering::Relaxed) {
        let (ref_ch, act_ch) = ch_cfg.lock().map(|g| *g).unwrap_or((0, 1));
        let hc = hex_cap.load(Ordering::Relaxed);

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
                    pipeline.ingest_bytes(&pkt, base_ms, ref_ch, act_ch, hc, &on_event);
                } else {
                    pipeline.ingest_bytes(&buf[..n], base_ms, ref_ch, act_ch, hc, &on_event);
                }
            }
            Ok(_) => {}
            Err(ref e)
                if e.kind() == std::io::ErrorKind::WouldBlock
                    || e.kind() == std::io::ErrorKind::TimedOut => {}
            Err(e) => {
                pipeline.agent_state.on_disconnect();
                let _ = on_event.send(TelemetryEvent::Disconnected {
                    reason: format!("UDP 接收异常: {e}"),
                });
                break;
            }
        }

        pipeline.tick_and_flush(&ch_dirty, &fft_cfg, &fft_dirty, &on_event);
    }
}

#[allow(clippy::too_many_arguments)]
fn run_tcp_server_loop(
    config: ConnectConfig,
    listener: TcpListener,
    tx_slot: Arc<Mutex<Option<TcpStream>>>,
    stop_flag: Arc<AtomicBool>,
    ch_cfg: Arc<Mutex<(usize, usize)>>,
    ch_dirty: Arc<AtomicBool>,
    fft_cfg: Arc<Mutex<FftConfig>>,
    fft_dirty: Arc<AtomicBool>,
    hex_cap: Arc<AtomicBool>,
    rec_tap: RecorderTap,
    agent_state: Arc<AgentSharedState>,
    on_event: Channel<TelemetryEvent>,
) {
    let mut pipeline = StreamPipeline::new(&config, 1, rec_tap, agent_state);
    if let Ok(cfg) = fft_cfg.lock() {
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
                    let (ref_ch, act_ch) = ch_cfg.lock().map(|g| *g).unwrap_or((0, 1));
                    let hc = hex_cap.load(Ordering::Relaxed);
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
                            pipeline.ingest_bytes(&buf[..n], base_ms, ref_ch, act_ch, hc, &on_event);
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
                    pipeline.tick_and_flush(&ch_dirty, &fft_cfg, &fft_dirty, &on_event);
                }

                if let Ok(mut guard) = tx_slot.lock() {
                    *guard = None;
                }
            }
            Err(ref e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                pipeline.tick_and_flush(&ch_dirty, &fft_cfg, &fft_dirty, &on_event);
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
    ch_cfg: Arc<Mutex<(usize, usize)>>,
    ch_dirty: Arc<AtomicBool>,
    fft_cfg: Arc<Mutex<FftConfig>>,
    fft_dirty: Arc<AtomicBool>,
    hex_cap: Arc<AtomicBool>,
    rec_tap: RecorderTap,
    agent_state: Arc<AgentSharedState>,
    on_event: Channel<TelemetryEvent>,
) {
    let mut pipeline = StreamPipeline::new(&config, 1, rec_tap, agent_state);
    if let Ok(cfg) = fft_cfg.lock() {
        pipeline.fft.configure(cfg.enabled, cfg.channel, cfg.window_size);
    }
    let mut buf = [0u8; 8192];
    let start = Instant::now();

    let _ = on_event.send(TelemetryEvent::Log {
        level: "OK".into(),
        message: format!("Connected TCP server {} ({:?})", config.endpoint, config.protocol),
    });

    while !stop_flag.load(Ordering::Relaxed) {
        let (ref_ch, act_ch) = ch_cfg.lock().map(|g| *g).unwrap_or((0, 1));
        let hc = hex_cap.load(Ordering::Relaxed);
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
                pipeline.ingest_bytes(&buf[..n], base_ms, ref_ch, act_ch, hc, &on_event);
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
        pipeline.tick_and_flush(&ch_dirty, &fft_cfg, &fft_dirty, &on_event);
    }
}

#[allow(clippy::too_many_arguments)]
fn run_serial_loop(
    config: ConnectConfig,
    usb_fp: Option<UsbFingerprint>,
    mut port: Box<dyn serialport::SerialPort>,
    tx_slot: Arc<Mutex<Option<Box<dyn serialport::SerialPort>>>>,
    stop_flag: Arc<AtomicBool>,
    ch_cfg: Arc<Mutex<(usize, usize)>>,
    ch_dirty: Arc<AtomicBool>,
    fft_cfg: Arc<Mutex<FftConfig>>,
    fft_dirty: Arc<AtomicBool>,
    hex_cap: Arc<AtomicBool>,
    rec_tap: RecorderTap,
    agent_state: Arc<AgentSharedState>,
    on_event: Channel<TelemetryEvent>,
) {
    let mut pipeline = StreamPipeline::new(&config, 1, rec_tap, agent_state);
    if let Ok(cfg) = fft_cfg.lock() {
        pipeline.fft.configure(cfg.enabled, cfg.channel, cfg.window_size);
    }
    let mut read_buf = [0u8; 4096];
    let start = Instant::now();
    let mut active_name = config.endpoint.clone();

    let _ = on_event.send(TelemetryEvent::Log {
        level: "OK".into(),
        message: format!("Opened hardware port {active_name} ({:?})", config.protocol),
    });

    while !stop_flag.load(Ordering::Relaxed) {
        let (ref_ch, act_ch) = ch_cfg.lock().map(|g| *g).unwrap_or((0, 1));
        let hc = hex_cap.load(Ordering::Relaxed);
        match port.read(&mut read_buf) {
            Ok(n) if n > 0 => {
                let base_ms = start.elapsed().as_secs_f64() * 1000.0;
                pipeline.ingest_bytes(&read_buf[..n], base_ms, ref_ch, act_ch, hc, &on_event);
            }
            Ok(_) => {}
            Err(ref e) if e.kind() == std::io::ErrorKind::TimedOut => {}
            Err(e) => {
                if !config.auto_reconnect {
                    pipeline.agent_state.on_disconnect();
                    let _ = on_event.send(TelemetryEvent::Disconnected {
                        reason: format!("串口读取中断: {e}"),
                    });
                    break;
                }

                if let Ok(mut guard) = tx_slot.lock() {
                    *guard = None;
                }
                let _ = on_event.send(TelemetryEvent::Status {
                    state: "reconnecting".into(),
                    message: format!("设备断开 ({active_name})，正在等待热插拔重连..."),
                });
                let _ = on_event.send(TelemetryEvent::Log {
                    level: "ERR".into(),
                    message: format!("Port disconnected ({e}); waiting for USB fingerprint reconnect..."),
                });

                let mut reconnected = false;
                while !stop_flag.load(Ordering::Relaxed) {
                    if let Some(matched) = find_matching_port(&active_name, usb_fp.as_ref()) {
                        if let Ok(new_port) = open_configured_serial(&matched, &config) {
                            if let Ok(new_rx) = new_port.try_clone() {
                                if let Ok(mut guard) = tx_slot.lock() {
                                    *guard = Some(new_port);
                                }
                                port = new_rx;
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
                    }
                    thread::sleep(Duration::from_millis(400));
                }

                if !reconnected {
                    break;
                }
            }
        }
        pipeline.tick_and_flush(&ch_dirty, &fft_cfg, &fft_dirty, &on_event);
    }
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
        let mut jf = FrameDecoder::new(StreamProtocol::JustFloat, None, None);
        let (frames, _) = jf.push_bytes(&buf[..n]);
        assert_eq!(frames, vec![vec![1.25, -2.5, 3.75]]);

        tx.send_to(b"sim: 10.0, 20.5, -3.0\n", addr).unwrap();
        let (n2, _) = rx.recv_from(&mut buf).unwrap();
        let mut fw = FrameDecoder::new(StreamProtocol::FireWater, None, None);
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
        let mut dec = FrameDecoder::new(StreamProtocol::JustFloat, None, None);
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
        };
        let mut p = StreamPipeline::new(
            &cfg,
            1,
            RecorderTap::default(),
            Arc::new(AgentSharedState::default()),
        );
        let t1 = p.resolve_channel_time_ms(65530.0, 1.0);
        let t2 = p.resolve_channel_time_ms(65535.0, 1.0);
        let t3 = p.resolve_channel_time_ms(5.0, 1.0);
        assert_eq!(t1, 65530.0);
        assert_eq!(t2, 65535.0);
        assert!((t3 - 65541.0).abs() < 1e-6, "expected 65541.0, got {t3}");
    }
}
