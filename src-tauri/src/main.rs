#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args().any(|arg| arg == "--mcp") {
        seria_lib::agent::mcp::run_stdio_server();
        return;
    }
    seria_lib::run()
}
