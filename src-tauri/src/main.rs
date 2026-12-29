#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.iter().any(|arg| arg == "--mcp") {
        seria_core::agent::mcp::run_stdio_server();
        return;
    }
    if let Some(pos) = args.iter().position(|arg| arg == "--preview-config") {
        let Some(cfg_path) = args.get(pos + 1) else {
            eprintln!("Usage: seria --preview-config <config.json> [--out preview.svg] [--width 1440] [--height 900] [--theme light|dark] [--tab id]");
            std::process::exit(2);
        };
        let mut opts = seria_core::layout_preview::LayoutPreviewOptions::default();
        let mut out_svg: Option<String> = None;
        let mut i = pos + 2;
        while i < args.len() {
            match args[i].as_str() {
                "--out" if i + 1 < args.len() => {
                    out_svg = Some(args[i + 1].clone());
                    i += 2;
                }
                "--width" if i + 1 < args.len() => {
                    opts.width = args[i + 1].parse().unwrap_or(1440);
                    i += 2;
                }
                "--height" if i + 1 < args.len() => {
                    opts.height = args[i + 1].parse().unwrap_or(900);
                    i += 2;
                }
                "--theme" if i + 1 < args.len() => {
                    opts.theme = args[i + 1].clone();
                    i += 2;
                }
                "--tab" if i + 1 < args.len() => {
                    opts.tab_id = Some(args[i + 1].clone());
                    i += 2;
                }
                _ => i += 1,
            }
        }
        let raw = match std::fs::read_to_string(cfg_path) {
            Ok(s) => s,
            Err(e) => {
                eprintln!("Failed to read {cfg_path}: {e}");
                std::process::exit(1);
            }
        };
        let mut res = match seria_core::layout_preview::preview_config_layout(&raw, &opts) {
            Ok(r) => r,
            Err(e) => {
                eprintln!("Preview error: {e}");
                std::process::exit(1);
            }
        };
        if let (Some(p), Some(svg)) = (out_svg, res.svg.take()) {
            let _ = std::fs::write(&p, svg.as_bytes());
        } else {
            res.svg = None;
        }
        println!("{}", serde_json::to_string_pretty(&res).unwrap());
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
