pub mod analytics;
pub mod commands;
pub mod error;
pub mod protocol;
pub mod serial;

use serial::SessionManager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(SessionManager::default())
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running seria tauri application");
}
