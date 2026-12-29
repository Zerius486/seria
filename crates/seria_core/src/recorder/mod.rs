use crate::analytics::derived::MAX_RAW_CHANNELS;
use crate::error::AppError;
pub mod export;
use crossbeam_channel::{bounded, Receiver, Sender, TrySendError};
use mcap::records::{MessageHeader, Metadata};
use mcap::{Compression, MessageStream, WriteOptions, Writer};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, HashSet};
use std::fs::{self, File};
use std::io::{BufWriter, Seek, Write as IoWrite};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex,
};
use std::thread::{self, JoinHandle};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

const RECORD_CHANNEL_CAP: usize = 8192;
const MAX_GAP_SEGMENTS: usize = 256;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChannelMetaInfo {
    pub index: usize,
    #[serde(default)]
    pub alias: String,
    #[serde(default)]
    pub unit: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordStartConfig {
    #[serde(default)]
    pub output_dir: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    pub source_kind: String,
    pub endpoint: String,
    pub protocol: String,
    pub timebase_mode: String,
    pub nominal_rate_hz: f32,
    #[serde(default)]
    pub channels: Vec<ChannelMetaInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GapSegment {
    pub start_ms: f64,
    pub end_ms: f64,
    pub duration_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CaptureQuality {
    pub total_frames: u64,
    pub decoder_dropped_frames: u64,
    pub recorder_dropped_frames: u64,
    pub actual_rate_hz: f64,
    pub dt_mean_ms: f64,
    pub dt_max_ms: f64,
    pub dt_jitter_std_ms: f64,
    pub gap_segments: Vec<GapSegment>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordMarker {
    pub t_ms: f64,
    pub label: String,
    pub note: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStatus {
    pub active: bool,
    pub session_dir: Option<String>,
    pub mcap_path: Option<String>,
    pub frames: u64,
    pub markers: u64,
    pub dropped: u64,
    pub elapsed_ms: u64,
}

pub const DEFAULT_REPLAY_MAX_FRAMES: usize = 262_144;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DataSegmentMeta {
    pub id: u64,
    pub label: String,
    pub start_ms: f64,
    #[serde(default)]
    pub end_ms: Option<f64>,
    #[serde(default)]
    pub excluded: bool,
    #[serde(default)]
    pub note: String,
    #[serde(default = "default_segment_source")]
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub frame_count: Option<u64>,
}

fn default_segment_source() -> String {
    "manual".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReplayDataset {
    pub source_path: String,
    pub format: String, // "mcap" | "csv"
    pub channel_count: usize,
    pub channel_names: Vec<String>,
    pub channel_units: Vec<String>,
    pub timestamps_ms: Vec<f64>,
    pub channels: Vec<Vec<f32>>,
    pub markers: Vec<RecordMarker>,
    #[serde(default)]
    pub segments: Vec<DataSegmentMeta>,
    pub total_frames: usize,
    pub downsampled: bool,
    pub duration_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingSummary {
    pub session_dir: String,
    pub mcap_path: String,
    pub meta_path: String,
    pub frames: u64,
    pub duration_ms: f64,
    pub markers: usize,
    pub quality: CaptureQuality,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionManifest {
    pub schema_version: String,
    #[serde(default)]
    pub status: String,
    pub created_utc: String,
    pub source: SourceMeta,
    pub channels: Vec<ChannelMetaInfo>,
    pub quality: CaptureQuality,
    pub markers: Vec<RecordMarker>,
    #[serde(default)]
    pub segments: Vec<DataSegmentMeta>,
    pub summary: ManifestSummary,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceMeta {
    pub source_kind: String,
    pub endpoint: String,
    pub protocol: String,
    pub timebase_mode: String,
    pub nominal_rate_hz: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestSummary {
    pub frames: u64,
    pub duration_ms: f64,
    pub mcap_file: String,
}

pub(crate) fn new_zstd_mcap_writer<W: IoWrite + Seek>(writer: W) -> Result<Writer<W>, AppError> {
    let opts = WriteOptions::new()
        .compression(Some(Compression::Zstd))
        .compression_threads(1);
    Writer::with_options(writer, opts)
        .map_err(|e| AppError::Message(format!("MCAP 初始化失败: {e}")))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TxRecordEvent {
    pub t_ms: f64,
    pub source: String,
    pub mode: String,
    pub payload_preview: String,
    pub raw_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogRecordEvent {
    pub t_ms: f64,
    pub level: String,
    pub message: String,
}

enum RecordMsg {
    Frame {
        t_ms: f64,
        seq: u32,
        values: Vec<f32>,
    },
    FrameBatch(Vec<(f64, u32, Vec<f32>)>),
    Marker {
        elapsed_ms: f64,
        label: String,
        note: String,
    },
    Tx {
        elapsed_ms: f64,
        source: String,
        mode: String,
        payload_preview: String,
        raw_hex: String,
    },
    Log {
        elapsed_ms: f64,
        level: String,
        message: String,
    },
    SegmentSnapshot(Vec<DataSegmentMeta>),
    Stop {
        decoder_dropped: u64,
    },
}

#[derive(Clone, Default)]
pub struct RecorderTap {
    active: Arc<AtomicBool>,
    started_at: Arc<Mutex<Option<Instant>>>,
    tx: Arc<Mutex<Option<Sender<RecordMsg>>>>,
    frames: Arc<AtomicU64>,
    markers: Arc<AtomicU64>,
    dropped: Arc<AtomicU64>,
    decoder_dropped: Arc<AtomicU64>,
}

impl RecorderTap {
    pub fn is_active(&self) -> bool {
        self.active.load(Ordering::Relaxed)
    }

    pub fn push_frame(&self, t_ms: f64, seq: u32, values: Vec<f32>) {
        if !self.is_active() {
            return;
        }
        let guard = match self.tx.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if let Some(sender) = guard.as_ref() {
            match sender.try_send(RecordMsg::Frame { t_ms, seq, values }) {
                Ok(()) => {
                    self.frames.fetch_add(1, Ordering::Relaxed);
                }
                Err(TrySendError::Full(_)) => {
                    self.dropped.fetch_add(1, Ordering::Relaxed);
                }
                Err(TrySendError::Disconnected(_)) => {}
            }
        }
    }

    pub fn push_batch_frames(&self, batch: Vec<(f64, u32, Vec<f32>)>) {
        if batch.is_empty() || !self.is_active() {
            return;
        }
        let count = batch.len() as u64;
        let guard = match self.tx.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if let Some(sender) = guard.as_ref() {
            match sender.try_send(RecordMsg::FrameBatch(batch)) {
                Ok(()) => {
                    self.frames.fetch_add(count, Ordering::Relaxed);
                }
                Err(TrySendError::Full(_)) => {
                    self.dropped.fetch_add(count, Ordering::Relaxed);
                }
                Err(TrySendError::Disconnected(_)) => {}
            }
        }
    }

    pub fn set_decoder_dropped(&self, count: u64) {
        self.decoder_dropped.store(count, Ordering::Relaxed);
    }

    pub fn decoder_dropped(&self) -> u64 {
        self.decoder_dropped.load(Ordering::Relaxed)
    }

    fn elapsed_ms(&self) -> f64 {
        self.started_at
            .lock()
            .ok()
            .and_then(|g| g.map(|inst| inst.elapsed().as_secs_f64() * 1000.0))
            .unwrap_or(0.0)
    }

    pub fn push_tx(&self, source: &str, mode: &str, payload_preview: &str, raw_bytes: &[u8]) {
        if !self.is_active() {
            return;
        }
        let elapsed_ms = self.elapsed_ms();
        let raw_hex = raw_bytes
            .iter()
            .take(512)
            .map(|b| format!("{b:02X}"))
            .collect::<Vec<_>>()
            .join(" ");
        let guard = match self.tx.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if let Some(sender) = guard.as_ref() {
            let _ = sender.try_send(RecordMsg::Tx {
                elapsed_ms,
                source: source.to_string(),
                mode: mode.to_string(),
                payload_preview: payload_preview.chars().take(256).collect(),
                raw_hex,
            });
        }
    }

    pub fn push_log(&self, level: &str, message: &str) {
        if !self.is_active() {
            return;
        }
        let elapsed_ms = self.elapsed_ms();
        let guard = match self.tx.lock() {
            Ok(g) => g,
            Err(_) => return,
        };
        if let Some(sender) = guard.as_ref() {
            let _ = sender.try_send(RecordMsg::Log {
                elapsed_ms,
                level: level.to_string(),
                message: message.chars().take(1024).collect(),
            });
        }
    }
}

struct ActiveRecorder {
    session_dir: PathBuf,
    mcap_path: PathBuf,
    started_at: Instant,
    last_rel_t_us: Arc<AtomicU64>,
    has_frames: Arc<AtomicBool>,
    tx: Sender<RecordMsg>,
    handle: Option<JoinHandle<Result<RecordingSummary, AppError>>>,
}

#[derive(Default)]
pub struct RecorderManager {
    tap: RecorderTap,
    active: Mutex<Option<ActiveRecorder>>,
}

impl RecorderManager {
    pub fn tap(&self) -> RecorderTap {
        self.tap.clone()
    }

    pub fn start(&self, config: RecordStartConfig) -> Result<RecordingStatus, AppError> {
        let mut guard = self
            .active
            .lock()
            .map_err(|_| AppError::Message("Recorder lock poisoned".into()))?;
        if guard.is_some() {
            return Err(AppError::Message("录制已在进行中".into()));
        }

        let (date_str, time_str, iso_utc) = utc_now_parts();
        let base_dir = resolve_sessions_base_dir(config.output_dir.as_deref());
        let day_dir = base_dir.join(&date_str);
        fs::create_dir_all(&day_dir)?;

        let label_suffix = config
            .label
            .as_deref()
            .map(sanitize_label)
            .filter(|s| !s.is_empty())
            .map(|s| format!("_{s}"))
            .unwrap_or_default();

        let session_dir = unique_session_dir(&day_dir, &format!("run_{time_str}{label_suffix}"))?;
        let mcap_path = session_dir.join("recording.mcap");
        let meta_path = session_dir.join("meta.json");

        let file = File::create(&mcap_path)?;
        let (tx, rx) = bounded::<RecordMsg>(RECORD_CHANNEL_CAP);

        self.tap.frames.store(0, Ordering::SeqCst);
        self.tap.markers.store(0, Ordering::SeqCst);
        self.tap.dropped.store(0, Ordering::SeqCst);
        self.tap.decoder_dropped.store(0, Ordering::SeqCst);

        let started_at = Instant::now();
        let initial_manifest = SessionManifest {
            schema_version: "1.0".to_string(),
            status: "recording".to_string(),
            created_utc: iso_utc.clone(),
            source: SourceMeta {
                source_kind: config.source_kind.clone(),
                endpoint: config.endpoint.clone(),
                protocol: config.protocol.clone(),
                timebase_mode: config.timebase_mode.clone(),
                nominal_rate_hz: config.nominal_rate_hz,
            },
            channels: config.channels.clone(),
            quality: CaptureQuality {
                total_frames: 0,
                decoder_dropped_frames: 0,
                recorder_dropped_frames: 0,
                actual_rate_hz: 0.0,
                dt_mean_ms: 0.0,
                dt_max_ms: 0.0,
                dt_jitter_std_ms: 0.0,
                gap_segments: Vec::new(),
            },
            markers: Vec::new(),
            segments: Vec::new(),
            summary: ManifestSummary {
                frames: 0,
                duration_ms: 0.0,
                mcap_file: "recording.mcap".to_string(),
            },
        };
        if let Ok(raw) = serde_json::to_string_pretty(&initial_manifest) {
            let _ = fs::write(&meta_path, raw.as_bytes());
        }

        if let Ok(mut st) = self.tap.started_at.lock() {
            *st = Some(started_at);
        }
        if let Ok(mut tx_guard) = self.tap.tx.lock() {
            *tx_guard = Some(tx.clone());
        }
        self.tap.active.store(true, Ordering::SeqCst);

        let session_start_unix_ns = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos().min(u64::MAX as u128) as u64)
            .unwrap_or(0);
        let last_rel_t_us = Arc::new(AtomicU64::new(0));
        let has_frames = Arc::new(AtomicBool::new(false));
        let last_rel_t_us_bg = last_rel_t_us.clone();
        let has_frames_bg = has_frames.clone();

        let tap_dropped = self.tap.dropped.clone();
        let tap_markers = self.tap.markers.clone();
        let session_dir_c = session_dir.clone();
        let mcap_path_c = mcap_path.clone();

        let handle = thread::Builder::new()
            .name("seria-recorder".into())
            .spawn(move || {
                run_recorder_worker(
                    rx,
                    file,
                    config,
                    iso_utc,
                    session_start_unix_ns,
                    session_dir_c,
                    mcap_path_c,
                    meta_path,
                    tap_dropped,
                    tap_markers,
                    last_rel_t_us_bg,
                    has_frames_bg,
                )
            })
            .map_err(AppError::Io)?;

        *guard = Some(ActiveRecorder {
            session_dir: session_dir.clone(),
            mcap_path: mcap_path.clone(),
            started_at,
            last_rel_t_us,
            has_frames,
            tx,
            handle: Some(handle),
        });

        Ok(RecordingStatus {
            active: true,
            session_dir: Some(session_dir.to_string_lossy().into_owned()),
            mcap_path: Some(mcap_path.to_string_lossy().into_owned()),
            frames: 0,
            markers: 0,
            dropped: 0,
            elapsed_ms: 0,
        })
    }

    pub fn add_marker(&self, label: String, note: String) -> Result<RecordMarker, AppError> {
        let guard = self
            .active
            .lock()
            .map_err(|_| AppError::Message("Recorder lock poisoned".into()))?;
        let rec = guard
            .as_ref()
            .ok_or_else(|| AppError::Message("当前未在录制".into()))?;

        let clean_label = if label.trim().is_empty() {
            "marker".to_string()
        } else {
            label.trim().to_string()
        };
        let elapsed_ms = rec.started_at.elapsed().as_secs_f64() * 1000.0;
        let reported_t_ms = if rec.has_frames.load(Ordering::Acquire) {
            rec.last_rel_t_us.load(Ordering::Acquire) as f64 / 1000.0
        } else {
            elapsed_ms
        };

        rec.tx
            .send(RecordMsg::Marker {
                elapsed_ms,
                label: clean_label.clone(),
                note: note.clone(),
            })
            .map_err(|_| AppError::Message("录制线程已退出".into()))?;

        Ok(RecordMarker {
            t_ms: reported_t_ms,
            label: clean_label,
            note,
        })
    }

    pub fn sync_segments(&self, segments: Vec<DataSegmentMeta>) -> Result<(), AppError> {
        let guard = self
            .active
            .lock()
            .map_err(|_| AppError::Message("Recorder lock poisoned".into()))?;
        if let Some(rec) = guard.as_ref() {
            let _ = rec.tx.try_send(RecordMsg::SegmentSnapshot(segments));
        }
        Ok(())
    }

    pub fn current_rel_t_ms(&self) -> Option<f64> {
        let guard = self.active.lock().ok()?;
        let rec = guard.as_ref()?;
        if rec.has_frames.load(Ordering::Acquire) {
            Some(rec.last_rel_t_us.load(Ordering::Acquire) as f64 / 1000.0)
        } else {
            Some(rec.started_at.elapsed().as_secs_f64() * 1000.0)
        }
    }

    pub fn status(&self) -> Result<RecordingStatus, AppError> {
        let guard = self
            .active
            .lock()
            .map_err(|_| AppError::Message("Recorder lock poisoned".into()))?;
        if let Some(rec) = guard.as_ref() {
            Ok(RecordingStatus {
                active: true,
                session_dir: Some(rec.session_dir.to_string_lossy().into_owned()),
                mcap_path: Some(rec.mcap_path.to_string_lossy().into_owned()),
                frames: self.tap.frames.load(Ordering::Relaxed),
                markers: self.tap.markers.load(Ordering::Relaxed),
                dropped: self.tap.dropped.load(Ordering::Relaxed),
                elapsed_ms: rec.started_at.elapsed().as_millis() as u64,
            })
        } else {
            Ok(RecordingStatus::default())
        }
    }

    pub fn stop(&self) -> Result<RecordingSummary, AppError> {
        let mut guard = self
            .active
            .lock()
            .map_err(|_| AppError::Message("Recorder lock poisoned".into()))?;

        self.tap.active.store(false, Ordering::SeqCst);
        if let Ok(mut st) = self.tap.started_at.lock() {
            *st = None;
        }
        if let Ok(mut tx_guard) = self.tap.tx.lock() {
            *tx_guard = None;
        }

        let mut rec = guard
            .take()
            .ok_or_else(|| AppError::Message("当前没有正在进行的录制".into()))?;

        let dec_dropped = self.tap.decoder_dropped();
        let _ = rec.tx.send(RecordMsg::Stop {
            decoder_dropped: dec_dropped,
        });

        if let Some(handle) = rec.handle.take() {
            match handle.join() {
                Ok(res) => res,
                Err(_) => Err(AppError::Message("录制后台线程异常终止".into())),
            }
        } else {
            Err(AppError::Message("录制句柄不可用".into()))
        }
    }

    pub fn stop_if_active(&self) -> Option<RecordingSummary> {
        let is_active = self.active.lock().map(|g| g.is_some()).unwrap_or(false);
        if !is_active {
            return None;
        }
        self.stop().ok()
    }
}

struct CaptureQualityTracker {
    expected_dt_ms: f64,
    total_frames: u64,
    first_t_ms: Option<f64>,
    last_t_ms: Option<f64>,
    dt_count: u64,
    dt_mean_ms: f64,
    dt_m2: f64,
    dt_max_ms: f64,
    gap_segments: Vec<GapSegment>,
}

impl CaptureQualityTracker {
    fn new(nominal_rate_hz: f32) -> Self {
        let expected_dt_ms = 1000.0 / (nominal_rate_hz.max(1.0) as f64);
        Self {
            expected_dt_ms,
            total_frames: 0,
            first_t_ms: None,
            last_t_ms: None,
            dt_count: 0,
            dt_mean_ms: 0.0,
            dt_m2: 0.0,
            dt_max_ms: 0.0,
            gap_segments: Vec::new(),
        }
    }

    fn observe(&mut self, t_ms: f64) {
        self.total_frames += 1;
        if self.first_t_ms.is_none() {
            self.first_t_ms = Some(t_ms);
        }
        if let Some(prev) = self.last_t_ms {
            let dt = (t_ms - prev).max(0.0);
            self.dt_count += 1;
            let delta = dt - self.dt_mean_ms;
            self.dt_mean_ms += delta / self.dt_count as f64;
            let delta2 = dt - self.dt_mean_ms;
            self.dt_m2 += delta * delta2;
            if dt > self.dt_max_ms {
                self.dt_max_ms = dt;
            }
            if dt > self.expected_dt_ms * 2.5 && self.gap_segments.len() < MAX_GAP_SEGMENTS {
                self.gap_segments.push(GapSegment {
                    start_ms: prev,
                    end_ms: t_ms,
                    duration_ms: dt,
                });
            }
        }
        self.last_t_ms = Some(t_ms);
    }

    fn duration_ms(&self) -> f64 {
        match (self.first_t_ms, self.last_t_ms) {
            (Some(a), Some(b)) if b >= a => b - a,
            _ => 0.0,
        }
    }

    fn finalize(self, decoder_dropped: u64, recorder_dropped: u64) -> CaptureQuality {
        let dur_ms = self.duration_ms();
        let actual_rate_hz = if dur_ms > 1.0 && self.total_frames > 1 {
            ((self.total_frames - 1) as f64) / (dur_ms / 1000.0)
        } else {
            0.0
        };
        let std_ms = if self.dt_count > 1 {
            (self.dt_m2 / (self.dt_count - 1) as f64).sqrt()
        } else {
            0.0
        };

        CaptureQuality {
            total_frames: self.total_frames,
            decoder_dropped_frames: decoder_dropped,
            recorder_dropped_frames: recorder_dropped,
            actual_rate_hz,
            dt_mean_ms: self.dt_mean_ms,
            dt_max_ms: self.dt_max_ms,
            dt_jitter_std_ms: std_ms,
            gap_segments: self.gap_segments,
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn run_recorder_worker(
    rx: Receiver<RecordMsg>,
    file: File,
    config: RecordStartConfig,
    iso_utc: String,
    session_start_unix_ns: u64,
    session_dir: PathBuf,
    mcap_path: PathBuf,
    meta_path: PathBuf,
    tap_dropped: Arc<AtomicU64>,
    tap_markers: Arc<AtomicU64>,
    last_rel_t_us: Arc<AtomicU64>,
    has_frames: Arc<AtomicBool>,
) -> Result<RecordingSummary, AppError> {
    let mut writer = new_zstd_mcap_writer(BufWriter::new(file))?;

    let telemetry_schema_json = build_telemetry_schema(&config.channels);
    let telemetry_schema_id = writer
        .add_schema(
            "seria.TelemetryFrame",
            "jsonschema",
            telemetry_schema_json.as_bytes(),
        )
        .map_err(|e| AppError::Message(format!("写入 MCAP schema 失败: {e}")))?;

    let marker_schema_json = r#"{"type":"object","properties":{"t_ms":{"type":"number"},"label":{"type":"string"},"note":{"type":"string"}},"required":["t_ms","label","note"]}"#;
    let marker_schema_id = writer
        .add_schema(
            "seria.MarkerEvent",
            "jsonschema",
            marker_schema_json.as_bytes(),
        )
        .map_err(|e| AppError::Message(format!("写入 Marker schema 失败: {e}")))?;

    let tx_schema_json = r#"{"type":"object","properties":{"t_ms":{"type":"number"},"source":{"type":"string"},"mode":{"type":"string"},"payloadPreview":{"type":"string"},"rawHex":{"type":"string"}},"required":["t_ms","source","mode","payloadPreview","rawHex"]}"#;
    let tx_schema_id = writer
        .add_schema("seria.TxEvent", "jsonschema", tx_schema_json.as_bytes())
        .map_err(|e| AppError::Message(format!("写入 TX schema 失败: {e}")))?;

    let log_schema_json = r#"{"type":"object","properties":{"t_ms":{"type":"number"},"level":{"type":"string"},"message":{"type":"string"}},"required":["t_ms","level","message"]}"#;
    let log_schema_id = writer
        .add_schema("seria.LogEvent", "jsonschema", log_schema_json.as_bytes())
        .map_err(|e| AppError::Message(format!("写入 Log schema 失败: {e}")))?;

    let telemetry_ch_id = writer
        .add_channel(telemetry_schema_id, "/seria/telemetry", "json", &BTreeMap::new())
        .map_err(|e| AppError::Message(format!("添加 MCAP 通道失败: {e}")))?;

    let marker_ch_id = writer
        .add_channel(marker_schema_id, "/seria/markers", "json", &BTreeMap::new())
        .map_err(|e| AppError::Message(format!("添加 Marker 通道失败: {e}")))?;

    let tx_ch_id = writer
        .add_channel(tx_schema_id, "/seria/tx", "json", &BTreeMap::new())
        .map_err(|e| AppError::Message(format!("添加 TX 通道失败: {e}")))?;

    let log_ch_id = writer
        .add_channel(log_schema_id, "/seria/logs", "json", &BTreeMap::new())
        .map_err(|e| AppError::Message(format!("添加 Log 通道失败: {e}")))?;

    let seg_schema_json = r#"{"type":"object","properties":{"segments":{"type":"array"}},"required":["segments"]}"#;
    let seg_schema_id = writer
        .add_schema("seria.SegmentEvent", "jsonschema", seg_schema_json.as_bytes())
        .map_err(|e| AppError::Message(format!("写入 Segment schema 失败: {e}")))?;
    let seg_ch_id = writer
        .add_channel(seg_schema_id, "/seria/segments", "json", &BTreeMap::new())
        .map_err(|e| AppError::Message(format!("添加 Segment 通道失败: {e}")))?;

    let alias_keys: Vec<Option<String>> = build_unique_alias_keys(&config.channels);

    let mut tracker = CaptureQualityTracker::new(config.nominal_rate_hz);
    let mut markers_list: Vec<RecordMarker> = Vec::new();
    let mut segments_list: Vec<DataSegmentMeta> = Vec::new();
    let mut marker_seq = 0u32;
    let mut tx_seq = 0u32;
    let mut log_seq = 0u32;
    let mut seg_seq = 0u32;
    let mut first_frame_t_ms: Option<f64> = None;
    let mut last_rel_t_ms = 0.0f64;
    let mut last_ns = session_start_unix_ns;
    let mut decoder_dropped = 0u64;

    while let Ok(msg) = rx.recv() {
        match msg {
            RecordMsg::Frame { t_ms, seq, values } => {
                write_frame_record(
                    &mut writer,
                    telemetry_ch_id,
                    &alias_keys,
                    &mut tracker,
                    session_start_unix_ns,
                    &mut first_frame_t_ms,
                    &mut last_rel_t_ms,
                    &mut last_ns,
                    &last_rel_t_us,
                    &has_frames,
                    t_ms,
                    seq,
                    &values,
                )?;
            }
            RecordMsg::FrameBatch(batch) => {
                for (t_ms, seq, values) in batch {
                    write_frame_record(
                        &mut writer,
                        telemetry_ch_id,
                        &alias_keys,
                        &mut tracker,
                        session_start_unix_ns,
                        &mut first_frame_t_ms,
                        &mut last_rel_t_ms,
                        &mut last_ns,
                        &last_rel_t_us,
                        &has_frames,
                        t_ms,
                        seq,
                        &values,
                    )?;
                }
            }
            RecordMsg::Marker {
                elapsed_ms,
                label,
                note,
            } => {
                let marker_t_ms = if first_frame_t_ms.is_some() {
                    last_rel_t_ms
                } else {
                    elapsed_ms.max(0.0)
                };
                let marker = RecordMarker {
                    t_ms: marker_t_ms,
                    label,
                    note,
                };
                let payload = serde_json::to_string(&marker)
                    .map_err(|e| AppError::Message(format!("Marker 序列化失败: {e}")))?;
                let log_ns = session_start_unix_ns
                    .saturating_add((marker_t_ms * 1_000_000.0).round() as u64)
                    .max(last_ns);
                last_ns = log_ns;
                marker_seq += 1;
                let header = MessageHeader {
                    channel_id: marker_ch_id,
                    sequence: marker_seq,
                    log_time: log_ns,
                    publish_time: log_ns,
                };
                writer
                    .write_to_known_channel(&header, payload.as_bytes())
                    .map_err(|e| AppError::Message(format!("写入 Marker 失败: {e}")))?;
                markers_list.push(marker);
                tap_markers.fetch_add(1, Ordering::Relaxed);
            }
            RecordMsg::Tx {
                elapsed_ms,
                source,
                mode,
                payload_preview,
                raw_hex,
            } => {
                let ev_t_ms = if first_frame_t_ms.is_some() {
                    last_rel_t_ms
                } else {
                    elapsed_ms.max(0.0)
                };
                let ev = TxRecordEvent {
                    t_ms: ev_t_ms,
                    source,
                    mode,
                    payload_preview,
                    raw_hex,
                };
                if let Ok(payload) = serde_json::to_string(&ev) {
                    let log_ns = session_start_unix_ns
                        .saturating_add((ev_t_ms * 1_000_000.0).round() as u64)
                        .max(last_ns);
                    last_ns = log_ns;
                    tx_seq += 1;
                    let header = MessageHeader {
                        channel_id: tx_ch_id,
                        sequence: tx_seq,
                        log_time: log_ns,
                        publish_time: log_ns,
                    };
                    let _ = writer.write_to_known_channel(&header, payload.as_bytes());
                }
            }
            RecordMsg::Log {
                elapsed_ms,
                level,
                message,
            } => {
                let ev_t_ms = if first_frame_t_ms.is_some() {
                    last_rel_t_ms
                } else {
                    elapsed_ms.max(0.0)
                };
                let ev = LogRecordEvent {
                    t_ms: ev_t_ms,
                    level,
                    message,
                };
                if let Ok(payload) = serde_json::to_string(&ev) {
                    let log_ns = session_start_unix_ns
                        .saturating_add((ev_t_ms * 1_000_000.0).round() as u64)
                        .max(last_ns);
                    last_ns = log_ns;
                    log_seq += 1;
                    let header = MessageHeader {
                        channel_id: log_ch_id,
                        sequence: log_seq,
                        log_time: log_ns,
                        publish_time: log_ns,
                    };
                    let _ = writer.write_to_known_channel(&header, payload.as_bytes());
                }
            }
            RecordMsg::SegmentSnapshot(segs) => {
                let ev_t_ms = if first_frame_t_ms.is_some() {
                    last_rel_t_ms
                } else {
                    0.0
                };
                segments_list = segs;
                if let Ok(payload) =
                    serde_json::to_string(&serde_json::json!({ "t_ms": ev_t_ms, "segments": segments_list }))
                {
                    let log_ns = session_start_unix_ns
                        .saturating_add((ev_t_ms * 1_000_000.0).round() as u64)
                        .max(last_ns);
                    last_ns = log_ns;
                    seg_seq += 1;
                    let header = MessageHeader {
                        channel_id: seg_ch_id,
                        sequence: seg_seq,
                        log_time: log_ns,
                        publish_time: log_ns,
                    };
                    let _ = writer.write_to_known_channel(&header, payload.as_bytes());
                }
            }
            RecordMsg::Stop {
                decoder_dropped: dd,
            } => {
                decoder_dropped = dd;
                break;
            }
        }
    }

    let duration_ms = tracker.duration_ms();
    let rec_dropped = tap_dropped.load(Ordering::Relaxed);
    let quality = tracker.finalize(decoder_dropped, rec_dropped);

    let source_meta = SourceMeta {
        source_kind: config.source_kind,
        endpoint: config.endpoint,
        protocol: config.protocol,
        timebase_mode: config.timebase_mode,
        nominal_rate_hz: config.nominal_rate_hz,
    };

    let manifest = SessionManifest {
        schema_version: "1.0".to_string(),
        status: "completed".to_string(),
        created_utc: iso_utc,
        source: source_meta,
        channels: config.channels,
        quality: quality.clone(),
        markers: markers_list.clone(),
        segments: segments_list.clone(),
        summary: ManifestSummary {
            frames: quality.total_frames,
            duration_ms,
            mcap_file: "recording.mcap".to_string(),
        },
    };

    let mut md_fields = BTreeMap::new();
    md_fields.insert("schemaVersion".to_string(), manifest.schema_version.clone());
    md_fields.insert(
        "source".to_string(),
        serde_json::to_string(&manifest.source).unwrap_or_default(),
    );
    md_fields.insert(
        "channels".to_string(),
        serde_json::to_string(&manifest.channels).unwrap_or_default(),
    );
    md_fields.insert(
        "quality".to_string(),
        serde_json::to_string(&manifest.quality).unwrap_or_default(),
    );
    md_fields.insert(
        "markers".to_string(),
        serde_json::to_string(&manifest.markers).unwrap_or_default(),
    );
    md_fields.insert(
        "segments".to_string(),
        serde_json::to_string(&manifest.segments).unwrap_or_default(),
    );

    writer
        .write_metadata(&Metadata {
            name: "seria.session".to_string(),
            metadata: md_fields,
        })
        .map_err(|e| AppError::Message(format!("写入 MCAP 元数据失败: {e}")))?;

    writer
        .finish()
        .map_err(|e| AppError::Message(format!("关闭 MCAP 索引失败: {e}")))?;

    let meta_json = serde_json::to_string_pretty(&manifest)
        .map_err(|e| AppError::Message(format!("meta.json 序列化失败: {e}")))?;
    fs::write(&meta_path, meta_json.as_bytes())?;

    Ok(RecordingSummary {
        session_dir: session_dir.to_string_lossy().into_owned(),
        mcap_path: mcap_path.to_string_lossy().into_owned(),
        meta_path: meta_path.to_string_lossy().into_owned(),
        frames: quality.total_frames,
        duration_ms,
        markers: markers_list.len(),
        quality,
    })
}

#[allow(clippy::too_many_arguments)]
fn write_frame_record(
    writer: &mut Writer<BufWriter<File>>,
    telemetry_ch_id: u16,
    alias_keys: &[Option<String>],
    tracker: &mut CaptureQualityTracker,
    session_start_unix_ns: u64,
    first_frame_t_ms: &mut Option<f64>,
    last_rel_t_ms: &mut f64,
    last_ns: &mut u64,
    last_rel_t_us: &AtomicU64,
    has_frames: &AtomicBool,
    t_ms: f64,
    seq: u32,
    values: &[f32],
) -> Result<(), AppError> {
    let clean_t = if t_ms.is_finite() {
        t_ms
    } else {
        first_frame_t_ms.unwrap_or(0.0) + *last_rel_t_ms
    };
    let t0 = *first_frame_t_ms.get_or_insert(clean_t);
    let rel_t_ms = (clean_t - t0).max(0.0).max(*last_rel_t_ms);
    *last_rel_t_ms = rel_t_ms;
    last_rel_t_us.store((rel_t_ms * 1000.0).round() as u64, Ordering::Release);
    has_frames.store(true, Ordering::Release);

    tracker.observe(rel_t_ms);

    let log_ns = session_start_unix_ns
        .saturating_add((rel_t_ms * 1_000_000.0).round() as u64)
        .max(*last_ns);
    *last_ns = log_ns;

    let payload = encode_frame_json(rel_t_ms, seq, values, alias_keys);
    let header = MessageHeader {
        channel_id: telemetry_ch_id,
        sequence: seq,
        log_time: log_ns,
        publish_time: log_ns,
    };
    writer
        .write_to_known_channel(&header, payload.as_bytes())
        .map_err(|e| AppError::Message(format!("MCAP 写入帧失败: {e}")))
}

pub(crate) fn build_telemetry_schema(channels: &[ChannelMetaInfo]) -> String {
    let mut props = Map::new();
    props.insert("t_ms".into(), serde_json::json!({ "type": "number" }));
    props.insert("seq".into(), serde_json::json!({ "type": "integer" }));
    props.insert(
        "ch".into(),
        serde_json::json!({ "type": "array", "items": { "type": "number" } }),
    );
    let max_idx = channels.iter().map(|c| c.index + 1).max().unwrap_or(0);
    let prop_count = 16.max(max_idx).min(MAX_RAW_CHANNELS);
    for i in 0..prop_count {
        props.insert(format!("ch{i}"), serde_json::json!({ "type": "number" }));
    }
    for key in build_unique_alias_keys(channels).into_iter().flatten() {
        props.insert(key, serde_json::json!({ "type": "number" }));
    }

    serde_json::json!({
        "type": "object",
        "properties": props,
        "required": ["t_ms", "seq", "ch"]
    })
    .to_string()
}

pub(crate) fn build_unique_alias_keys(channels: &[ChannelMetaInfo]) -> Vec<Option<String>> {
    let mut used: HashSet<String> = ["t_ms", "seq", "ch"]
        .into_iter()
        .map(str::to_string)
        .collect();
    for i in 0..MAX_RAW_CHANNELS {
        used.insert(format!("ch{i}"));
    }

    let mut result = vec![None; MAX_RAW_CHANNELS];
    for ch in channels {
        if ch.index >= MAX_RAW_CHANNELS {
            continue;
        }
        let clean = sanitize_identifier(&ch.alias);
        if !clean.is_empty() && !used.contains(&clean) {
            used.insert(clean.clone());
            result[ch.index] = Some(clean);
        }
    }
    result
}

pub(crate) fn encode_frame_json(
    t_ms: f64,
    seq: u32,
    values: &[f32],
    alias_keys: &[Option<String>],
) -> String {
    use std::fmt::Write;
    let mut out = String::with_capacity(256);
    let _ = write!(out, r#"{{"t_ms":{t_ms:.4},"seq":{seq},"ch":["#);
    for (i, v) in values.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        if v.is_finite() {
            let _ = write!(out, "{v}");
        } else {
            out.push('0');
        }
    }
    out.push(']');
    for (i, v) in values.iter().enumerate() {
        let val = if v.is_finite() { *v } else { 0.0 };
        let _ = write!(out, r#","ch{i}":{val}"#);
        if let Some(Some(alias)) = alias_keys.get(i) {
            if let Ok(quoted) = serde_json::to_string(alias) {
                let _ = write!(out, ",{quoted}:{val}");
            }
        }
    }
    out.push('}');
    out
}

pub fn export_mcap_to_csv(mcap_path: &str, out_path: Option<&Path>) -> Result<String, AppError> {
    let mcap_file = Path::new(mcap_path);
    if !mcap_file.exists() {
        return Err(AppError::Message(format!("找不到录包文件: {mcap_path}")));
    }

    let bytes = fs::read(mcap_file)?;
    let meta_channels: Vec<ChannelMetaInfo> = mcap_file
        .parent()
        .map(|p| p.join("meta.json"))
        .filter(|p| p.exists())
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str::<SessionManifest>(&raw).ok())
        .map(|m| m.channels)
        .unwrap_or_default();

    // Pass 1: O(1) memory scan for channel count and first timestamp t0.
    let mut max_ch = 0usize;
    let mut first_t_ms: Option<f64> = None;
    let pass1 = MessageStream::new(&bytes)
        .map_err(|e| AppError::Message(format!("MCAP 解析失败: {e}")))?;
    for msg_res in pass1 {
        let msg = msg_res.map_err(|e| AppError::Message(format!("MCAP 读取记录失败: {e}")))?;
        if msg.channel.topic != "/seria/telemetry" {
            continue;
        }
        if let Ok(val) = serde_json::from_slice::<Value>(&msg.data) {
            if first_t_ms.is_none() {
                first_t_ms = Some(val.get("t_ms").and_then(|v| v.as_f64()).unwrap_or(0.0));
            }
            if let Some(arr) = val.get("ch").and_then(|v| v.as_array()) {
                if arr.len() > max_ch {
                    max_ch = arr.len();
                }
            }
        }
    }

    if max_ch == 0 {
        max_ch = meta_channels.len().max(1);
    }

    let target_path = if let Some(p) = out_path {
        p.to_path_buf()
    } else {
        let dl_dir = default_downloads_dir();
        fs::create_dir_all(&dl_dir)?;
        let stem = mcap_file
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
            .unwrap_or("seria_recording");
        dl_dir.join(format!("{stem}.csv"))
    };

    let mut out = File::create(&target_path)?;
    let mut bw = BufWriter::new(&mut out);

    write!(bw, "time_s")?;
    for i in 0..max_ch {
        let meta = meta_channels.iter().find(|c| c.index == i);
        let name = meta
            .map(|c| c.alias.trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| format!("CH{i}"));
        let unit = meta.map(|c| c.unit.trim()).unwrap_or("");
        if unit.is_empty() {
            write!(bw, ",{}", escape_csv(&name))?;
        } else {
            write!(bw, ",{}", escape_csv(&format!("{name} ({unit})")))?;
        }
    }
    writeln!(bw)?;

    // Pass 2: stream records straight to CSV with lossless shortest round-trip float formatting.
    let t0 = first_t_ms.unwrap_or(0.0);
    let pass2 = MessageStream::new(&bytes)
        .map_err(|e| AppError::Message(format!("MCAP 解析失败: {e}")))?;
    for msg_res in pass2 {
        let msg = msg_res.map_err(|e| AppError::Message(format!("MCAP 读取记录失败: {e}")))?;
        if msg.channel.topic != "/seria/telemetry" {
            continue;
        }
        if let Ok(val) = serde_json::from_slice::<Value>(&msg.data) {
            let t_ms = val.get("t_ms").and_then(|v| v.as_f64()).unwrap_or(0.0);
            write!(bw, "{}", (t_ms - t0) / 1000.0)?;
            let arr = val.get("ch").and_then(|v| v.as_array());
            for i in 0..max_ch {
                let v = arr
                    .and_then(|a| a.get(i))
                    .and_then(|x| x.as_f64())
                    .filter(|x| x.is_finite())
                    .unwrap_or(0.0);
                write!(bw, ",{v}")?;
            }
            writeln!(bw)?;
        }
    }
    bw.flush()?;

    Ok(target_path.to_string_lossy().into_owned())
}

pub fn load_replay_file(path: &str, max_frames: Option<usize>) -> Result<ReplayDataset, AppError> {
    let file_path = Path::new(path);
    if !file_path.exists() {
        return Err(AppError::Message(format!("找不到回放文件: {path}")));
    }
    let cap = max_frames.unwrap_or(DEFAULT_REPLAY_MAX_FRAMES).max(2);
    let ext = file_path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    match ext.as_str() {
        "mcap" => load_replay_mcap(file_path, cap),
        "csv" => load_replay_csv(file_path, cap),
        _ => Err(AppError::Message(format!(
            "不支持的回放文件格式 `.{ext}`（支持 .mcap / .csv）"
        ))),
    }
}

fn downsample_indices(total: usize, cap: usize) -> (Vec<usize>, bool) {
    if total <= cap {
        return ((0..total).collect(), false);
    }
    let mut idxs = Vec::with_capacity(cap);
    let denom = (cap - 1) as f64;
    let max_idx = (total - 1) as f64;
    for i in 0..cap {
        let pos = ((i as f64 / denom) * max_idx).round() as usize;
        idxs.push(pos.min(total - 1));
    }
    (idxs, true)
}

fn load_replay_mcap(file_path: &Path, cap: usize) -> Result<ReplayDataset, AppError> {
    let bytes = fs::read(file_path)?;
    let meta_manifest: Option<SessionManifest> = file_path
        .parent()
        .map(|p| p.join("meta.json"))
        .filter(|p| p.exists())
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str::<SessionManifest>(&raw).ok());
    let meta_channels: Vec<ChannelMetaInfo> = meta_manifest
        .as_ref()
        .map(|m| m.channels.clone())
        .unwrap_or_default();
    let mut segments: Vec<DataSegmentMeta> = meta_manifest
        .as_ref()
        .map(|m| m.segments.clone())
        .unwrap_or_default();

    let stream = MessageStream::new(&bytes)
        .map_err(|e| AppError::Message(format!("MCAP 解析失败: {e}")))?;

    let mut raw_rows: Vec<(f64, Vec<f32>)> = Vec::new();
    let mut markers: Vec<RecordMarker> = Vec::new();
    let mut topic_segments: Vec<DataSegmentMeta> = Vec::new();
    let mut max_ch = 0usize;

    for msg_res in stream {
        let msg = msg_res.map_err(|e| AppError::Message(format!("MCAP 读取记录失败: {e}")))?;
        match msg.channel.topic.as_str() {
            "/seria/telemetry" => {
                if let Ok(val) = serde_json::from_slice::<Value>(&msg.data) {
                    let t_ms = val.get("t_ms").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    if let Some(arr) = val.get("ch").and_then(|v| v.as_array()) {
                        let n = arr.len().min(MAX_RAW_CHANNELS);
                        let mut vals = Vec::with_capacity(n);
                        for item in arr.iter().take(n) {
                            let f = item.as_f64().unwrap_or(0.0) as f32;
                            vals.push(if f.is_finite() { f } else { 0.0 });
                        }
                        if vals.len() > max_ch {
                            max_ch = vals.len();
                        }
                        raw_rows.push((t_ms, vals));
                    }
                }
            }
            "/seria/markers" => {
                if let Ok(m) = serde_json::from_slice::<RecordMarker>(&msg.data) {
                    markers.push(m);
                }
            }
            "/seria/segments" => {
                if let Ok(val) = serde_json::from_slice::<Value>(&msg.data) {
                    if let Some(segs_val) = val.get("segments") {
                        if let Ok(parsed) = serde_json::from_value::<Vec<DataSegmentMeta>>(segs_val.clone()) {
                            topic_segments = parsed;
                        }
                    }
                }
            }
            _ => {}
        }
    }

    if raw_rows.is_empty() {
        return Err(AppError::Message("MCAP 文件中未找到 /seria/telemetry 波形数据".into()));
    }

    let total_frames = raw_rows.len();
    let t0 = raw_rows.first().map(|(t, _)| *t).unwrap_or(0.0);
    let ch_count = max_ch.clamp(1, MAX_RAW_CHANNELS);

    let (sample_indices, downsampled) = downsample_indices(total_frames, cap);
    let mut timestamps_ms = Vec::with_capacity(sample_indices.len());
    let mut channels: Vec<Vec<f32>> = (0..ch_count)
        .map(|_| Vec::with_capacity(sample_indices.len()))
        .collect();

    for idx in sample_indices {
        let (t_ms, row) = &raw_rows[idx];
        timestamps_ms.push((*t_ms - t0).max(0.0));
        for (c, buf) in channels.iter_mut().enumerate().take(ch_count) {
            buf.push(row.get(c).copied().unwrap_or(0.0));
        }
    }

    let duration_ms = timestamps_ms.last().copied().unwrap_or(0.0);
    let mut channel_names = Vec::with_capacity(ch_count);
    let mut channel_units = Vec::with_capacity(ch_count);
    for i in 0..ch_count {
        let meta = meta_channels.iter().find(|c| c.index == i);
        let name = meta
            .map(|c| c.alias.trim())
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("CH{i}"));
        let unit = meta.map(|c| c.unit.trim().to_string()).unwrap_or_default();
        channel_names.push(name);
        channel_units.push(unit);
    }

    if segments.is_empty() && !topic_segments.is_empty() {
        segments = topic_segments;
    }

    Ok(ReplayDataset {
        source_path: file_path.to_string_lossy().into_owned(),
        format: "mcap".into(),
        channel_count: ch_count,
        channel_names,
        channel_units,
        timestamps_ms,
        channels,
        markers,
        segments,
        total_frames,
        downsampled,
        duration_ms,
    })
}

fn split_csv_line(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '"' => {
                if in_quotes && chars.peek() == Some(&'"') {
                    cur.push('"');
                    let _ = chars.next();
                } else {
                    in_quotes = !in_quotes;
                }
            }
            ',' if !in_quotes => {
                out.push(cur.trim().to_string());
                cur.clear();
            }
            _ => cur.push(ch),
        }
    }
    out.push(cur.trim().to_string());
    out
}

fn parse_header_name_and_unit(raw: &str) -> (String, String) {
    let trimmed = raw.trim();
    if let (Some(open), Some(close)) = (trimmed.rfind('('), trimmed.rfind(')')) {
        if close > open && close + 1 == trimmed.len() {
            let name = trimmed[..open].trim().to_string();
            let unit = trimmed[open + 1..close].trim().to_string();
            if !name.is_empty() {
                return (name, unit);
            }
        }
    }
    (trimmed.to_string(), String::new())
}

fn load_replay_csv(file_path: &Path, cap: usize) -> Result<ReplayDataset, AppError> {
    let text = fs::read_to_string(file_path)?;
    let mut lines = text.lines().filter(|l| !l.trim().is_empty());
    let first = lines
        .next()
        .ok_or_else(|| AppError::Message("CSV 文件为空".into()))?;
    let first_cols = split_csv_line(first);
    let has_header = first_cols.iter().any(|c| c.parse::<f64>().is_err());

    let (time_col, time_scale_ms, channel_names, channel_units, first_data_cols) = if has_header {
        let lower0 = first_cols
            .first()
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        let is_time_col = lower0.contains("time")
            || lower0 == "t"
            || lower0 == "t_s"
            || lower0 == "t_ms"
            || lower0.ends_with("_ms")
            || lower0.ends_with("_s");
        let scale = if is_time_col && (lower0.contains("ms") && !lower0.contains("time_s")) {
            1.0
        } else {
            1000.0
        };
        let start = if is_time_col { 1 } else { 0 };
        let mut names = Vec::new();
        let mut units = Vec::new();
        for col in first_cols.iter().skip(start).take(MAX_RAW_CHANNELS) {
            let (n, u) = parse_header_name_and_unit(col);
            names.push(if n.is_empty() {
                format!("CH{}", names.len())
            } else {
                n
            });
            units.push(u);
        }
        (
            if is_time_col { Some(0usize) } else { None },
            scale,
            names,
            units,
            None,
        )
    } else {
        (None, 1000.0, Vec::new(), Vec::new(), Some(first_cols))
    };

    let mut raw_rows: Vec<(f64, Vec<f32>)> = Vec::new();
    let mut max_ch = channel_names.len();
    let mut push_cols = |cols: &[String], row_idx: usize| {
        let t_ms = match time_col {
            Some(tc) => cols
                .get(tc)
                .and_then(|s| s.parse::<f64>().ok())
                .filter(|v| v.is_finite())
                .map(|v| v * time_scale_ms)
                .unwrap_or(row_idx as f64),
            None => row_idx as f64,
        };
        let start = if time_col.is_some() { 1 } else { 0 };
        let n = cols.len().saturating_sub(start).min(MAX_RAW_CHANNELS);
        if n == 0 {
            return;
        }
        let mut vals = Vec::with_capacity(n);
        for c in cols.iter().skip(start).take(n) {
            let v = c.parse::<f32>().ok().filter(|x| x.is_finite()).unwrap_or(0.0);
            vals.push(v);
        }
        if vals.len() > max_ch {
            max_ch = vals.len();
        }
        raw_rows.push((t_ms, vals));
    };

    let mut row_idx = 0usize;
    if let Some(cols) = first_data_cols {
        push_cols(&cols, row_idx);
        row_idx += 1;
    }
    for line in lines {
        let cols = split_csv_line(line);
        if cols.is_empty() {
            continue;
        }
        push_cols(&cols, row_idx);
        row_idx += 1;
    }

    if raw_rows.is_empty() {
        return Err(AppError::Message("CSV 文件未包含有效数值行".into()));
    }

    let total_frames = raw_rows.len();
    let t0 = raw_rows.first().map(|(t, _)| *t).unwrap_or(0.0);
    let ch_count = max_ch.clamp(1, MAX_RAW_CHANNELS);

    let (sample_indices, downsampled) = downsample_indices(total_frames, cap);
    let mut timestamps_ms = Vec::with_capacity(sample_indices.len());
    let mut channels: Vec<Vec<f32>> = (0..ch_count)
        .map(|_| Vec::with_capacity(sample_indices.len()))
        .collect();

    for idx in sample_indices {
        let (t_ms, row) = &raw_rows[idx];
        timestamps_ms.push((*t_ms - t0).max(0.0));
        for (c, buf) in channels.iter_mut().enumerate().take(ch_count) {
            buf.push(row.get(c).copied().unwrap_or(0.0));
        }
    }

    let mut final_names = channel_names;
    let mut final_units = channel_units;
    while final_names.len() < ch_count {
        final_names.push(format!("CH{}", final_names.len()));
        final_units.push(String::new());
    }
    final_names.truncate(ch_count);
    final_units.truncate(ch_count);

    let duration_ms = timestamps_ms.last().copied().unwrap_or(0.0);

    Ok(ReplayDataset {
        source_path: file_path.to_string_lossy().into_owned(),
        format: "csv".into(),
        channel_count: ch_count,
        channel_names: final_names,
        channel_units: final_units,
        timestamps_ms,
        channels,
        markers: Vec::new(),
        segments: Vec::new(),
        total_frames,
        downsampled,
        duration_ms,
    })
}

pub(crate) fn escape_csv(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

fn default_downloads_dir() -> PathBuf {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .map(|h| h.join("Downloads"))
        .unwrap_or_else(|| PathBuf::from("."))
}

pub(crate) fn resolve_sessions_base_dir(custom: Option<&str>) -> PathBuf {
    if let Some(raw) = custom.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(rest) = raw.strip_prefix("~/") {
            if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
                return PathBuf::from(home).join(rest);
            }
        }
        return PathBuf::from(raw);
    }
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .map(|h| h.join("SeriaSessions"))
        .unwrap_or_else(|| PathBuf::from("SeriaSessions"))
}

fn unique_session_dir(parent: &Path, base_name: &str) -> Result<PathBuf, AppError> {
    let first = parent.join(base_name);
    if !first.exists() {
        fs::create_dir_all(&first)?;
        return Ok(first);
    }
    for suffix in 2..1000 {
        let cand = parent.join(format!("{base_name}_{suffix}"));
        if !cand.exists() {
            fs::create_dir_all(&cand)?;
            return Ok(cand);
        }
    }
    Err(AppError::Message("无法创建唯一录包目录".into()))
}

fn sanitize_label(input: &str) -> String {
    input
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(32)
        .collect()
}

fn sanitize_identifier(input: &str) -> String {
    let mut s: String = input
        .trim()
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '_' { c } else { '_' })
        .collect();
    while s.contains("__") {
        s = s.replace("__", "_");
    }
    s.trim_matches('_').to_string()
}

/// Pure-std UTC date/time formatter using Howard Hinnant's civil-from-days algorithm.
pub(crate) fn utc_now_parts() -> (String, String, String) {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = (secs / 86_400) as i64;
    let rem = secs % 86_400;
    let hour = rem / 3600;
    let min = (rem % 3600) / 60;
    let sec = rem % 60;

    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = y + if m <= 2 { 1 } else { 0 };

    let date_str = format!("{y:04}-{m:02}-{d:02}");
    let time_str = format!("{hour:02}{min:02}{sec:02}");
    let iso_utc = format!("{date_str}T{hour:02}:{min:02}:{sec:02}Z");
    (date_str, time_str, iso_utc)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mcap_round_trip_and_csv_export() {
        let tmp = std::env::temp_dir().join(format!(
            "seria_rec_test_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&tmp).unwrap();

        let mgr = RecorderManager::default();
        let tap = mgr.tap();
        let status = mgr
            .start(RecordStartConfig {
                output_dir: Some(tmp.to_string_lossy().into_owned()),
                label: Some("unit test".into()),
                source_kind: "mock".into(),
                endpoint: "MOCK://demo".into(),
                protocol: "just_float".into(),
                timebase_mode: "fixed_rate".into(),
                nominal_rate_hz: 1000.0,
                channels: vec![
                    ChannelMetaInfo {
                        index: 0,
                        alias: "ref_vel".into(),
                        unit: "rad/s".into(),
                    },
                    ChannelMetaInfo {
                        index: 1,
                        alias: "act_vel".into(),
                        unit: "rad/s".into(),
                    },
                ],
            })
            .unwrap();
        assert!(status.active);

        let mut t = 0.0f64;
        for seq in 0..200u32 {
            if seq == 100 {
                mgr.add_marker("step_up".into(), "amp=10".into()).unwrap();
                t += 15.0; // intentional gap > 2.5ms
            } else if seq > 0 {
                t += 1.0;
            }
            tap.push_frame(t, seq, vec![10.0, (seq as f32) * 0.05]);
            if seq == 50 {
                mgr.add_marker("mid".into(), "".into()).unwrap();
            }
        }
        // Give worker a moment to drain bounded channel before stop
        thread::sleep(std::time::Duration::from_millis(40));

        let summary = mgr.stop().unwrap();
        assert_eq!(summary.frames, 200);
        assert_eq!(summary.markers, 2);
        assert!(
            !summary.quality.gap_segments.is_empty(),
            "expected gap segment to be recorded"
        );

        let bytes = fs::read(&summary.mcap_path).unwrap();
        let stream = MessageStream::new(&bytes).unwrap();
        let mut telemetry_count = 0usize;
        let mut marker_count = 0usize;
        for msg in stream {
            let m = msg.unwrap();
            if m.channel.topic == "/seria/telemetry" {
                telemetry_count += 1;
            } else if m.channel.topic == "/seria/markers" {
                marker_count += 1;
            }
        }
        assert_eq!(telemetry_count, 200);
        assert_eq!(marker_count, 2);

        let csv_out = tmp.join("exported.csv");
        let csv_path = export_mcap_to_csv(&summary.mcap_path, Some(&csv_out)).unwrap();
        let csv_text = fs::read_to_string(csv_path).unwrap();
        let lines: Vec<&str> = csv_text.lines().collect();
        assert_eq!(lines.len(), 201);
        assert_eq!(lines[0], "time_s,ref_vel (rad/s),act_vel (rad/s)");

        let replay = load_replay_file(&summary.mcap_path, None).unwrap();
        assert_eq!(replay.format, "mcap");
        assert_eq!(replay.channel_count, 2);
        assert_eq!(replay.channel_names, vec!["ref_vel", "act_vel"]);
        assert_eq!(replay.channel_units, vec!["rad/s", "rad/s"]);
        assert_eq!(replay.total_frames, 200);
        assert!(!replay.downsampled);
        assert_eq!(replay.markers.len(), 2);

        let csv_replay = load_replay_file(&csv_out.to_string_lossy(), Some(50)).unwrap();
        assert_eq!(csv_replay.format, "csv");
        assert_eq!(csv_replay.channel_count, 2);
        assert_eq!(csv_replay.channel_names, vec!["ref_vel", "act_vel"]);
        assert_eq!(csv_replay.channel_units, vec!["rad/s", "rad/s"]);
        assert_eq!(csv_replay.total_frames, 200);
        assert_eq!(csv_replay.timestamps_ms.len(), 50);
        assert!(csv_replay.downsampled);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn aligns_frames_markers_gaps_and_csv_on_zero_based_timeline_with_unix_log_time() {
        let tmp = std::env::temp_dir().join(format!(
            "seria_rec_align_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&tmp).unwrap();

        let mgr = RecorderManager::default();
        let tap = mgr.tap();
        mgr.start(RecordStartConfig {
            output_dir: Some(tmp.to_string_lossy().into_owned()),
            label: Some("align".into()),
            source_kind: "serial".into(),
            endpoint: "/dev/ttyACM0".into(),
            protocol: "just_float".into(),
            timebase_mode: "host_time".into(),
            nominal_rate_hz: 1000.0,
            channels: vec![ChannelMetaInfo {
                index: 0,
                alias: "pos".into(),
                unit: "rad".into(),
            }],
        })
        .unwrap();

        // Simulate starting recording 5 minutes (300_000 ms) after connection opened.
        let mut batch1 = Vec::new();
        for seq in 0..50u32 {
            batch1.push((300_000.0 + seq as f64, seq, vec![seq as f32 * 0.1]));
        }
        tap.push_batch_frames(batch1);
        thread::sleep(std::time::Duration::from_millis(20));

        let returned_marker = mgr.add_marker("step".into(), "late start".into()).unwrap();
        assert!(
            returned_marker.t_ms < 1000.0,
            "marker t_ms should be 0-based, got {}",
            returned_marker.t_ms
        );

        let mut batch2 = Vec::new();
        for seq in 50..100u32 {
            let offset = if seq >= 70 { 15.0 } else { 0.0 };
            batch2.push((300_000.0 + seq as f64 + offset, seq, vec![seq as f32 * 0.1]));
        }
        tap.push_batch_frames(batch2);
        thread::sleep(std::time::Duration::from_millis(30));

        let summary = mgr.stop().unwrap();
        assert_eq!(summary.frames, 100);
        assert!(
            summary.quality.gap_segments[0].start_ms < 200.0,
            "gap segment should be 0-based, got {:?}",
            summary.quality.gap_segments[0]
        );

        let meta_raw = fs::read_to_string(&summary.meta_path).unwrap();
        let meta: SessionManifest = serde_json::from_str(&meta_raw).unwrap();
        assert_eq!(meta.markers.len(), 1);
        assert!(
            (meta.markers[0].t_ms - 49.0).abs() < 1.0,
            "manifest marker should align to last frame 49ms, got {}",
            meta.markers[0].t_ms
        );

        let bytes = fs::read(&summary.mcap_path).unwrap();
        let mut first_log_ns = None;
        let mut first_t_ms = None;
        for msg in MessageStream::new(&bytes).unwrap() {
            let m = msg.unwrap();
            if m.channel.topic == "/seria/telemetry" {
                first_log_ns = Some(m.log_time);
                let v: Value = serde_json::from_slice(&m.data).unwrap();
                first_t_ms = v.get("t_ms").and_then(|x| x.as_f64());
                break;
            }
        }
        assert!(first_log_ns.unwrap() > 1_700_000_000_000_000_000);
        assert_eq!(first_t_ms, Some(0.0));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn writes_initial_manifest_unicode_aliases_tx_logs_and_streams_lossless_csv() {
        let tmp = std::env::temp_dir().join(format!(
            "seria_rec_v1_{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&tmp).unwrap();

        let mgr = RecorderManager::default();
        let tap = mgr.tap();
        let st = mgr
            .start(RecordStartConfig {
                output_dir: Some(tmp.to_string_lossy().into_owned()),
                label: Some("v1".into()),
                source_kind: "serial".into(),
                endpoint: "/dev/ttyACM0".into(),
                protocol: "just_float".into(),
                timebase_mode: "fixed_rate".into(),
                nominal_rate_hz: 1000.0,
                channels: vec![
                    ChannelMetaInfo {
                        index: 0,
                        alias: "目标速度".into(),
                        unit: "rad/s".into(),
                    },
                    ChannelMetaInfo {
                        index: 1,
                        alias: "实际速度".into(),
                        unit: "rad/s".into(),
                    },
                ],
            })
            .unwrap();

        let meta_path = Path::new(st.session_dir.as_ref().unwrap()).join("meta.json");
        assert!(meta_path.exists(), "initial meta.json must exist immediately on start");
        let init_meta: SessionManifest =
            serde_json::from_str(&fs::read_to_string(&meta_path).unwrap()).unwrap();
        assert_eq!(init_meta.status, "recording");

        tap.push_frame(0.0, 0, vec![1.2345678, -0.9876543]);
        tap.push_tx("slider", "text", "Kp=2.5", b"Kp=2.5\n");
        tap.push_log("INFO", "controller armed");
        mgr.sync_segments(vec![DataSegmentMeta {
            id: 1,
            label: "step_a".into(),
            start_ms: 0.0,
            end_ms: None,
            excluded: false,
            note: "demo".into(),
            source: "manual".into(),
            frame_count: None,
        }])
        .unwrap();
        thread::sleep(std::time::Duration::from_millis(30));

        let summary = mgr.stop().unwrap();
        let final_meta: SessionManifest =
            serde_json::from_str(&fs::read_to_string(&summary.meta_path).unwrap()).unwrap();
        assert_eq!(final_meta.status, "completed");
        assert_eq!(final_meta.segments.len(), 1);
        assert_eq!(final_meta.segments[0].label, "step_a");

        let bytes = fs::read(&summary.mcap_path).unwrap();
        let mut saw_unicode_key = false;
        let mut saw_tx = false;
        let mut saw_log = false;
        let mut saw_seg = false;
        for msg in MessageStream::new(&bytes).unwrap() {
            let m = msg.unwrap();
            match m.channel.topic.as_str() {
                "/seria/telemetry" => {
                    let v: Value = serde_json::from_slice(&m.data).unwrap();
                    if v.get("目标速度").is_some() && v.get("实际速度").is_some() {
                        saw_unicode_key = true;
                    }
                }
                "/seria/tx" => saw_tx = true,
                "/seria/logs" => saw_log = true,
                "/seria/segments" => saw_seg = true,
                _ => {}
            }
        }
        assert!(saw_unicode_key, "Unicode channel alias must be preserved in MCAP JSON");
        assert!(saw_tx, "expected /seria/tx event in MCAP");
        assert!(saw_log, "expected /seria/logs event in MCAP");
        assert!(saw_seg, "expected /seria/segments event in MCAP");

        let replay = load_replay_file(&summary.mcap_path, None).unwrap();
        assert_eq!(replay.segments.len(), 1);
        assert_eq!(replay.segments[0].label, "step_a");

        let csv_out = tmp.join("lossless.csv");
        export_mcap_to_csv(&summary.mcap_path, Some(&csv_out)).unwrap();
        let csv_text = fs::read_to_string(csv_out).unwrap();
        let mut lines = csv_text.lines();
        assert_eq!(lines.next().unwrap(), "time_s,目标速度 (rad/s),实际速度 (rad/s)");
        let row = lines.next().unwrap();
        assert!(row.contains("1.2345678"), "expected lossless float formatting, got {row}");

        let _ = fs::remove_dir_all(&tmp);
    }
}
