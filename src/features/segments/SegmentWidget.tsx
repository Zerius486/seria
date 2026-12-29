import { useState } from "react";
import {
  Crosshair,
  Download,
  Eye,
  EyeOff,
  Merge,
  Scissors,
  Square,
  Trash2,
} from "lucide-react";
import { useAppStore } from "../../stores/useAppStore";

function fmtSec(ms: number): string {
  return `${(ms / 1000).toFixed(2)}s`;
}

export function SegmentWidget() {
  const segments = useAppStore((s) => s.segments);
  const segmentMode = useAppStore((s) => s.segmentMode);
  const setSegmentMode = useAppStore((s) => s.setSegmentMode);
  const splitSegmentNow = useAppStore((s) => s.splitSegmentNow);
  const startGatedSegment = useAppStore((s) => s.startGatedSegment);
  const endActiveSegment = useAppStore((s) => s.endActiveSegment);
  const updateSegment = useAppStore((s) => s.updateSegment);
  const deleteSegment = useAppStore((s) => s.deleteSegment);
  const mergeWithNextSegment = useAppStore((s) => s.mergeWithNextSegment);
  const clearSegments = useAppStore((s) => s.clearSegments);
  const focusSegment = useAppStore((s) => s.focusSegment);
  const openExportModal = useAppStore((s) => s.openExportModal);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [draftLabel, setDraftLabel] = useState("");
  const [nextLabel, setNextLabel] = useState("");

  const activeSeg = segments.find((s) => s.endMs === null);
  const keptCount = segments.filter((s) => !s.excluded).length;

  const handlePrimaryAction = () => {
    if (segmentMode === "continuous") {
      splitSegmentNow(nextLabel.trim() || undefined);
      setNextLabel("");
    } else if (activeSeg) {
      endActiveSegment();
    } else {
      startGatedSegment(nextLabel.trim() || undefined);
      setNextLabel("");
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0 gap-2 text-xs">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-1.5 pb-1.5 border-b border-[var(--border-subtle)] shrink-0">
        <div className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[10.5px]">
          <button
            type="button"
            onClick={() => setSegmentMode("continuous")}
            className="px-2 py-0.5 rounded-[4px] font-medium cursor-pointer transition"
            style={{
              backgroundColor: segmentMode === "continuous" ? "var(--bg-elevated)" : "transparent",
              color: segmentMode === "continuous" ? "var(--text-primary)" : "var(--text-muted)",
            }}
          >
            连续切分
          </button>
          <button
            type="button"
            onClick={() => setSegmentMode("gated")}
            className="px-2 py-0.5 rounded-[4px] font-medium cursor-pointer transition"
            style={{
              backgroundColor: segmentMode === "gated" ? "var(--bg-elevated)" : "transparent",
              color: segmentMode === "gated" ? "var(--text-primary)" : "var(--text-muted)",
            }}
          >
            门控起止
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => openExportModal({ scope: segments.length > 0 ? "split_dir" : "all" })}
            className="h-6 inline-flex items-center gap-1 px-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[10.5px] font-medium text-[var(--text-primary)] cursor-pointer"
          >
            <Download className="w-3 h-3" />
            <span>导出{keptCount > 0 ? ` (${keptCount})` : ""}</span>
          </button>
          {segments.length > 0 && (
            <button
              type="button"
              onClick={clearSegments}
              title="清空所有分段标记（不删除波形）"
              className="h-6 w-6 flex items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--danger)]/50 text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      {/* Action Row */}
      <div className="flex items-center gap-1.5 shrink-0">
        <input
          type="text"
          value={nextLabel}
          onChange={(e) => setNextLabel(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") handlePrimaryAction();
          }}
          placeholder="可选段名，如 Kp=1.85 阶跃"
          className="flex-1 min-w-0 h-7 px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] outline-none focus:border-[var(--accent)]"
        />
        <button
          type="button"
          onClick={handlePrimaryAction}
          title="快捷键: S"
          className="h-7 inline-flex items-center gap-1 px-2.5 rounded-md text-[11px] font-medium cursor-pointer shrink-0 transition"
          style={{
            backgroundColor:
              segmentMode === "gated" && activeSeg ? "var(--danger)" : "var(--primary)",
            color: segmentMode === "gated" && activeSeg ? "#ffffff" : "var(--primary-fg)",
          }}
        >
          {segmentMode === "gated" && activeSeg ? (
            <>
              <Square className="w-3 h-3" />
              <span>结束段</span>
            </>
          ) : (
            <>
              <Scissors className="w-3 h-3" />
              <span>{segmentMode === "continuous" ? "切分 (S)" : "开始段"}</span>
            </>
          )}
        </button>
      </div>

      {/* Segment List */}
      <div className="flex-1 min-h-0 overflow-y-auto space-y-1 pr-0.5">
        {segments.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-center text-[var(--text-muted)] p-3 gap-1">
            <span className="text-[11px] font-medium text-[var(--text-secondary)]">
              暂无数据分段
            </span>
            <span className="text-[10.5px]">
              按 <kbd className="px-1 rounded border border-[var(--border-strong)] bg-[var(--bg-elevated)] font-num">S</kbd> 或点击「切分」，将长波形切为独立试验段后再按段导出分析
            </span>
          </div>
        ) : (
          segments.map((seg, idx) => {
            const isOpen = seg.endMs === null;
            const durText =
              seg.endMs !== null ? fmtSec(Math.max(0, seg.endMs - seg.startMs)) : "进行中";
            return (
              <div
                key={seg.id}
                className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-md border transition"
                style={{
                  borderColor: isOpen
                    ? "var(--accent)"
                    : seg.excluded
                    ? "var(--border-subtle)"
                    : "var(--border-strong)",
                  backgroundColor: seg.excluded ? "transparent" : "var(--bg-canvas)",
                  opacity: seg.excluded ? 0.52 : 1,
                }}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="px-1 py-0.2 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[9.5px] font-num text-[var(--text-secondary)] shrink-0">
                      #{seg.id}
                    </span>
                    {editingId === seg.id ? (
                      <input
                        type="text"
                        autoFocus
                        value={draftLabel}
                        onChange={(e) => setDraftLabel(e.target.value)}
                        onBlur={() => {
                          if (draftLabel.trim()) updateSegment(seg.id, { label: draftLabel.trim() });
                          setEditingId(null);
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            if (draftLabel.trim()) updateSegment(seg.id, { label: draftLabel.trim() });
                            setEditingId(null);
                          } else if (e.key === "Escape") {
                            setEditingId(null);
                          }
                        }}
                        className="flex-1 min-w-0 px-1 py-0.2 rounded border border-[var(--accent)] bg-[var(--bg-card)] text-[11px] outline-none"
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => focusSegment(seg.id)}
                        onDoubleClick={() => {
                          setEditingId(seg.id);
                          setDraftLabel(seg.label);
                        }}
                        title="单击在示波器聚焦 · 双击重命名"
                        className="truncate text-[11px] font-medium text-left text-[var(--text-primary)] cursor-pointer hover:underline"
                      >
                        {seg.label}
                      </button>
                    )}
                    {seg.source !== "manual" && (
                      <span className="px-1 rounded text-[9px] font-num uppercase bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
                        {seg.source}
                      </span>
                    )}
                  </div>
                  <div className="text-[10px] font-num text-[var(--text-muted)] mt-0.5 flex items-center gap-1.5">
                    <span>
                      {fmtSec(seg.startMs)} → {seg.endMs !== null ? fmtSec(seg.endMs) : "NOW"}
                    </span>
                    <span>·</span>
                    <span className={isOpen ? "text-[var(--accent)] font-medium" : ""}>
                      {durText}
                    </span>
                    {seg.excluded && <span className="text-[var(--warning)]">已屏蔽</span>}
                  </div>
                </div>

                <div className="flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => focusSegment(seg.id)}
                    title="在示波器聚焦此段"
                    className="p-1 rounded hover:bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                  >
                    <Crosshair className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => updateSegment(seg.id, { excluded: !seg.excluded })}
                    title={seg.excluded ? "恢复纳入导出" : "屏蔽此段（导出时跳过）"}
                    className="p-1 rounded hover:bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--warning)] cursor-pointer"
                  >
                    {seg.excluded ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                  </button>
                  {idx < segments.length - 1 && (
                    <button
                      type="button"
                      onClick={() => mergeWithNextSegment(seg.id)}
                      title="与下一段合并"
                      className="p-1 rounded hover:bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                    >
                      <Merge className="w-3 h-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openExportModal({ scope: "segment", segmentId: seg.id })}
                    title="单独导出此段"
                    className="p-1 rounded hover:bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--accent)] cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteSegment(seg.id)}
                    title="删除分段标记"
                    className="p-1 rounded hover:bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
