import { useEffect, useState } from "react";
import { Download, FolderOutput, X } from "lucide-react";
import {
  exportDataPackage,
  isTauriRuntime,
  pickOpenDirectoryPath,
  pickSaveFilePath,
} from "../lib/ipc";
import { telemetryBus } from "../lib/telemetryBus";
import { useAppStore } from "../stores/useAppStore";
import type { ExportFormat, ExportScope } from "../types/telemetry";

export function ExportModal() {
  const open = useAppStore((s) => s.exportModalOpen);
  const preset = useAppStore((s) => s.exportPreset);
  const close = useAppStore((s) => s.closeExportModal);
  const segments = useAppStore((s) => s.segments);
  const lastRecording = useAppStore((s) => s.lastRecording);
  const replay = useAppStore((s) => s.replay);
  const channelCount = useAppStore((s) => s.channelCount);
  const channelAliases = useAppStore((s) => s.channelAliases);
  const channelUnits = useAppStore((s) => s.channelUnits);
  const derivedChannels = useAppStore((s) => s.derivedChannels);
  const saveExport = useAppStore((s) => s.saveExport);
  const pushToast = useAppStore((s) => s.pushToast);
  const pushLog = useAppStore((s) => s.pushLog);

  const [source, setSource] = useState<"buffer" | "recording">("buffer");
  const [format, setFormat] = useState<ExportFormat>("npy");
  const [scope, setScope] = useState<ExportScope>("split_dir");
  const [selectedSegId, setSelectedSegId] = useState<number>(0);
  const [zeroBasedTime, setZeroBasedTime] = useState(true);
  const [includeExcluded, setIncludeExcluded] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (lastRecording && !telemetryBus.hasData()) {
      setSource("recording");
    } else if (replay.active && replay.dataset?.format === "mcap") {
      setSource("recording");
    } else {
      setSource("buffer");
    }
    setScope(preset?.scope ?? (segments.length > 0 ? "split_dir" : "all"));
    if (preset?.segmentId) setSelectedSegId(preset.segmentId);
    else if (segments.length > 0) setSelectedSegId(segments[0].id);
  }, [open, preset, segments, lastRecording, replay]);

  if (!open) return null;

  const isDirOutput = scope === "split_dir" || format === "npy";
  const mcapSourcePath =
    replay.active && replay.dataset?.format === "mcap"
      ? replay.dataset.sourcePath
      : lastRecording?.mcapPath;

  const handleRunExport = async () => {
    setBusy(true);
    try {
      const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      if (!isTauriRuntime()) {
        // Browser fallback: single CSV download
        const chs = Array.from({ length: channelCount }, (_, i) => i);
        const csv = telemetryBus.exportCsv(chs, channelAliases, derivedChannels, channelUnits);
        await saveExport(`seria_export_${ts}.csv`, csv);
        close();
        return;
      }

      let targetPath: string | null = null;
      if (isDirOutput) {
        targetPath = await pickOpenDirectoryPath();
        if (targetPath && scope === "split_dir") {
          targetPath = `${targetPath}/seria_export_${ts}`;
        }
      } else {
        const ext = format === "mcap" ? "mcap" : "csv";
        targetPath = await pickSaveFilePath(`seria_export_${ts}.${ext}`, [
          { name: ext.toUpperCase(), extensions: [ext] },
        ]);
      }
      if (!targetPath) return;

      const res = await exportDataPackage({
        source,
        mcapPath: source === "recording" ? mcapSourcePath : undefined,
        format,
        scope,
        outputPath: targetPath,
        segmentIds: scope === "segment" && selectedSegId > 0 ? [selectedSegId] : undefined,
        rangeStartMs: preset?.rangeStartMs,
        rangeEndMs: preset?.rangeEndMs,
        includeExcluded,
        zeroBasedTime,
        segments,
      });

      pushLog(
        "OK",
        `Exported ${res.totalFrames} frames across ${res.totalFiles} file(s) -> ${res.outputPath}`
      );
      pushToast(
        "success",
        `导出完成（${res.totalFiles} 份 / ${res.totalFrames} 帧）`,
        res.outputPath
      );
      close();
    } catch (err) {
      pushLog("ERR", String(err));
      pushToast("error", "导出失败", String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={close}
    >
      <div
        className="w-full max-w-lg rounded-xl border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-[var(--shadow-popover)] p-4 space-y-4 text-xs"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2.5">
          <div className="flex items-center gap-2 font-semibold text-sm text-[var(--text-primary)]">
            <FolderOutput className="w-4 h-4 text-[var(--accent)]" />
            <span>高速数据导出</span>
          </div>
          <button
            type="button"
            onClick={close}
            className="p-1 rounded hover:bg-[var(--bg-elevated)] text-[var(--text-muted)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-3">
          <div className="space-y-1">
            <label className="text-[11px] text-[var(--text-muted)]">数据源</label>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={() => setSource("buffer")}
                className="px-2.5 py-2 rounded-md border text-left cursor-pointer transition"
                style={{
                  borderColor: source === "buffer" ? "var(--accent)" : "var(--border-subtle)",
                  backgroundColor: source === "buffer" ? "var(--accent-soft)" : "var(--bg-canvas)",
                }}
              >
                <div className="font-medium text-[var(--text-primary)]">当前后端全量缓冲</div>
                <div className="text-[10px] text-[var(--text-muted)]">含全部 64+8 通道与分段</div>
              </button>
              <button
                type="button"
                disabled={!mcapSourcePath}
                onClick={() => setSource("recording")}
                className="px-2.5 py-2 rounded-md border text-left cursor-pointer transition disabled:opacity-40"
                style={{
                  borderColor: source === "recording" ? "var(--accent)" : "var(--border-subtle)",
                  backgroundColor: source === "recording" ? "var(--accent-soft)" : "var(--bg-canvas)",
                }}
              >
                <div className="font-medium text-[var(--text-primary)]">完整 MCAP 会话</div>
                <div className="text-[10px] text-[var(--text-muted)] truncate">
                  {mcapSourcePath ? mcapSourcePath.split(/[/\\]/).pop() : "暂无录包或 MCAP 回放"}
                </div>
              </button>
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] text-[var(--text-muted)]">导出格式（Rust 原生写出）</label>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: "npy", title: "NumPy .npy 包", desc: "毫秒级 · Python 直读" },
                  { id: "csv", title: "无损 .csv", desc: "pandas / MATLAB / Excel" },
                  { id: "mcap", title: "标准 .mcap", desc: "Foxglove · Zstd 压缩" },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setFormat(f.id)}
                  className="px-2 py-2 rounded-md border text-left cursor-pointer transition"
                  style={{
                    borderColor: format === f.id ? "var(--accent)" : "var(--border-subtle)",
                    backgroundColor: format === f.id ? "var(--accent-soft)" : "var(--bg-canvas)",
                  }}
                >
                  <div className="font-medium text-[var(--text-primary)]">{f.title}</div>
                  <div className="text-[10px] text-[var(--text-muted)]">{f.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <label className="text-[11px] text-[var(--text-muted)]">分段导出范围</label>
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  { id: "split_dir", label: "按分段拆目录" },
                  { id: "all", label: "单文件（含段列）" },
                  { id: "segment", label: "仅导出指定段" },
                ] as const
              ).map((sc) => (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => setScope(sc.id)}
                  className="h-8 rounded-md border font-medium cursor-pointer transition"
                  style={{
                    borderColor: scope === sc.id ? "var(--accent)" : "var(--border-subtle)",
                    backgroundColor: scope === sc.id ? "var(--accent-soft)" : "var(--bg-canvas)",
                    color: scope === sc.id ? "var(--text-primary)" : "var(--text-secondary)",
                  }}
                >
                  {sc.label}
                </button>
              ))}
            </div>

            {scope === "segment" && segments.length > 0 && (
              <select
                value={selectedSegId}
                onChange={(e) => setSelectedSegId(Number(e.target.value))}
                className="mt-1.5 h-8 w-full px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs outline-none"
              >
                {segments.map((s) => (
                  <option key={s.id} value={s.id}>
                    #{s.id} · {s.label} ({(s.startMs / 1000).toFixed(2)}s)
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-1">
            <label className="inline-flex items-center gap-2 cursor-pointer text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={zeroBasedTime}
                onChange={(e) => setZeroBasedTime(e.target.checked)}
              />
              <span>每段时间戳独立从 0.0s 归零</span>
            </label>
            <label className="inline-flex items-center gap-2 cursor-pointer text-[var(--text-secondary)]">
              <input
                type="checkbox"
                checked={includeExcluded}
                onChange={(e) => setIncludeExcluded(e.target.checked)}
              />
              <span>包含已屏蔽（Excluded）分段</span>
            </label>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
          <button
            type="button"
            onClick={close}
            className="h-8 px-3 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleRunExport()}
            className="h-8 inline-flex items-center gap-1.5 px-4 rounded-md font-medium cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: "var(--primary)", color: "var(--primary-fg)" }}
          >
            <Download className="w-3.5 h-3.5" />
            <span>{busy ? "导出中..." : isDirOutput ? "选择目录并导出" : "选择文件并导出"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
