import { useMemo, useState } from "react";
import { AlertTriangle, CheckCircle2, Eye, X } from "lucide-react";
import { previewConfigLayoutLocal } from "../lib/layoutPreviewLocal";
import { useAppStore } from "../stores/useAppStore";

export function ConfigPreviewModal() {
  const preview = useAppStore((s) => s.configPreview);
  const close = useAppStore((s) => s.closeConfigPreview);
  const importWorkspaceJson = useAppStore((s) => s.importWorkspaceJson);

  const [selectedTab, setSelectedTab] = useState<string | undefined>(undefined);

  const result = useMemo(() => {
    if (!preview) return null;
    try {
      return previewConfigLayoutLocal(preview.rawJson, 1440, 900, selectedTab);
    } catch {
      return null;
    }
  }, [preview, selectedTab]);

  if (!preview) return null;

  const scale = result ? Math.min(1, 720 / result.canvasWidthPx) : 0.5;
  const svgH = result
    ? Math.max(result.canvasHeightPx, result.contentHeightPx) * scale
    : 320;
  const foldY = result ? result.canvasHeightPx * scale : 320;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[1px] flex items-center justify-center p-4"
      onClick={close}
    >
      <div
        className="w-full max-w-4xl rounded-xl border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-[var(--shadow-popover)] p-4 space-y-3 text-xs max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2 shrink-0">
          <div className="flex items-center gap-2 font-semibold text-sm text-[var(--text-primary)]">
            <Eye className="w-4 h-4 text-[var(--accent)]" />
            <span>配置导入排布预览</span>
            {preview.path && (
              <span className="text-[11px] font-normal text-[var(--text-muted)] truncate max-w-xs">
                {preview.path.split(/[/\\]/).pop()}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={close}
            className="p-1 rounded hover:bg-[var(--bg-elevated)] text-[var(--text-muted)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {result ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-1.5">
                {result.availableTabs.map((tid) => (
                  <button
                    key={tid}
                    type="button"
                    onClick={() => setSelectedTab(tid)}
                    className="px-2 py-0.5 rounded border text-[11px] font-num cursor-pointer"
                    style={{
                      borderColor:
                        result.tabId === tid ? "var(--accent)" : "var(--border-subtle)",
                      backgroundColor:
                        result.tabId === tid ? "var(--accent-soft)" : "var(--bg-canvas)",
                    }}
                  >
                    {tid}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-2 font-num text-[11px]">
                <span className="text-[var(--text-muted)]">
                  {result.totalRows} rows · fill {result.canvasFillPct}%
                </span>
                {result.fitsSingleScreen ? (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--success-soft)] text-[var(--success)] font-medium">
                    <CheckCircle2 className="w-3 h-3" />
                    单屏适配
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--danger-soft)] text-[var(--danger)] font-medium">
                    <AlertTriangle className="w-3 h-3" />
                    溢出 +{result.overflowPx}px
                  </span>
                )}
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 flex justify-center">
              <div
                className="relative shrink-0 rounded border border-[var(--border-strong)] bg-[var(--bg-sidebar)]/40"
                style={{
                  width: Math.round(result.canvasWidthPx * scale),
                  height: Math.round(svgH),
                }}
              >
                {result.widgets.map((w) => (
                  <div
                    key={w.id}
                    className="absolute rounded-md border px-2 py-1 overflow-hidden flex flex-col justify-between"
                    style={{
                      left: w.bboxPx.x * scale,
                      top: w.bboxPx.y * scale,
                      width: Math.max(24, w.bboxPx.width * scale),
                      height: Math.max(20, w.bboxPx.height * scale),
                      borderColor: w.hasIssue ? "var(--danger)" : "var(--border-strong)",
                      backgroundColor: w.hasIssue ? "var(--danger-soft)" : "var(--bg-card)",
                    }}
                  >
                    <div className="flex items-center justify-between gap-1 text-[10px]">
                      <span className="font-semibold text-[var(--text-primary)] truncate">
                        {w.title}
                      </span>
                      <span className="font-num text-[var(--text-muted)] shrink-0">
                        {w.w}×{w.h}
                      </span>
                    </div>
                    {w.details[0] && (
                      <div className="text-[9.5px] text-[var(--text-muted)] truncate">
                        {w.details[0]}
                      </div>
                    )}
                  </div>
                ))}

                <div
                  className="absolute left-0 right-0 border-t-2 border-dashed border-[var(--danger)] pointer-events-none"
                  style={{ top: foldY }}
                >
                  <span className="text-[9px] font-num font-semibold text-[var(--danger)] bg-[var(--bg-canvas)] px-1">
                    1440×900 首屏底线
                  </span>
                </div>
              </div>
            </div>

            {result.issues.length > 0 && (
              <div className="max-h-24 overflow-y-auto rounded-md border border-[var(--warning)]/40 bg-[var(--warning-soft)] p-2 space-y-1 shrink-0">
                {result.issues.map((iss, idx) => (
                  <div key={idx} className="text-[11px] flex items-center gap-1.5">
                    <AlertTriangle className="w-3 h-3 text-[var(--warning)] shrink-0" />
                    <span className="text-[var(--text-primary)]">{iss.message}</span>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : (
          <div className="p-6 text-center text-[var(--danger)]">
            JSON 格式无效，无法生成排布预览。
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)] shrink-0">
          <button
            type="button"
            onClick={close}
            className="h-8 px-3 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] cursor-pointer"
          >
            取消
          </button>
          <button
            type="button"
            disabled={!result}
            onClick={() => {
              importWorkspaceJson(preview.rawJson, preview.path);
              close();
            }}
            className="h-8 px-4 rounded-md font-medium cursor-pointer disabled:opacity-50"
            style={{ backgroundColor: "var(--primary)", color: "var(--primary-fg)" }}
          >
            应用此配置
          </button>
        </div>
      </div>
    </div>
  );
}
