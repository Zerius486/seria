use seria_core::layout_preview::{preview_config_layout, LayoutPreviewOptions};
use std::fs;
use std::path::PathBuf;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.len() < 2 {
        eprintln!("Usage: seria_preview <config.seria.json> [--out preview.svg] [--width 1440] [--height 900] [--theme light|dark] [--tab id]");
        std::process::exit(2);
    }

    let config_path = &args[1];
    let mut out_svg: Option<PathBuf> = None;
    let mut opts = LayoutPreviewOptions::default();

    let mut i = 2;
    while i < args.len() {
        match args[i].as_str() {
            "--out" if i + 1 < args.len() => {
                out_svg = Some(PathBuf::from(&args[i + 1]));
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
            other => {
                eprintln!("Unknown option: {other}");
                std::process::exit(2);
            }
        }
    }

    let raw = fs::read_to_string(config_path).unwrap_or_else(|e| {
        eprintln!("Failed to read {config_path}: {e}");
        std::process::exit(1);
    });
    let mut res = preview_config_layout(&raw, &opts).unwrap_or_else(|e| {
        eprintln!("Preview error: {e}");
        std::process::exit(1);
    });

    if let Some(ref p) = out_svg {
        if let Some(svg) = res.svg.take() {
            if let Some(parent) = p.parent().filter(|d| !d.as_os_str().is_empty()) {
                let _ = fs::create_dir_all(parent);
            }
            fs::write(p, svg.as_bytes()).unwrap_or_else(|e| {
                eprintln!("Failed to write SVG {}: {e}", p.display());
                std::process::exit(1);
            });
            eprintln!("Wrote SVG preview -> {}", p.display());
        }
    } else {
        res.svg = None;
    }

    println!("{}", serde_json::to_string_pretty(&res).unwrap());
}
