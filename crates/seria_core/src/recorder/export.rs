use super::{
    build_telemetry_schema, build_unique_alias_keys, encode_frame_json, escape_csv,
    new_zstd_mcap_writer, ChannelMetaInfo, DataSegmentMeta, SessionManifest,
};
use crate::agent::state::AgentSharedState;
use crate::error::AppError;
use mcap::records::{MessageHeader, Metadata};
use mcap::MessageStream;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum ExportFormat {
    #[default]
    Csv,
    Mcap,
    Npy,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum ExportScope {
    #[default]
    All,
    SplitDir,
    Segment,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    #[serde(default = "default_export_source")]
    pub source: String, // "buffer" | "recording"
    #[serde(default)]
    pub mcap_path: Option<String>,
    #[serde(default)]
    pub format: ExportFormat,
    #[serde(default)]
    pub scope: ExportScope,
    pub output_path: String,
    #[serde(default)]
    pub channels: Option<Vec<usize>>,
    #[serde(default)]
    pub segment_ids: Option<Vec<u64>>,
    #[serde(default)]
    pub range_start_ms: Option<f64>,
    #[serde(default)]
    pub range_end_ms: Option<f64>,
    #[serde(default)]
    pub include_excluded: bool,
    #[serde(default = "default_true")]
    pub zero_based_time: bool,
    #[serde(default)]
    pub segments: Option<Vec<DataSegmentMeta>>,
    #[serde(default)]
    pub channel_meta: Option<Vec<ChannelMetaInfo>>,
}

fn default_export_source() -> String {
    "buffer".to_string()
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportArtifact {
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub segment_id: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub segment_label: Option<String>,
    pub frames: u64,
    pub start_ms: f64,
    pub end_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub format: ExportFormat,
    pub scope: ExportScope,
    pub output_path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manifest_path: Option<String>,
    pub total_frames: u64,
    pub total_files: usize,
    pub artifacts: Vec<ExportArtifact>,
}

struct MaterializedTable {
    timestamps_ms: Vec<f64>,
    columns: Vec<Vec<f32>>, // [ch][row]
    channel_meta: Vec<ChannelMetaInfo>,
    segments: Vec<DataSegmentMeta>,
    sample_rate_hz: f32,
}

pub fn export_data_package(
    req: &ExportRequest,
    agent_state: &AgentSharedState,
) -> Result<ExportResult, AppError> {
    let mut table = load_source_table(req, agent_state)?;
    if table.timestamps_ms.is_empty() {
        return Err(AppError::Message("当前数据源没有可导出的波形帧".into()));
    }

    if let Some(ref override_segs) = req.segments {
        table.segments = override_segs.clone();
    }
    if let Some(ref override_meta) = req.channel_meta {
        if override_meta.len() == table.columns.len() {
            table.channel_meta = override_meta.clone();
        }
    }

    // Normalize relative timeline if needed so segments aligned to 0-based t_ms match.
    let segs_sorted = {
        let mut s = table.segments.clone();
        s.sort_by(|a, b| a.start_ms.total_cmp(&b.start_ms));
        s
    };

    let out_path = PathBuf::from(req.output_path.trim());
    if out_path.as_os_str().is_empty() {
        return Err(AppError::Message("导出路径不能为空".into()));
    }

    match req.scope {
        ExportScope::All => {
            let row_indices = collect_filtered_rows(&table.timestamps_ms, &segs_sorted, req, None);
            let art = write_single_artifact(
                &table,
                &segs_sorted,
                &row_indices,
                req.format,
                &out_path,
                None,
                req.zero_based_time,
            )?;
            let total_frames = art.frames;
            Ok(ExportResult {
                format: req.format,
                scope: req.scope,
                output_path: art.path.clone(),
                manifest_path: None,
                total_frames,
                total_files: 1,
                artifacts: vec![art],
            })
        }
        ExportScope::Segment => {
            if let Some(ref ids) = req.segment_ids {
                if ids.len() == 1 {
                    let target_id = ids[0];
                    let seg = segs_sorted.iter().find(|s| s.id == target_id);
                    let row_indices =
                        collect_filtered_rows(&table.timestamps_ms, &segs_sorted, req, Some(target_id));
                    if row_indices.is_empty() {
                        return Err(AppError::Message(format!("分段 #{target_id} 内没有数据帧")));
                    }
                    let art = write_single_artifact(
                        &table,
                        &segs_sorted,
                        &row_indices,
                        req.format,
                        &out_path,
                        seg,
                        req.zero_based_time,
                    )?;
                    let total_frames = art.frames;
                    return Ok(ExportResult {
                        format: req.format,
                        scope: req.scope,
                        output_path: art.path.clone(),
                        manifest_path: None,
                        total_frames,
                        total_files: 1,
                        artifacts: vec![art],
                    });
                }
            }
            let row_indices = collect_filtered_rows(&table.timestamps_ms, &segs_sorted, req, None);
            if row_indices.is_empty() {
                return Err(AppError::Message("选定范围内没有可导出的数据帧".into()));
            }
            let art = write_single_artifact(
                &table,
                &segs_sorted,
                &row_indices,
                req.format,
                &out_path,
                None,
                req.zero_based_time,
            )?;
            let total_frames = art.frames;
            Ok(ExportResult {
                format: req.format,
                scope: req.scope,
                output_path: art.path.clone(),
                manifest_path: None,
                total_frames,
                total_files: 1,
                artifacts: vec![art],
            })
        }
        ExportScope::SplitDir => {
            fs::create_dir_all(&out_path)?;
            let mut artifacts = Vec::new();
            let mut total_frames = 0u64;

            let target_segs: Vec<&DataSegmentMeta> = segs_sorted
                .iter()
                .filter(|s| req.include_excluded || !s.excluded)
                .filter(|s| match &req.segment_ids {
                    Some(ids) if !ids.is_empty() => ids.contains(&s.id),
                    _ => true,
                })
                .collect();

            if target_segs.is_empty() {
                // Fallback: write whole stream as single segment file inside dir
                let rows = collect_filtered_rows(&table.timestamps_ms, &segs_sorted, req, None);
                let target = match req.format {
                    ExportFormat::Csv => out_path.join("01_all.csv"),
                    ExportFormat::Mcap => out_path.join("01_all.mcap"),
                    ExportFormat::Npy => out_path.join("01_all"),
                };
                let art = write_single_artifact(
                    &table,
                    &segs_sorted,
                    &rows,
                    req.format,
                    &target,
                    None,
                    req.zero_based_time,
                )?;
                total_frames += art.frames;
                artifacts.push(art);
            } else {
                for (pos, seg) in target_segs.iter().enumerate() {
                    let rows =
                        collect_filtered_rows(&table.timestamps_ms, &segs_sorted, req, Some(seg.id));
                    if rows.is_empty() {
                        continue;
                    }
                    let slug = sanitize_filename(&seg.label);
                    let stem = format!("{:02}_{}", pos + 1, if slug.is_empty() { format!("seg{}", seg.id) } else { slug });
                    let target = match req.format {
                        ExportFormat::Csv => out_path.join(format!("{stem}.csv")),
                        ExportFormat::Mcap => out_path.join(format!("{stem}.mcap")),
                        ExportFormat::Npy => out_path.join(&stem),
                    };
                    let art = write_single_artifact(
                        &table,
                        &segs_sorted,
                        &rows,
                        req.format,
                        &target,
                        Some(seg),
                        req.zero_based_time,
                    )?;
                    total_frames += art.frames;
                    artifacts.push(art);
                }
            }

            if artifacts.is_empty() {
                return Err(AppError::Message("所有有效分段内均无数据帧".into()));
            }

            let manifest_path = out_path.join("manifest.json");
            let manifest = json!({
                "schemaVersion": "1.0",
                "format": req.format,
                "zeroBasedTime": req.zero_based_time,
                "includeExcluded": req.include_excluded,
                "sampleRateHz": table.sample_rate_hz,
                "channels": table.channel_meta,
                "totalFrames": total_frames,
                "artifacts": artifacts,
            });
            fs::write(
                &manifest_path,
                serde_json::to_string_pretty(&manifest)
                    .map_err(|e| AppError::Message(format!("manifest 序列化失败: {e}")))?
                    .as_bytes(),
            )?;

            Ok(ExportResult {
                format: req.format,
                scope: req.scope,
                output_path: out_path.to_string_lossy().into_owned(),
                manifest_path: Some(manifest_path.to_string_lossy().into_owned()),
                total_frames,
                total_files: artifacts.len(),
                artifacts,
            })
        }
    }
}

fn load_source_table(
    req: &ExportRequest,
    agent_state: &AgentSharedState,
) -> Result<MaterializedTable, AppError> {
    match req.source.as_str() {
        "recording" => {
            let path_str = req
                .mcap_path
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| AppError::Message("缺少录包文件 mcapPath".into()))?;
            load_mcap_table(Path::new(path_str), req.channels.as_deref())
        }
        _ => {
            let (timestamps_ms, columns, channel_meta, sample_rate_hz) =
                agent_state.snapshot_for_export(req.channels.as_deref());
            let segments = agent_state.list_segments();
            Ok(MaterializedTable {
                timestamps_ms,
                columns,
                channel_meta,
                segments,
                sample_rate_hz,
            })
        }
    }
}

fn load_mcap_table(
    mcap_path: &Path,
    channels_opt: Option<&[usize]>,
) -> Result<MaterializedTable, AppError> {
    if !mcap_path.exists() {
        return Err(AppError::Message(format!(
            "找不到录包文件: {}",
            mcap_path.display()
        )));
    }
    let meta_manifest: Option<SessionManifest> = mcap_path
        .parent()
        .map(|p| p.join("meta.json"))
        .filter(|p| p.exists())
        .and_then(|p| fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str::<SessionManifest>(&raw).ok());

    let meta_channels = meta_manifest
        .as_ref()
        .map(|m| m.channels.clone())
        .unwrap_or_default();
    let mut segments = meta_manifest
        .as_ref()
        .map(|m| m.segments.clone())
        .unwrap_or_default();
    let sample_rate_hz = meta_manifest
        .as_ref()
        .map(|m| m.source.nominal_rate_hz)
        .unwrap_or(0.0);

    let bytes = fs::read(mcap_path)?;
    let stream = MessageStream::new(&bytes)
        .map_err(|e| AppError::Message(format!("MCAP 解析失败: {e}")))?;

    let mut timestamps_ms = Vec::new();
    let mut rows: Vec<Vec<f32>> = Vec::new();
    let mut max_ch = 0usize;
    let mut topic_segments = Vec::new();

    for msg_res in stream {
        let msg = msg_res.map_err(|e| AppError::Message(format!("MCAP 读取记录失败: {e}")))?;
        match msg.channel.topic.as_str() {
            "/seria/telemetry" => {
                if let Ok(val) = serde_json::from_slice::<Value>(&msg.data) {
                    let t_ms = val.get("t_ms").and_then(|v| v.as_f64()).unwrap_or(0.0);
                    if let Some(arr) = val.get("ch").and_then(|v| v.as_array()) {
                        let vals: Vec<f32> = arr
                            .iter()
                            .map(|x| {
                                let f = x.as_f64().unwrap_or(0.0) as f32;
                                if f.is_finite() { f } else { 0.0 }
                            })
                            .collect();
                        if vals.len() > max_ch {
                            max_ch = vals.len();
                        }
                        timestamps_ms.push(t_ms);
                        rows.push(vals);
                    }
                }
            }
            "/seria/segments" => {
                if let Ok(val) = serde_json::from_slice::<Value>(&msg.data) {
                    if let Some(segs_val) = val.get("segments") {
                        if let Ok(parsed) =
                            serde_json::from_value::<Vec<DataSegmentMeta>>(segs_val.clone())
                        {
                            topic_segments = parsed;
                        }
                    }
                }
            }
            _ => {}
        }
    }

    if segments.is_empty() && !topic_segments.is_empty() {
        segments = topic_segments;
    }

    let total_ch = max_ch.max(meta_channels.len()).max(1);
    let selected: Vec<usize> = match channels_opt {
        Some(list) if !list.is_empty() => list.iter().copied().filter(|&c| c < total_ch).collect(),
        _ => (0..total_ch).collect(),
    };

    let mut columns: Vec<Vec<f32>> = selected
        .iter()
        .map(|_| Vec::with_capacity(rows.len()))
        .collect();
    for r in &rows {
        for (ci, &ch_idx) in selected.iter().enumerate() {
            columns[ci].push(r.get(ch_idx).copied().unwrap_or(0.0));
        }
    }

    let channel_meta: Vec<ChannelMetaInfo> = selected
        .iter()
        .map(|&ch_idx| {
            meta_channels
                .iter()
                .find(|m| m.index == ch_idx)
                .cloned()
                .unwrap_or(ChannelMetaInfo {
                    index: ch_idx,
                    alias: String::new(),
                    unit: String::new(),
                })
        })
        .collect();

    Ok(MaterializedTable {
        timestamps_ms,
        columns,
        channel_meta,
        segments,
        sample_rate_hz,
    })
}

fn find_segment_for_t(t_ms: f64, segments: &[DataSegmentMeta]) -> Option<&DataSegmentMeta> {
    segments
        .iter()
        .rev()
        .find(|s| t_ms >= s.start_ms && s.end_ms.is_none_or(|e| t_ms <= e))
}

fn collect_filtered_rows(
    timestamps_ms: &[f64],
    segments: &[DataSegmentMeta],
    req: &ExportRequest,
    forced_segment_id: Option<u64>,
) -> Vec<usize> {
    let mut rows = Vec::new();
    for (i, &t) in timestamps_ms.iter().enumerate() {
        if let Some(lo) = req.range_start_ms {
            if t < lo {
                continue;
            }
        }
        if let Some(hi) = req.range_end_ms {
            if t > hi {
                continue;
            }
        }
        if let Some(target_id) = forced_segment_id {
            if let Some(seg) = segments.iter().find(|s| s.id == target_id) {
                if t < seg.start_ms || seg.end_ms.is_some_and(|e| t > e) {
                    continue;
                }
            } else {
                continue;
            }
        } else {
            let seg = find_segment_for_t(t, segments);
            if let Some(s) = seg {
                if s.excluded && !req.include_excluded {
                    continue;
                }
                if let Some(ref ids) = req.segment_ids {
                    if !ids.is_empty() && !ids.contains(&s.id) {
                        continue;
                    }
                }
            } else if let Some(ref ids) = req.segment_ids {
                if !ids.is_empty() {
                    continue;
                }
            }
        }
        rows.push(i);
    }
    rows
}

fn write_single_artifact(
    table: &MaterializedTable,
    segments: &[DataSegmentMeta],
    row_indices: &[usize],
    format: ExportFormat,
    target_path: &Path,
    single_seg: Option<&DataSegmentMeta>,
    zero_based_time: bool,
) -> Result<ExportArtifact, AppError> {
    if row_indices.is_empty() {
        return Err(AppError::Message("没有匹配的可导出采样点".into()));
    }
    let start_ms = table.timestamps_ms[row_indices[0]];
    let end_ms = table.timestamps_ms[*row_indices.last().unwrap()];
    let t0 = if zero_based_time { start_ms } else { 0.0 };

    match format {
        ExportFormat::Csv => {
            if let Some(parent) = target_path.parent().filter(|p| !p.as_os_str().is_empty()) {
                fs::create_dir_all(parent)?;
            }
            let file = File::create(target_path)?;
            let mut bw = BufWriter::new(file);
            write!(bw, "time_s,segment_id,segment_label")?;
            for cm in &table.channel_meta {
                let name = if cm.alias.trim().is_empty() {
                    format!("CH{}", cm.index)
                } else {
                    cm.alias.trim().to_string()
                };
                if cm.unit.trim().is_empty() {
                    write!(bw, ",{}", escape_csv(&name))?;
                } else {
                    write!(bw, ",{}", escape_csv(&format!("{name} ({})", cm.unit.trim())))?;
                }
            }
            writeln!(bw)?;

            for &idx in row_indices {
                let t_ms = table.timestamps_ms[idx];
                let seg = single_seg.or_else(|| find_segment_for_t(t_ms, segments));
                let seg_id = seg.map(|s| s.id).unwrap_or(0);
                let seg_label = seg.map(|s| s.label.as_str()).unwrap_or("");
                write!(
                    bw,
                    "{},{},{}",
                    (t_ms - t0) / 1000.0,
                    seg_id,
                    escape_csv(seg_label)
                )?;
                for col in &table.columns {
                    let v = col.get(idx).copied().unwrap_or(0.0);
                    write!(bw, ",{}", if v.is_finite() { v } else { 0.0 })?;
                }
                writeln!(bw)?;
            }
            bw.flush()?;
        }
        ExportFormat::Npy => {
            fs::create_dir_all(target_path)?;
            let n_rows = row_indices.len();
            let n_cols = table.columns.len();

            let ts_path = target_path.join("timestamps.npy");
            let mut ts_data = Vec::with_capacity(n_rows);
            let mut seg_ids_data = Vec::with_capacity(n_rows);
            for &idx in row_indices {
                let t_ms = table.timestamps_ms[idx];
                ts_data.push((t_ms - t0) / 1000.0);
                let seg = single_seg.or_else(|| find_segment_for_t(t_ms, segments));
                seg_ids_data.push(seg.map(|s| s.id as i64).unwrap_or(0));
            }
            write_npy_f64_1d(&ts_path, &ts_data)?;
            write_npy_i64_1d(&target_path.join("segment_ids.npy"), &seg_ids_data)?;

            let ch_path = target_path.join("channels.npy");
            write_npy_f32_2d(&ch_path, row_indices, &table.columns, n_cols)?;

            let meta_json = json!({
                "schemaVersion": "1.0",
                "format": "npy_bundle_v1",
                "frames": n_rows,
                "channelCount": n_cols,
                "sampleRateHz": table.sample_rate_hz,
                "zeroBasedTime": zero_based_time,
                "startMs": start_ms,
                "endMs": end_ms,
                "channels": table.channel_meta,
                "segments": single_seg.map(|s| vec![s.clone()]).unwrap_or_else(|| segments.to_vec()),
                "files": {
                    "timestamps": "timestamps.npy",
                    "channels": "channels.npy",
                    "segmentIds": "segment_ids.npy"
                }
            });
            fs::write(
                target_path.join("meta.json"),
                serde_json::to_string_pretty(&meta_json)
                    .map_err(|e| AppError::Message(format!("meta.json 序列化失败: {e}")))?
                    .as_bytes(),
            )?;
        }
        ExportFormat::Mcap => {
            if let Some(parent) = target_path.parent().filter(|p| !p.as_os_str().is_empty()) {
                fs::create_dir_all(parent)?;
            }
            let file = File::create(target_path)?;
            let mut writer = new_zstd_mcap_writer(BufWriter::new(file))?;
            let schema_json = build_telemetry_schema(&table.channel_meta);
            let schema_id = writer
                .add_schema("seria.TelemetryFrame", "jsonschema", schema_json.as_bytes())
                .map_err(|e| AppError::Message(format!("MCAP schema 失败: {e}")))?;
            let ch_id = writer
                .add_channel(schema_id, "/seria/telemetry", "json", &BTreeMap::new())
                .map_err(|e| AppError::Message(format!("MCAP channel 失败: {e}")))?;
            let seg_schema = r#"{"type":"object","properties":{"segments":{"type":"array"}},"required":["segments"]}"#;
            let seg_schema_id = writer
                .add_schema("seria.SegmentEvent", "jsonschema", seg_schema.as_bytes())
                .map_err(|e| AppError::Message(format!("MCAP segment schema 失败: {e}")))?;
            let seg_ch_id = writer
                .add_channel(seg_schema_id, "/seria/segments", "json", &BTreeMap::new())
                .map_err(|e| AppError::Message(format!("MCAP segment channel 失败: {e}")))?;

            let alias_keys = build_unique_alias_keys(&table.channel_meta);
            let base_unix_ns = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos().min(u64::MAX as u128) as u64)
                .unwrap_or(0);
            let mut last_ns = base_unix_ns;
            let mut row_vals = vec![0.0f32; table.columns.len()];

            for (seq, &idx) in row_indices.iter().enumerate() {
                let rel_t_ms = (table.timestamps_ms[idx] - t0).max(0.0);
                for (ci, col) in table.columns.iter().enumerate() {
                    row_vals[ci] = col.get(idx).copied().unwrap_or(0.0);
                }
                let log_ns = base_unix_ns
                    .saturating_add((rel_t_ms * 1_000_000.0).round() as u64)
                    .max(last_ns);
                last_ns = log_ns;
                let payload = encode_frame_json(rel_t_ms, seq as u32, &row_vals, &alias_keys);
                let header = MessageHeader {
                    channel_id: ch_id,
                    sequence: seq as u32,
                    log_time: log_ns,
                    publish_time: log_ns,
                };
                writer
                    .write_to_known_channel(&header, payload.as_bytes())
                    .map_err(|e| AppError::Message(format!("MCAP 写入帧失败: {e}")))?;
            }

            let export_segs: Vec<DataSegmentMeta> = single_seg
                .map(|s| {
                    let mut c = s.clone();
                    if zero_based_time {
                        c.end_ms = c.end_ms.map(|e| (e - t0).max(0.0));
                        c.start_ms = (c.start_ms - t0).max(0.0);
                    }
                    vec![c]
                })
                .unwrap_or_else(|| segments.to_vec());

            if !export_segs.is_empty() {
                let seg_payload = serde_json::to_string(&json!({ "t_ms": 0.0, "segments": export_segs }))
                    .unwrap_or_default();
                let header = MessageHeader {
                    channel_id: seg_ch_id,
                    sequence: 1,
                    log_time: last_ns,
                    publish_time: last_ns,
                };
                let _ = writer.write_to_known_channel(&header, seg_payload.as_bytes());
            }

            let mut md_fields = BTreeMap::new();
            md_fields.insert("schemaVersion".to_string(), "1.0".to_string());
            md_fields.insert(
                "channels".to_string(),
                serde_json::to_string(&table.channel_meta).unwrap_or_default(),
            );
            md_fields.insert(
                "segments".to_string(),
                serde_json::to_string(&export_segs).unwrap_or_default(),
            );
            writer
                .write_metadata(&Metadata {
                    name: "seria.session".to_string(),
                    metadata: md_fields,
                })
                .map_err(|e| AppError::Message(format!("MCAP 元数据失败: {e}")))?;
            writer
                .finish()
                .map_err(|e| AppError::Message(format!("MCAP 完成失败: {e}")))?;
        }
    }

    Ok(ExportArtifact {
        path: target_path.to_string_lossy().into_owned(),
        segment_id: single_seg.map(|s| s.id),
        segment_label: single_seg.map(|s| s.label.clone()),
        frames: row_indices.len() as u64,
        start_ms,
        end_ms,
    })
}

fn write_npy_header<W: Write>(w: &mut W, descr: &str, shape: &str) -> Result<(), AppError> {
    let mut dict = format!("{{'descr': '{descr}', 'fortran_order': False, 'shape': {shape}, }}");
    // Total header size (10-byte prefix + dict + padding + '\n') must be multiple of 64.
    let prefix = 10usize;
    let rem = (prefix + dict.len() + 1) % 64;
    if rem != 0 {
        for _ in 0..(64 - rem) {
            dict.push(' ');
        }
    }
    dict.push('\n');
    let header_len = u16::try_from(dict.len())
        .map_err(|_| AppError::Message("NPY header 长度溢出".into()))?;
    w.write_all(b"\x93NUMPY\x01\x00")?;
    w.write_all(&header_len.to_le_bytes())?;
    w.write_all(dict.as_bytes())?;
    Ok(())
}

fn write_npy_f64_1d(path: &Path, values: &[f64]) -> Result<(), AppError> {
    let file = File::create(path)?;
    let mut bw = BufWriter::new(file);
    write_npy_header(&mut bw, "<f8", &format!("({},)", values.len()))?;
    for &v in values {
        bw.write_all(&v.to_le_bytes())?;
    }
    bw.flush()?;
    Ok(())
}

fn write_npy_i64_1d(path: &Path, values: &[i64]) -> Result<(), AppError> {
    let file = File::create(path)?;
    let mut bw = BufWriter::new(file);
    write_npy_header(&mut bw, "<i8", &format!("({},)", values.len()))?;
    for &v in values {
        bw.write_all(&v.to_le_bytes())?;
    }
    bw.flush()?;
    Ok(())
}

fn write_npy_f32_2d(
    path: &Path,
    row_indices: &[usize],
    columns: &[Vec<f32>],
    n_cols: usize,
) -> Result<(), AppError> {
    let file = File::create(path)?;
    let mut bw = BufWriter::new(file);
    write_npy_header(&mut bw, "<f4", &format!("({}, {})", row_indices.len(), n_cols))?;
    for &r in row_indices {
        for col in columns.iter().take(n_cols) {
            let v = col.get(r).copied().unwrap_or(0.0);
            bw.write_all(&v.to_le_bytes())?;
        }
    }
    bw.flush()?;
    Ok(())
}

fn sanitize_filename(raw: &str) -> String {
    let mut out = String::new();
    for ch in raw.trim().chars() {
        if ch.is_alphanumeric() || ch == '_' || ch == '-' {
            out.push(ch);
        } else if (ch.is_whitespace() || ch == '.' || ch == '/' || ch == '\\' || ch == ':')
            && !out.ends_with('_')
            && !out.is_empty()
        {
            out.push('_');
        }
    }
    out.trim_matches('_').chars().take(48).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::state::ConnectionSnapshot;
    use crate::analytics::ControlMetrics;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let d = std::env::temp_dir().join(format!("seria_export_test_{name}_{nanos}"));
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn seed_state() -> AgentSharedState {
        let st = AgentSharedState::default();
        st.on_connect(ConnectionSnapshot {
            connected: true,
            source_kind: "mock".into(),
            endpoint: "MOCK://test".into(),
            protocol: "just_float".into(),
            sample_rate_hz: 100.0,
            ..Default::default()
        });
        let ts: Vec<f64> = (0..100).map(|i| i as f64 * 10.0).collect();
        let ch0: Vec<f32> = (0..100).map(|i| i as f32 * 0.5).collect();
        let ch1: Vec<f32> = (0..100).map(|i| -(i as f32)).collect();
        st.push_batch(&ts, &[ch0, ch1], 2, ControlMetrics::default(), 100.0, 0, 800.0);
        st.replace_segments(vec![
            DataSegmentMeta {
                id: 1,
                label: "Idle Warmup".into(),
                start_ms: 0.0,
                end_ms: Some(290.0),
                excluded: true,
                note: String::new(),
                source: "manual".into(),
                frame_count: None,
            },
            DataSegmentMeta {
                id: 2,
                label: "Kp=1.4 Step".into(),
                start_ms: 300.0,
                end_ms: Some(690.0),
                excluded: false,
                note: String::new(),
                source: "manual".into(),
                frame_count: None,
            },
            DataSegmentMeta {
                id: 3,
                label: "Kp=1.85 Step".into(),
                start_ms: 700.0,
                end_ms: None,
                excluded: false,
                note: String::new(),
                source: "button".into(),
                frame_count: None,
            },
        ]);
        st
    }

    #[test]
    fn exports_csv_with_segment_columns_and_skips_excluded() {
        let st = seed_state();
        let dir = temp_dir("csv_all");
        let out = dir.join("all.csv");
        let res = export_data_package(
            &ExportRequest {
                source: "buffer".into(),
                mcap_path: None,
                format: ExportFormat::Csv,
                scope: ExportScope::All,
                output_path: out.to_string_lossy().into_owned(),
                channels: Some(vec![0, 1]),
                segment_ids: None,
                range_start_ms: None,
                range_end_ms: None,
                include_excluded: false,
                zero_based_time: true,
                segments: None,
                channel_meta: None,
            },
            &st,
        )
        .unwrap();
        assert_eq!(res.total_frames, 70);
        let text = fs::read_to_string(&out).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 71);
        assert!(lines[0].starts_with("time_s,segment_id,segment_label,"));
        assert!(lines[1].starts_with("0,2,Kp=1.4 Step,"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn exports_split_dir_npy_with_valid_v1_header_and_zero_based_time() {
        let st = seed_state();
        let dir = temp_dir("split_npy");
        let res = export_data_package(
            &ExportRequest {
                source: "buffer".into(),
                mcap_path: None,
                format: ExportFormat::Npy,
                scope: ExportScope::SplitDir,
                output_path: dir.to_string_lossy().into_owned(),
                channels: Some(vec![0, 1]),
                segment_ids: None,
                range_start_ms: None,
                range_end_ms: None,
                include_excluded: false,
                zero_based_time: true,
                segments: None,
                channel_meta: None,
            },
            &st,
        )
        .unwrap();
        assert_eq!(res.total_files, 2);
        assert_eq!(res.total_frames, 70);
        assert!(res.manifest_path.is_some());

        let seg1_dir = Path::new(&res.artifacts[0].path);
        let ts_bytes = fs::read(seg1_dir.join("timestamps.npy")).unwrap();
        assert_eq!(&ts_bytes[..8], b"\x93NUMPY\x01\x00");
        let hlen = u16::from_le_bytes([ts_bytes[8], ts_bytes[9]]) as usize;
        assert_eq!((10 + hlen) % 64, 0);
        let data_off = 10 + hlen;
        let first_t = f64::from_le_bytes(ts_bytes[data_off..data_off + 8].try_into().unwrap());
        assert!((first_t - 0.0).abs() < 1e-9);
        assert_eq!(ts_bytes.len() - data_off, 40 * 8);

        let ch_bytes = fs::read(seg1_dir.join("channels.npy")).unwrap();
        let ch_hlen = u16::from_le_bytes([ch_bytes[8], ch_bytes[9]]) as usize;
        assert_eq!((10 + ch_hlen) % 64, 0);
        assert_eq!(ch_bytes.len() - (10 + ch_hlen), 40 * 2 * 4);
        let first_ch0 = f32::from_le_bytes(ch_bytes[10 + ch_hlen..14 + ch_hlen].try_into().unwrap());
        assert!((first_ch0 - 15.0).abs() < 1e-5);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn exports_mcap_slice_with_segments() {
        let st = seed_state();
        let dir = temp_dir("slice_mcap");
        let out = dir.join("seg2.mcap");
        let res = export_data_package(
            &ExportRequest {
                source: "buffer".into(),
                mcap_path: None,
                format: ExportFormat::Mcap,
                scope: ExportScope::Segment,
                output_path: out.to_string_lossy().into_owned(),
                channels: None,
                segment_ids: Some(vec![2]),
                range_start_ms: None,
                range_end_ms: None,
                include_excluded: false,
                zero_based_time: true,
                segments: None,
                channel_meta: None,
            },
            &st,
        )
        .unwrap();
        assert_eq!(res.total_frames, 40);
        let replay = super::super::load_replay_file(out.to_str().unwrap(), None).unwrap();
        assert_eq!(replay.total_frames, 40);
        assert_eq!(replay.segments.len(), 1);
        assert_eq!(replay.segments[0].label, "Kp=1.4 Step");
        let _ = fs::remove_dir_all(&dir);
    }
}
