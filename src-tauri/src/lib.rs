pub mod agent;
pub mod analytics;
pub mod commands;
pub mod error;
pub mod protocol;
pub mod recorder;
pub mod serial;

use serial::SessionManager;
use std::sync::Arc;
use tauri::{Manager, RunEvent};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let manager = Arc::new(SessionManager::default());
    let manager_cleanup = manager.clone();

    let app = tauri::Builder::default()
        .manage(manager)
        .setup(|app| {
            let mgr = app.state::<Arc<SessionManager>>();
            mgr.set_app_handle(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_ports,
            commands::connect_port,
            commands::disconnect_port,
            commands::set_metrics_channels,
            commands::set_fft_config,
            commands::set_hex_capture,
            commands::set_control_signals,
            commands::send_payload,
            commands::trigger_estop,
            commands::send_command,
            commands::save_export_file,
            commands::reset_metrics,
            commands::start_recording,
            commands::stop_recording,
            commands::add_record_marker,
            commands::get_recording_status,
            commands::export_mcap_to_csv,
            commands::configure_agent_bridge,
            commands::get_agent_bridge_status,
            commands::sync_agent_workspace,
            commands::resolve_agent_action,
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
