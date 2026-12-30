pub mod commands;

use seria_core::serial::{SessionManager, TelemetryEvent};
use seria_core::{TelemetrySink, UiEventEmitter};
use std::sync::{Arc, Mutex};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, RunEvent};

pub struct LaunchConfigPath(pub Mutex<Option<String>>);

struct TauriEventEmitter(AppHandle);

impl UiEventEmitter for TauriEventEmitter {
    fn emit_event(&self, event: &str, payload: serde_json::Value) {
        let _ = self.0.emit(event, payload);
    }
}

pub struct TauriChannelSink(pub Channel<TelemetryEvent>);

impl TelemetrySink for TauriChannelSink {
    fn send(&self, event: TelemetryEvent) -> bool {
        self.0.send(event).is_ok()
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let args: Vec<String> = std::env::args().collect();
    let launch_cfg = args
        .windows(2)
        .find(|w| w[0] == "--config")
        .map(|w| w[1].clone());

    let manager = Arc::new(SessionManager::default());
    let manager_cleanup = manager.clone();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(manager)
        .manage(LaunchConfigPath(Mutex::new(launch_cfg)))
        .setup(|app| {
            let mgr = app.state::<Arc<SessionManager>>();
            mgr.set_ui_emitter(Arc::new(TauriEventEmitter(app.handle().clone())));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_ports,
            commands::connect_port,
            commands::disconnect_port,
            commands::set_metrics_channels,
            commands::set_timebase_config,
            commands::set_fft_config,
            commands::set_derived_channels,
            commands::set_hex_capture,
            commands::set_control_signals,
            commands::send_payload,
            commands::send_template_payload,
            commands::trigger_estop,
            commands::reset_estop,
            commands::send_command,
            commands::start_periodic_tx,
            commands::stop_periodic_tx,
            commands::stop_all_periodic_tx,
            commands::get_session_state,
            commands::save_export_file,
            commands::reset_metrics,
            commands::start_recording,
            commands::stop_recording,
            commands::add_record_marker,
            commands::get_recording_status,
            commands::export_mcap_to_csv,
            commands::load_replay_file,
            commands::configure_agent_bridge,
            commands::get_agent_bridge_status,
            commands::sync_agent_workspace,
            commands::resolve_agent_action,
            commands::configure_udp_mirror,
            commands::get_udp_mirror_status,
            commands::sync_segments,
            commands::split_record_segment,
            commands::export_data_package,
            commands::read_text_file,
            commands::get_launch_config_path,
        ])
        .build(tauri::generate_context!())
        .expect("error while building seria tauri application");

    app.run(move |_app_handle, event| {
        if let RunEvent::Exit = event {
            let _ = manager_cleanup.disconnect();
            manager_cleanup.shutdown_agent_bridge();
        }
    });
}
