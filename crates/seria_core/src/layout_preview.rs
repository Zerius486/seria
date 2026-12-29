use crate::error::AppError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fmt::Write;

pub const GRID_COLS: usize = 24;
pub const GRID_TARGET_ROWS: usize = 20;
pub const GRID_MARGIN_PX: i32 = 8;
pub const GRID_PADDING_PX: i32 = 10;
pub const DEFAULT_OVERFLOW_ROW_HEIGHT: i32 = 24;
pub const TOP_BAR_PX: i32 = 42;
pub const TAB_BAR_PX: i32 = 30;
pub const STATUS_BAR_PX: i32 = 26;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutPreviewOptions {
    #[serde(default = "default_width")]
    pub width: u32,
    #[serde(default = "default_height")]
    pub height: u32,
    #[serde(default = "default_theme")]
    pub theme: String, // "light" | "dark"
    #[serde(default)]
    pub tab_id: Option<String>,
    #[serde(default = "default_true")]
    pub include_svg: bool,
}

fn default_width() -> u32 {
    1440
}
fn default_height() -> u32 {
    900
}
fn default_theme() -> String {
    "light".to_string()
}
fn default_true() -> bool {
    true
}

impl Default for LayoutPreviewOptions {
    fn default() -> Self {
        Self {
            width: 1440,
            height: 900,
            theme: "light".into(),
            tab_id: None,
            include_svg: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutIssue {
    pub severity: String, // "error" | "warning"
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub widget_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WidgetBboxPx {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewWidgetInfo {
    pub id: String,
    pub kind: String,
    pub title: String,
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub bbox_px: WidgetBboxPx,
    pub details: Vec<String>,
    pub has_issue: bool,
    pub overflows_fold: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutPreviewResult {
    pub tab_id: String,
    pub tab_title: String,
    pub available_tabs: Vec<String>,
    pub viewport_width: u32,
    pub viewport_height: u32,
    pub canvas_width_px: i32,
    pub canvas_height_px: i32,
    pub row_height_px: i32,
    pub total_rows: i32,
    pub content_height_px: i32,
    pub fits_single_screen: bool,
    pub overflow_px: i32,
    pub canvas_fill_pct: f64,
    pub widgets: Vec<PreviewWidgetInfo>,
    pub issues: Vec<LayoutIssue>,
    pub ascii_grid: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub svg: Option<String>,
}

struct WidgetMetaSpec {
    title: &'static str,
    min_w: i32,
    min_h: i32,
}

fn known_widget_spec(kind: &str) -> WidgetMetaSpec {
    match kind {
        "scope" => WidgetMetaSpec { title: "示波器", min_w: 8, min_h: 6 },
        "xy_plot" => WidgetMetaSpec { title: "XY 相平面", min_w: 6, min_h: 7 },
        "stat_gauge" => WidgetMetaSpec { title: "数值仪表盘", min_w: 6, min_h: 6 },
        "segments" => WidgetMetaSpec { title: "数据分段", min_w: 6, min_h: 6 },
        "metrics" => WidgetMetaSpec { title: "实时指标统计", min_w: 6, min_h: 7 },
        "fft" => WidgetMetaSpec { title: "实时 FFT 频谱", min_w: 8, min_h: 6 },
        "attitude" => WidgetMetaSpec { title: "3D 姿态指示", min_w: 6, min_h: 7 },
        "controls" => WidgetMetaSpec { title: "指令与参数发送台", min_w: 6, min_h: 7 },
        "terminal" => WidgetMetaSpec { title: "串口终端 / HEX", min_w: 6, min_h: 5 },
        _ => WidgetMetaSpec { title: "示波器", min_w: 6, min_h: 5 },
    }
}

fn infer_kind(id: &str, widgets_obj: Option<&serde_json::Map<String, Value>>) -> String {
    if let Some(wmap) = widgets_obj {
        if let Some(k) = wmap
            .get(id)
            .and_then(|v| v.get("kind"))
            .and_then(|v| v.as_str())
        {
            return k.to_string();
        }
    }
    if id.starts_with("xy") {
        "xy_plot".into()
    } else if id.starts_with("gauge") {
        "stat_gauge".into()
    } else if id.starts_with("segments") || id.starts_with("seg_") {
        "segments".into()
    } else if id.starts_with("scope") {
        "scope".into()
    } else if matches!(
        id,
        "metrics" | "fft" | "attitude" | "controls" | "terminal" | "segments"
    ) {
        id.into()
    } else {
        "scope".into()
    }
}

type LayoutRect = (String, i32, i32, i32, i32);

fn default_standard_layout() -> Vec<LayoutRect> {
    vec![
        ("scope_1".into(), 0, 0, 16, 20),
        ("controls".into(), 16, 0, 8, 12),
        ("segments".into(), 16, 12, 8, 8),
    ]
}

fn compute_row_height(canvas_height: i32, total_rows: i32) -> i32 {
    if total_rows <= GRID_TARGET_ROWS as i32 && canvas_height > 200 {
        let usable = canvas_height - GRID_PADDING_PX * 2 - (GRID_TARGET_ROWS as i32 - 1) * GRID_MARGIN_PX;
        (usable / GRID_TARGET_ROWS as i32).clamp(20, 36)
    } else {
        DEFAULT_OVERFLOW_ROW_HEIGHT
    }
}

fn extract_channel_names(root: &Value) -> HashMap<usize, String> {
    let mut map = HashMap::new();
    if let Some(aliases) = root.get("channelAliases").and_then(|v| v.as_object()) {
        for (k, v) in aliases {
            if let (Ok(idx), Some(name)) = (k.parse::<usize>(), v.as_str()) {
                if !name.trim().is_empty() {
                    map.insert(idx, name.trim().to_string());
                }
            }
        }
    }
    if let Some(arr) = root.get("channels").and_then(|v| v.as_array()) {
        for item in arr {
            if let Some(idx) = item.get("index").and_then(|v| v.as_u64()) {
                if let Some(alias) = item.get("alias").and_then(|v| v.as_str()) {
                    if !alias.trim().is_empty() {
                        map.insert(idx as usize, alias.trim().to_string());
                    }
                }
            }
        }
    }
    map
}

pub fn preview_config_layout(
    raw_json: &str,
    opts: &LayoutPreviewOptions,
) -> Result<LayoutPreviewResult, AppError> {
    let root: Value = serde_json::from_str(raw_json)
        .map_err(|e| AppError::Message(format!("JSON 解析失败: {e}")))?;

    let width = opts.width.clamp(640, 3840);
    let height = opts.height.clamp(480, 2160);
    let canvas_w = width as i32;
    let canvas_h = (height as i32 - TOP_BAR_PX - TAB_BAR_PX - STATUS_BAR_PX).max(200);
    let col_w = ((canvas_w - GRID_PADDING_PX * 2 - (GRID_COLS as i32 - 1) * GRID_MARGIN_PX) as f64)
        / GRID_COLS as f64;

    let widgets_obj = root.get("widgets").and_then(|v| v.as_object());
    let channel_names = extract_channel_names(&root);
    let buttons = root
        .get("debugButtons")
        .and_then(|v| v.as_array())
        .or_else(|| root.get("quickCommands").and_then(|v| v.as_array()))
        .cloned()
        .unwrap_or_default();
    let sliders = root
        .get("customSliders")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let presets = root
        .get("parameterPresets")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let uses_auto_split = buttons.iter().any(|b| {
        b.get("autoSplitSegment")
            .and_then(|v| v.as_str())
            .is_some_and(|s| !s.trim().is_empty())
    }) || presets.iter().any(|p| {
        p.get("autoSplitSegment")
            .and_then(|v| v.as_str())
            .is_some_and(|s| !s.trim().is_empty())
    });

    // Resolve tabs & target layout
    let tabs_arr = root.get("tabs").and_then(|v| v.as_array());
    let mut available_tabs = Vec::new();
    let (tab_id, tab_title, raw_items): (String, String, Vec<LayoutRect>) =
        if let Some(tabs) = tabs_arr.filter(|a| !a.is_empty()) {
            for t in tabs {
                if let Some(id) = t.get("id").and_then(|v| v.as_str()) {
                    available_tabs.push(id.to_string());
                }
            }
            let target_id = opts
                .tab_id
                .as_deref()
                .or_else(|| root.get("activeTabId").and_then(|v| v.as_str()));
            let chosen = target_id
                .and_then(|tid| {
                    tabs.iter()
                        .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(tid))
                })
                .unwrap_or(&tabs[0]);
            let tid = chosen
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("tab_main")
                .to_string();
            let ttitle = chosen
                .get("title")
                .and_then(|v| v.as_str())
                .unwrap_or("主工作台")
                .to_string();
            let items = parse_layout_array(chosen.get("layout").and_then(|v| v.as_array()));
            (tid, ttitle, items)
        } else if let Some(layout_arr) = root.get("layout").and_then(|v| v.as_array()) {
            available_tabs.push("tab_main".into());
            (
                "tab_main".into(),
                root.get("profileName")
                    .and_then(|v| v.as_str())
                    .unwrap_or("主工作台")
                    .to_string(),
                parse_layout_array(Some(layout_arr)),
            )
        } else {
            available_tabs.push("tab_main".into());
            (
                "tab_main".into(),
                root.get("profileName")
                    .and_then(|v| v.as_str())
                    .unwrap_or("默认工作台")
                    .to_string(),
                default_standard_layout(),
            )
        };

    let total_rows = raw_items
        .iter()
        .map(|(_, _, y, _, h)| (y + h).max(0))
        .max()
        .unwrap_or(0);
    let row_h = compute_row_height(canvas_h, total_rows);
    let content_h = if total_rows > 0 {
        GRID_PADDING_PX * 2 + total_rows * row_h + (total_rows - 1).max(0) * GRID_MARGIN_PX
    } else {
        0
    };
    let overflow_px = (content_h - canvas_h).max(0);
    let fits_single_screen = overflow_px == 0 && total_rows <= GRID_TARGET_ROWS as i32;

    let mut issues: Vec<LayoutIssue> = Vec::new();
    let mut issue_ids: HashSet<String> = HashSet::new();
    let mut seen_kinds: HashSet<String> = HashSet::new();

    if overflow_px > 0 || total_rows > GRID_TARGET_ROWS as i32 {
        issues.push(LayoutIssue {
            severity: "warning".into(),
            code: "vertical_overflow".into(),
            message: format!(
                "当前布局共 {total_rows} 行（{content_h}px），超过单屏 {canvas_h}px（溢出 {overflow_px}px），导入后需要垂直滚动"
            ),
            widget_id: None,
        });
    }

    let mut preview_widgets = Vec::with_capacity(raw_items.len());
    let mut occupied_cells = 0i64;

    for (id, x, y, w, h) in &raw_items {
        let kind = infer_kind(id, widgets_obj);
        seen_kinds.insert(kind.clone());
        let spec = known_widget_spec(&kind);
        let custom_title = widgets_obj
            .and_then(|wm| wm.get(id))
            .and_then(|v| v.get("title"))
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string);
        let title = custom_title.unwrap_or_else(|| {
            if matches!(kind.as_str(), "scope" | "xy_plot" | "stat_gauge") {
                format!("{} ({id})", spec.title)
            } else {
                spec.title.to_string()
            }
        });

        let px_x = GRID_PADDING_PX + (*x).max(0) * (col_w + GRID_MARGIN_PX as f64).round() as i32;
        let px_y = GRID_PADDING_PX + (*y).max(0) * (row_h + GRID_MARGIN_PX);
        let px_w = (((*w).max(1) as f64) * col_w + ((w - 1).max(0) * GRID_MARGIN_PX) as f64).round() as i32;
        let px_h = w_h_px(*h, row_h);
        let overflows_fold = px_y + px_h > canvas_h;
        let mut has_issue = overflows_fold;

        if *x < 0 || *y < 0 || x + w > GRID_COLS as i32 {
            has_issue = true;
            issue_ids.insert(id.clone());
            issues.push(LayoutIssue {
                severity: "error".into(),
                code: "out_of_bounds".into(),
                message: format!("控件 `{id}` 越出 24 列网格边界 (x={x}, w={w})"),
                widget_id: Some(id.clone()),
            });
        }
        if *w < spec.min_w || *h < spec.min_h {
            has_issue = true;
            issue_ids.insert(id.clone());
            issues.push(LayoutIssue {
                severity: "warning".into(),
                code: "below_min_size".into(),
                message: format!(
                    "控件 `{id}` 尺寸 {w}×{h} 小于推荐最小值 {}×{}，内容可能裁切",
                    spec.min_w, spec.min_h
                ),
                widget_id: Some(id.clone()),
            });
        }

        let mut details = Vec::new();
        match kind.as_str() {
            "scope" => {
                let chs: Vec<String> = widgets_obj
                    .and_then(|wm| wm.get(id))
                    .and_then(|v| v.get("scopeChannels"))
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .filter_map(|x| x.as_u64().map(|n| n as usize))
                            .map(|idx| {
                                channel_names
                                    .get(&idx)
                                    .cloned()
                                    .unwrap_or_else(|| format!("CH{idx}"))
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                if !chs.is_empty() {
                    details.push(format!("CH: {}", chs.join(", ")));
                } else {
                    details.push("CH: CH0, CH1, CH2".into());
                }
            }
            "controls" => {
                details.push(format!(
                    "{} 按键 · {} 滑块 · {} 预设",
                    buttons.len(),
                    sliders.len(),
                    presets.len()
                ));
                let est_btn_rows = buttons.len().div_ceil(2);
                let est_height_needed = 90 + est_btn_rows as i32 * 40 + if presets.is_empty() { 0 } else { 36 };
                if !buttons.is_empty() && est_height_needed > px_h {
                    has_issue = true;
                    issue_ids.insert(id.clone());
                    issues.push(LayoutIssue {
                        severity: "warning".into(),
                        code: "crowded_controls".into(),
                        message: format!(
                            "控件 `{id}` 内含 {} 个按键（预计需 {est_height_needed}px，当前高 {px_h}px），可能需要内部滚动",
                            buttons.len()
                        ),
                        widget_id: Some(id.clone()),
                    });
                }
            }
            "segments" => {
                details.push("切分 (S) · 门控 · 导出".into());
            }
            "xy_plot" => {
                details.push("XY 相平面轨迹".into());
            }
            "stat_gauge" => {
                details.push("火花线 / 位域状态灯".into());
            }
            "fft" => details.push("实时 FFT 频谱".into()),
            "attitude" => details.push("3D 姿态指示".into()),
            "metrics" => details.push("阶跃 / 跟踪误差指标".into()),
            "terminal" => details.push("Text / ANSI / HEX".into()),
            _ => {}
        }

        occupied_cells += (*w as i64).max(0) * (*h as i64).max(0);
        preview_widgets.push(PreviewWidgetInfo {
            id: id.clone(),
            kind,
            title,
            x: *x,
            y: *y,
            w: *w,
            h: *h,
            bbox_px: WidgetBboxPx {
                x: px_x,
                y: px_y,
                width: px_w,
                height: px_h,
            },
            details,
            has_issue,
            overflows_fold,
        });
    }

    // Collision detection
    for i in 0..preview_widgets.len() {
        for j in (i + 1)..preview_widgets.len() {
            let a = &preview_widgets[i];
            let b = &preview_widgets[j];
            let overlap_x = a.x < b.x + b.w && b.x < a.x + a.w;
            let overlap_y = a.y < b.y + b.h && b.y < a.y + a.h;
            if overlap_x && overlap_y {
                issue_ids.insert(a.id.clone());
                issue_ids.insert(b.id.clone());
                issues.push(LayoutIssue {
                    severity: "error".into(),
                    code: "collision".into(),
                    message: format!("控件 `{}` 与 `{}` 发生网格重叠", a.id, b.id),
                    widget_id: Some(a.id.clone()),
                });
            }
        }
    }
    for w in &mut preview_widgets {
        if issue_ids.contains(&w.id) {
            w.has_issue = true;
        }
    }

    if (!buttons.is_empty() || !sliders.is_empty() || !presets.is_empty())
        && !seen_kinds.contains("controls")
    {
        issues.push(LayoutIssue {
            severity: "warning".into(),
            code: "missing_referenced_widget".into(),
            message: "JSON 配置了按键/滑块/预设，但当前标签页未放置 `controls` 控件".into(),
            widget_id: None,
        });
    }
    if uses_auto_split && !seen_kinds.contains("segments") {
        issues.push(LayoutIssue {
            severity: "warning".into(),
            code: "missing_referenced_widget".into(),
            message: "JSON 配置了 `autoSplitSegment`，建议在布局中添加 `segments` 分段控件以便观察和导出".into(),
            widget_id: None,
        });
    }

    let canvas_area = (GRID_COLS as f64) * (GRID_TARGET_ROWS as f64);
    let fill_pct = ((occupied_cells as f64 / canvas_area) * 1000.0).round() / 10.0;
    let ascii_grid = build_ascii_grid(&preview_widgets, total_rows.max(GRID_TARGET_ROWS as i32));
    let svg = if opts.include_svg {
        Some(build_svg_preview(
            width,
            height,
            canvas_w,
            canvas_h,
            &opts.theme,
            &tab_title,
            &preview_widgets,
            &issues,
            fits_single_screen,
            overflow_px,
        ))
    } else {
        None
    };

    Ok(LayoutPreviewResult {
        tab_id,
        tab_title,
        available_tabs,
        viewport_width: width,
        viewport_height: height,
        canvas_width_px: canvas_w,
        canvas_height_px: canvas_h,
        row_height_px: row_h,
        total_rows,
        content_height_px: content_h,
        fits_single_screen,
        overflow_px,
        canvas_fill_pct: fill_pct,
        widgets: preview_widgets,
        issues,
        ascii_grid,
        svg,
    })
}

fn w_h_px(h: i32, row_h: i32) -> i32 {
    let clamped = h.max(1);
    clamped * row_h + (clamped - 1) * GRID_MARGIN_PX
}

fn parse_layout_array(arr: Option<&Vec<Value>>) -> Vec<LayoutRect> {
    let Some(list) = arr else {
        return Vec::new();
    };
    list.iter()
        .filter_map(|item| {
            let id = item.get("i").and_then(|v| v.as_str())?.to_string();
            let x = item.get("x").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let y = item.get("y").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
            let w = item.get("w").and_then(|v| v.as_i64()).unwrap_or(6) as i32;
            let h = item.get("h").and_then(|v| v.as_i64()).unwrap_or(6) as i32;
            Some((id, x, y, w, h))
        })
        .collect()
}

fn build_ascii_grid(widgets: &[PreviewWidgetInfo], rows_to_show: i32) -> String {
    let max_r = rows_to_show.clamp(1, 36) as usize;
    let mut grid = vec![vec!['.'; GRID_COLS]; max_r];
    let sym = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J'];
    for (idx, w) in widgets.iter().enumerate() {
        let ch = sym[idx % sym.len()];
        let y0 = w.y.max(0) as usize;
        let y1 = (w.y + w.h).max(0) as usize;
        let x0 = w.x.max(0) as usize;
        let x1 = (w.x + w.w).max(0) as usize;
        for row in grid.iter_mut().take(y1.min(max_r)).skip(y0) {
            for cell in row.iter_mut().take(x1.min(GRID_COLS)).skip(x0) {
                *cell = if *cell == '.' { ch } else { '!' };
            }
        }
    }
    let mut out = String::new();
    for (r, row) in grid.iter().enumerate() {
        let mark = if r == GRID_TARGET_ROWS { "--- FOLD ---\n" } else { "" };
        if !mark.is_empty() {
            out.push_str(mark);
        }
        let line: String = row.iter().collect();
        let _ = writeln!(out, "{r:02} |{line}|");
    }
    for (idx, w) in widgets.iter().enumerate() {
        let _ = writeln!(
            out,
            "{} = {} [{}] ({},{} {}x{}){}",
            sym[idx % sym.len()],
            w.id,
            w.kind,
            w.x,
            w.y,
            w.w,
            w.h,
            if w.overflows_fold { " OVERFLOW" } else { "" }
        );
    }
    out
}

fn escape_xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
}

#[allow(clippy::too_many_arguments)]
fn build_svg_preview(
    vw: u32,
    vh: u32,
    _cw: i32,
    ch: i32,
    theme: &str,
    tab_title: &str,
    widgets: &[PreviewWidgetInfo],
    issues: &[LayoutIssue],
    fits: bool,
    overflow_px: i32,
) -> String {
    let is_dark = theme.eq_ignore_ascii_case("dark");
    let (bg, chrome, card, border, text, muted, accent, danger) = if is_dark {
        (
            "#09090b",
            "#0c0c0f",
            "#111114",
            "#27272a",
            "#fafafa",
            "#a1a1aa",
            "#3b82f6",
            "#ef4444",
        )
    } else {
        (
            "#fafafa",
            "#ffffff",
            "#ffffff",
            "#d4d4d8",
            "#09090b",
            "#71717a",
            "#2563eb",
            "#dc2626",
        )
    };

    let extra_h = overflow_px.min(480);
    let total_svg_h = vh as i32 + extra_h;
    let fold_y = TOP_BAR_PX + TAB_BAR_PX + ch;

    let mut svg = String::with_capacity(4096);
    let _ = write!(
        svg,
        r##"<svg xmlns="http://www.w3.org/2000/svg" width="{vw}" height="{total_svg_h}" viewBox="0 0 {vw} {total_svg_h}" font-family="ui-sans-serif, system-ui, -apple-system, sans-serif">"##
    );
    let _ = write!(
        svg,
        r##"<rect x="0" y="0" width="{vw}" height="{total_svg_h}" fill="{bg}"/>"##
    );
    // TopBar
    let _ = write!(
        svg,
        r##"<rect x="0" y="0" width="{vw}" height="{TOP_BAR_PX}" fill="{chrome}" stroke="{border}"/>"##
    );
    let _ = write!(
        svg,
        r##"<text x="16" y="26" fill="{text}" font-size="13" font-weight="600">seria · Layout Preview ({vw}×{vh})</text>"##
    );
    let badge_color = if fits { "#16a34a" } else { danger };
    let badge_text = if fits {
        "FITS SINGLE SCREEN".to_string()
    } else {
        format!("OVERFLOW +{overflow_px}px")
    };
    let bx = vw as i32 - 220;
    let _ = write!(
        svg,
        r##"<rect x="{bx}" y="10" width="160" height="22" rx="5" fill="{badge_color}" fill-opacity="0.14" stroke="{badge_color}"/>"##
    );
    let _ = write!(
        svg,
        r##"<text x="{}" y="25" fill="{badge_color}" font-size="10.5" font-weight="600" text-anchor="middle">{}</text>"##,
        bx + 80,
        escape_xml(&badge_text)
    );
    // Window controls sketch
    let _ = write!(
        svg,
        r##"<text x="{}" y="25" fill="{muted}" font-size="12" text-anchor="end">—  □  ×</text>"##,
        vw as i32 - 14
    );
    // TabBar
    let _ = write!(
        svg,
        r##"<rect x="0" y="{TOP_BAR_PX}" width="{vw}" height="{TAB_BAR_PX}" fill="{bg}" stroke="{border}"/>"##
    );
    let _ = write!(
        svg,
        r##"<rect x="10" y="{}" width="136" height="22" rx="5" fill="{card}" stroke="{border}"/>"##,
        TOP_BAR_PX + 4
    );
    let _ = write!(
        svg,
        r##"<text x="20" y="{}" fill="{text}" font-size="11" font-weight="500">{}</text>"##,
        TOP_BAR_PX + 19,
        escape_xml(tab_title)
    );

    // Widgets
    let offset_y = TOP_BAR_PX + TAB_BAR_PX;
    for w in widgets {
        let rx = w.bbox_px.x;
        let ry = offset_y + w.bbox_px.y;
        let rw = w.bbox_px.width.max(40);
        let rh = w.bbox_px.height.max(40);
        let stroke = if w.has_issue { danger } else { border };
        let sw = if w.has_issue { 2 } else { 1 };
        let _ = write!(
            svg,
            r##"<rect x="{rx}" y="{ry}" width="{rw}" height="{rh}" rx="8" fill="{card}" stroke="{stroke}" stroke-width="{sw}"/>"##
        );
        let _ = write!(
            svg,
            r##"<line x1="{rx}" y1="{}" x2="{}" y2="{}" stroke="{border}"/>"##,
            ry + 30,
            rx + rw,
            ry + 30
        );
        let _ = write!(
            svg,
            r##"<text x="{}" y="{}" fill="{text}" font-size="12" font-weight="600">{}</text>"##,
            rx + 12,
            ry + 20,
            escape_xml(&w.title)
        );
        let _ = write!(
            svg,
            r##"<text x="{}" y="{}" fill="{muted}" font-size="10.5" text-anchor="end">{}×{} ({rw}×{rh}px)</text>"##,
            rx + rw - 10,
            ry + 20,
            w.w,
            w.h
        );
        if let Some(d) = w.details.first() {
            let _ = write!(
                svg,
                r##"<text x="{}" y="{}" fill="{muted}" font-size="11">{}</text>"##,
                rx + 12,
                ry + 50,
                escape_xml(d)
            );
        }
        if w.kind == "scope" && rh > 120 {
            let wave_y = ry + rh / 2 + 12;
            let _ = write!(
                svg,
                r##"<polyline fill="none" stroke="{accent}" stroke-width="2" stroke-opacity="0.7" points="{},{} {},{} {},{} {},{} {},{}"/>"##,
                rx + 16,
                wave_y,
                rx + rw / 4,
                wave_y - 26,
                rx + rw / 2,
                wave_y + 18,
                rx + rw * 3 / 4,
                wave_y - 18,
                rx + rw - 16,
                wave_y
            );
        }
        if w.overflows_fold {
            let _ = write!(
                svg,
                r##"<text x="{}" y="{}" fill="{danger}" font-size="10.5" font-weight="600">⚠ 超出首屏底部</text>"##,
                rx + 12,
                ry + rh - 12
            );
        }
    }

    // Fold line
    let _ = write!(
        svg,
        r##"<line x1="0" y1="{fold_y}" x2="{vw}" y2="{fold_y}" stroke="{danger}" stroke-width="1.5" stroke-dasharray="8 5"/>"##
    );
    let _ = write!(
        svg,
        r##"<text x="12" y="{}" fill="{danger}" font-size="10.5" font-weight="600">Viewport Fold ({vh}px · {GRID_TARGET_ROWS} rows)</text>"##,
        fold_y - 6
    );

    // StatusBar at bottom of fold
    let sb_y = total_svg_h - STATUS_BAR_PX;
    let _ = write!(
        svg,
        r##"<rect x="0" y="{sb_y}" width="{vw}" height="{STATUS_BAR_PX}" fill="{chrome}" stroke="{border}"/>"##
    );
    let issue_summary = if issues.is_empty() {
        "No layout issues".to_string()
    } else {
        format!("{} issue(s): {}", issues.len(), issues[0].message)
    };
    let _ = write!(
        svg,
        r##"<text x="12" y="{}" fill="{muted}" font-size="10.5">{}</text>"##,
        sb_y + 17,
        escape_xml(&issue_summary)
    );
    svg.push_str("</svg>");
    svg
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_20_row_layout_fits_single_screen() {
        let cfg = r#"{
            "profileName": "FOC",
            "channels": [{"index": 0, "alias": "Iq_ref", "unit": "A"}],
            "debugButtons": [{"id": "b1", "name": "Enable", "payload": "en", "autoSplitSegment": "run"}],
            "layout": [
                {"i": "scope_1", "x": 0, "y": 0, "w": 16, "h": 20},
                {"i": "controls", "x": 16, "y": 0, "w": 8, "h": 12},
                {"i": "segments", "x": 16, "y": 12, "w": 8, "h": 8}
            ]
        }"#;
        let res = preview_config_layout(cfg, &LayoutPreviewOptions::default()).unwrap();
        assert!(res.fits_single_screen);
        assert_eq!(res.overflow_px, 0);
        assert!(res.issues.is_empty());
        assert!(res.svg.as_deref().unwrap().starts_with("<svg"));
        assert!(res.ascii_grid.contains("A = scope_1"));
    }

    #[test]
    fn detects_overflow_collision_and_missing_widgets() {
        let cfg = r#"{
            "debugButtons": [{"id": "b1", "name": "Step", "payload": "step", "autoSplitSegment": "step1"}],
            "layout": [
                {"i": "scope_1", "x": 0, "y": 0, "w": 16, "h": 16},
                {"i": "scope_2", "x": 8, "y": 12, "w": 16, "h": 14}
            ]
        }"#;
        let res = preview_config_layout(cfg, &LayoutPreviewOptions::default()).unwrap();
        assert!(!res.fits_single_screen);
        assert!(res.overflow_px > 0);
        let codes: HashSet<&str> = res.issues.iter().map(|i| i.code.as_str()).collect();
        assert!(codes.contains("vertical_overflow"));
        assert!(codes.contains("collision"));
        assert!(codes.contains("missing_referenced_widget"));
    }
}
