use crate::TauriChannelSink;
use seria_core::agent::state::{AgentBridgeConfig, AgentBridgeStatus, WorkspaceSyncPayload};
use seria_core::analytics::derived::DerivedChannelDef;
use seria_core::error::AppError;
use seria_core::protocol::checksum::ChecksumKind;
use seria_core::recorder::{
    export::{export_data_package as do_export_data_package, ExportRequest, ExportResult},
    export_mcap_to_csv as do_export_mcap_to_csv, load_replay_file as do_load_replay_file,
    DataSegmentMeta, RecordMarker, RecordStartConfig, RecordingStatus, RecordingSummary,
    ReplayDataset,
};
use seria_core::serial::mirror::{UdpMirrorConfig, UdpMirrorStatus};
use seria_core::serial::ports::PortInfo;
use seria_core::serial::{
    ConnectConfig, PeriodicTxSpec, SessionManager, SessionStateSnapshot, TelemetryEvent,
};
use seria_core::TelemetrySink;
use std::path::PathBuf;
use std::sync::Arc;
use tauri::ipc::Channel;
use tauri::State;

async fn run_blocking<T, F>(f: F) -> Result<T, AppError>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, AppError> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|e| AppError::Message(format!("后台任务异常: {e}")))?
}

#[tauri::command]
pub async fn list_ports(state: State<'_, Arc<SessionManager>>) -> Result<Vec<PortInfo>, AppError> {
    let mgr = state.inner().clone();
    run_blocking(move || mgr.list_ports()).await
}

#[tauri::command]
pub async fn connect_port(
    config: ConnectConfig,
    on_event: Channel<TelemetryEvent>,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    let mgr = state.inner().clone();
    let sink: Arc<dyn TelemetrySink> = Arc::new(TauriChannelSink(on_event));
    run_blocking(move || mgr.connect(config, sink)).await
}

#[tauri::command]
pub async fn disconnect_port(state: State<'_, Arc<SessionManager>>) -> Result<(), AppError> {
    let mgr = state.inner().clone();
    run_blocking(move || mgr.disconnect()).await
}

#[tauri::command]
pub fn set_metrics_channels(
    ref_channel: usize,
    actual_channel: usize,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    state.set_metrics_channels(ref_channel, actual_channel)
}

#[tauri::command]
pub fn set_timebase_config(
    timebase_mode: Option<String>,
    sample_rate_hz: Option<f32>,
    timestamp_channel: Option<usize>,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    state.set_timebase_config(timebase_mode, sample_rate_hz, timestamp_channel)
}

#[tauri::command]
pub fn set_fft_config(
    enabled: bool,
    channel: usize,
    window_size: usize,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    state.set_fft_config(enabled, channel, window_size)
}

#[tauri::command]
pub fn set_derived_channels(
    defs: Vec<DerivedChannelDef>,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    state.set_derived_channels(defs)
}

#[tauri::command]
pub fn set_hex_capture(enabled: bool, state: State<'_, Arc<SessionManager>>) -> Result<(), AppError> {
    state.set_hex_capture(enabled)
}

#[tauri::command]
pub async fn set_control_signals(
    dtr: Option<bool>,
    rts: Option<bool>,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    let mgr = state.inner().clone();
    run_blocking(move || mgr.set_control_signals(dtr, rts)).await
}

#[tauri::command]
pub async fn send_payload(
    payload: String,
    mode: String,
    line_ending: String,
    checksum: ChecksumKind,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    let mgr = state.inner().clone();
    run_blocking(move || mgr.send_payload(payload, mode, line_ending, checksum)).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn send_template_payload(
    template: String,
    name: String,
    value: f64,
    digits: usize,
    mode: String,
    line_ending: String,
    checksum: ChecksumKind,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    let mgr = state.inner().clone();
    run_blocking(move || {
        mgr.send_template_payload(template, name, value, digits, mode, line_ending, checksum)
    })
    .await
}

#[tauri::command]
pub async fn trigger_estop(
    payload: Option<String>,
    mode: Option<String>,
    checksum: Option<ChecksumKind>,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    let mgr = state.inner().clone();
    run_blocking(move || mgr.trigger_estop(payload, mode, checksum)).await
}

#[tauri::command]
pub async fn reset_estop(state: State<'_, Arc<SessionManager>>) -> Result<(), AppError> {
    let mgr = state.inner().clone();
    run_blocking(move || mgr.reset_estop()).await
}

#[tauri::command]
pub async fn send_command(
    payload: String,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    let mgr = state.inner().clone();
    run_blocking(move || mgr.send_command(payload)).await
}

#[tauri::command]
pub async fn start_periodic_tx(
    spec: PeriodicTxSpec,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    let mgr = state.inner().clone();
    run_blocking(move || mgr.start_periodic_tx(spec)).await
}

#[tauri::command]
pub async fn stop_periodic_tx(
    id: String,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    let mgr = state.inner().clone();
    run_blocking(move || mgr.stop_periodic_tx(&id)).await
}

#[tauri::command]
pub async fn stop_all_periodic_tx(state: State<'_, Arc<SessionManager>>) -> Result<(), AppError> {
    let mgr = state.inner().clone();
    run_blocking(move || {
        mgr.stop_all_periodic_tx();
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn get_session_state(
    state: State<'_, Arc<SessionManager>>,
) -> Result<SessionStateSnapshot, AppError> {
    let mgr = state.inner().clone();
    run_blocking(move || Ok(mgr.get_session_state())).await
}

#[tauri::command]
pub async fn save_export_file(
    filename: String,
    content: String,
    target_path: Option<String>,
) -> Result<String, AppError> {
    run_blocking(move || {
        let full_path = if let Some(raw) = target_path.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
            let p = PathBuf::from(raw);
            if let Some(parent) = p.parent().filter(|d| !d.as_os_str().is_empty()) {
                std::fs::create_dir_all(parent)?;
            }
            p
        } else {
            let safe_name = std::path::Path::new(&filename)
                .file_name()
                .and_then(|s| s.to_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("seria_export.txt");

            let base_dir = std::env::var_os("HOME")
                .or_else(|| std::env::var_os("USERPROFILE"))
                .map(PathBuf::from)
                .map(|home| home.join("Downloads"))
                .unwrap_or_else(|| PathBuf::from("."));

            std::fs::create_dir_all(&base_dir)?;
            base_dir.join(safe_name)
        };

        std::fs::write(&full_path, content.as_bytes())?;
        Ok(full_path.to_string_lossy().into_owned())
    })
    .await
}

#[tauri::command]
pub fn reset_metrics(state: State<'_, Arc<SessionManager>>) -> Result<(), AppError> {
    state.reset_metrics()
}

#[tauri::command]
pub async fn start_recording(
    config: RecordStartConfig,
    state: State<'_, Arc<SessionManager>>,
) -> Result<RecordingStatus, AppError> {
    let mgr = state.inner().clone();
    run_blocking(move || mgr.recorder.start(config)).await
}

#[tauri::command]
pub async fn stop_recording(
    state: State<'_, Arc<SessionManager>>,
) -> Result<RecordingSummary, AppError> {
    let mgr = state.inner().clone();
    run_blocking(move || mgr.recorder.stop()).await
}

#[tauri::command]
pub fn add_record_marker(
    label: String,
    note: String,
    state: State<'_, Arc<SessionManager>>,
) -> Result<RecordMarker, AppError> {
    state.recorder.add_marker(label, note)
}

#[tauri::command]
pub fn get_recording_status(
    state: State<'_, Arc<SessionManager>>,
) -> Result<RecordingStatus, AppError> {
    state.recorder.status()
}

#[tauri::command]
pub async fn export_mcap_to_csv(mcap_path: String) -> Result<String, AppError> {
    run_blocking(move || do_export_mcap_to_csv(&mcap_path, None)).await
}

#[tauri::command]
pub async fn load_replay_file(
    path: String,
    max_frames: Option<usize>,
) -> Result<ReplayDataset, AppError> {
    run_blocking(move || do_load_replay_file(&path, max_frames)).await
}

#[tauri::command]
pub async fn configure_agent_bridge(
    config: AgentBridgeConfig,
    state: State<'_, Arc<SessionManager>>,
) -> Result<AgentBridgeStatus, AppError> {
    let mgr = state.inner().clone();
    run_blocking(move || mgr.configure_agent_bridge(config)).await
}

#[tauri::command]
pub fn get_agent_bridge_status(
    state: State<'_, Arc<SessionManager>>,
) -> Result<AgentBridgeStatus, AppError> {
    state.get_agent_bridge_status()
}

#[tauri::command]
pub fn sync_agent_workspace(
    payload: WorkspaceSyncPayload,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    state.sync_agent_workspace(payload)
}

#[tauri::command]
pub fn resolve_agent_action(
    id: String,
    approved: bool,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    state.resolve_agent_action(&id, approved)
}

#[tauri::command]
pub async fn configure_udp_mirror(
    config: UdpMirrorConfig,
    state: State<'_, Arc<SessionManager>>,
) -> Result<UdpMirrorStatus, AppError> {
    let mgr = state.inner().clone();
    run_blocking(move || mgr.configure_udp_mirror(config)).await
}

#[tauri::command]
pub fn get_udp_mirror_status(
    state: State<'_, Arc<SessionManager>>,
) -> Result<UdpMirrorStatus, AppError> {
    state.get_udp_mirror_status()
}

#[tauri::command]
pub fn sync_segments(
    segments: Vec<DataSegmentMeta>,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    state.agent_state.replace_segments(segments.clone());
    let _ = state.recorder.sync_segments(segments);
    Ok(())
}

#[tauri::command]
pub fn split_record_segment(
    label: Option<String>,
    note: Option<String>,
    source: Option<String>,
    state: State<'_, Arc<SessionManager>>,
) -> Result<serde_json::Value, AppError> {
    let at_ms = state.recorder.current_rel_t_ms();
    let (seg, all, seq) = state.agent_state.split_segment(
        label,
        note,
        source.as_deref().unwrap_or("manual"),
        at_ms,
        None,
    );
    let _ = state.recorder.sync_segments(all.clone());
    Ok(serde_json::json!({ "segment": seg, "segments": all, "startSeq": seq }))
}

#[tauri::command]
pub async fn export_data_package(
    request: ExportRequest,
    state: State<'_, Arc<SessionManager>>,
) -> Result<ExportResult, AppError> {
    let mgr = state.inner().clone();
    run_blocking(move || do_export_data_package(&request, &mgr.agent_state)).await
}

#[tauri::command]
pub async fn read_text_file(path: String) -> Result<String, AppError> {
    run_blocking(move || {
        let content = std::fs::read_to_string(&path)
            .map_err(|e| AppError::Message(format!("读取文件失败 `{path}`: {e}")))?;
        Ok(content)
    })
    .await
}

#[tauri::command]
pub fn get_launch_config_path(state: State<'_, crate::LaunchConfigPath>) -> Option<String> {
    state.0.lock().ok().and_then(|mut g| g.take())
}
