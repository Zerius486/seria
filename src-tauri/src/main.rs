#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if std::env::args().any(|arg| arg == "--mcp") {
        seria_core::agent::mcp::run_stdio_server();
        return;
    }

    #[cfg(target_os = "linux")]
    {
        let on_wayland = std::env::var_os("WAYLAND_DISPLAY").is_some();
        let dmabuf_unset = std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none();
        let has_nvidia = std::path::Path::new("/dev/nvidia0").exists()
            || std::path::Path::new("/proc/driver/nvidia").exists();
        if on_wayland && dmabuf_unset && has_nvidia {
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
        }
    }

    seria_lib::run()
}
