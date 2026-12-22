import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { useAppStore } from "../stores/useAppStore";

export function ToastHost() {
  const toasts = useAppStore((s) => s.toasts);
  const dismissToast = useAppStore((s) => s.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div className="fixed right-3 bottom-9 z-[60] flex flex-col gap-2 max-w-sm pointer-events-none">
      {toasts.map((t) => {
        const Icon =
          t.level === "success"
            ? CheckCircle2
            : t.level === "error"
            ? AlertCircle
            : Info;
        const accent =
          t.level === "success"
            ? "var(--success)"
            : t.level === "error"
            ? "var(--danger)"
            : "var(--accent)";
        return (
          <div
            key={t.id}
            className="pointer-events-auto flex items-start gap-2.5 px-3 py-2 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-elevated)]/95 backdrop-blur shadow-[var(--shadow-popover)] text-xs"
          >
            <Icon className="w-4 h-4 shrink-0 mt-0.5" style={{ color: accent }} />
            <div className="min-w-0 flex-1">
              <div className="font-medium text-[var(--text-primary)]">{t.title}</div>
              {t.detail && (
                <div className="text-[11px] font-terminal text-[var(--text-muted)] break-all mt-0.5">
                  {t.detail}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => dismissToast(t.id)}
              className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
              aria-label="关闭通知"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
