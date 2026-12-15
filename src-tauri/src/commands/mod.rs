use crate::agent::state::{AgentBridgeConfig, AgentBridgeStatus, WorkspaceSyncPayload};
use crate::error::AppError;
use crate::protocol::checksum::ChecksumKind;
use crate::recorder::{
    export_mcap_to_csv as do_export_mcap_to_csv, RecordMarker, RecordStartConfig, RecordingStatus,
    RecordingSummary,
};
use crate::serial::ports::PortInfo;
use crate::serial::{ConnectConfig, SessionManager, TelemetryEvent};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::ipc::Channel;
use tauri::State;

#[tauri::command]
pub fn list_ports(state: State<'_, Arc<SessionManager>>) -> Result<Vec<PortInfo>, AppError> {
    state.list_ports()
}

#[tauri::command]
pub fn connect_port(
    config: ConnectConfig,
    on_event: Channel<TelemetryEvent>,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    state.connect(config, on_event)
}

#[tauri::command]
pub fn disconnect_port(state: State<'_, Arc<SessionManager>>) -> Result<(), AppError> {
    state.disconnect()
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
pub fn set_fft_config(
    enabled: bool,
    channel: usize,
    window_size: usize,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    state.set_fft_config(enabled, channel, window_size)
}

#[tauri::command]
pub fn set_hex_capture(enabled: bool, state: State<'_, Arc<SessionManager>>) -> Result<(), AppError> {
    state.set_hex_capture(enabled)
}

#[tauri::command]
pub fn set_control_signals(
    dtr: Option<bool>,
    rts: Option<bool>,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    state.set_control_signals(dtr, rts)
}

#[tauri::command]
pub fn send_payload(
    payload: String,
    mode: String,
    line_ending: String,
    checksum: ChecksumKind,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    state.send_payload(payload, mode, line_ending, checksum)
}

#[tauri::command]
pub fn trigger_estop(
    payload: Option<String>,
    mode: Option<String>,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    state.trigger_estop(payload, mode)
}

#[tauri::command]
pub fn send_command(
    payload: String,
    state: State<'_, Arc<SessionManager>>,
) -> Result<(), AppError> {
    state.send_command(payload)
}

#[tauri::command]
pub fn save_export_file(filename: String, content: String) -> Result<String, AppError> {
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
    let full_path = base_dir.join(safe_name);
    std::fs::write(&full_path, content.as_bytes())?;
    Ok(full_path.to_string_lossy().into_owned())
}

#[tauri::command]
pub fn reset_metrics(state: State<'_, Arc<SessionManager>>) -> Result<(), AppError> {
    state.reset_metrics()
}

#[tauri::command]
pub fn start_recording(
    config: RecordStartConfig,
    state: State<'_, Arc<SessionManager>>,
) -> Result<RecordingStatus, AppError> {
    state.recorder.start(config)
}

#[tauri::command]
pub fn stop_recording(state: State<'_, Arc<SessionManager>>) -> Result<RecordingSummary, AppError> {
    state.recorder.stop()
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
pub fn export_mcap_to_csv(mcap_path: String) -> Result<String, AppError> {
    do_export_mcap_to_csv(&mcap_path, None)
}

#[tauri::command]
pub fn configure_agent_bridge(
    config: AgentBridgeConfig,
    state: State<'_, Arc<SessionManager>>,
) -> Result<AgentBridgeStatus, AppError> {
    state.inner().configure_agent_bridge(config)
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
