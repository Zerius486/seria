import { useEffect, useRef } from "react";
import { Flag, Pause, Play, X } from "lucide-react";
import { t } from "../lib/i18n";
import { useAppStore } from "../stores/useAppStore";

const SPEEDS = [0.25, 0.5, 1, 2, 4] as const;

function formatMs(ms: number): string {
  const totalSec = Math.max(0, ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = Math.floor(totalSec % 60);
  const tenths = Math.floor((totalSec * 10) % 10);
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${tenths}`;
}

export function ReplayBar() {
  const locale = useAppStore((s) => s.locale);
  const replay = useAppStore((s) => s.replay);
  const setReplayPlaying = useAppStore((s) => s.setReplayPlaying);
  const setReplaySpeed = useAppStore((s) => s.setReplaySpeed);
  const seekReplay = useAppStore((s) => s.seekReplay);
  const exitReplay = useAppStore((s) => s.exitReplay);

  const lastTickRef = useRef<number | null>(null);

  useEffect(() => {
    if (!replay.active || !replay.playing || !replay.dataset) {
      lastTickRef.current = null;
      return;
    }

    let raf = 0;
    const step = (now: number) => {
      const state = useAppStore.getState().replay;
      if (!state.active || !state.playing || !state.dataset) return;
      if (lastTickRef.current === null) {
        lastTickRef.current = now;
      } else {
        const dt = Math.min(100, now - lastTickRef.current);
        lastTickRef.current = now;
        const nextMs = state.cursorMs + dt * state.speed;
        if (nextMs >= state.durationMs) {
          seekReplay(state.durationMs);
          setReplayPlaying(false);
          return;
        }
        seekReplay(nextMs);
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [replay.active, replay.playing, replay.dataset, seekReplay, setReplayPlaying]);

  if (!replay.active || !replay.dataset) return null;

  const fileName =
    replay.dataset.sourcePath.split(/[/\\]/).pop() ?? replay.dataset.sourcePath;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--accent)]/35 bg-[var(--accent-soft)] text-xs shrink-0 z-20">
      <div className="flex items-center gap-2 min-w-0">
        <span className="px-1.5 py-0.5 rounded bg-[var(--accent)] text-[var(--accent-fg)] text-[10px] font-semibold font-num shrink-0">
          {t(locale, "replay.badge")} · {replay.dataset.format.toUpperCase()}
        </span>
        <span className="font-medium text-[var(--text-primary)] truncate max-w-[200px]">
          {fileName}
        </span>
        {replay.dataset.downsampled && (
          <span className="px-1.5 py-0.5 rounded border border-[var(--warning)]/50 bg-[var(--warning-soft)] text-[10px] text-[var(--warning)] shrink-0">
            {t(locale, "replay.downsampled")}
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 flex-1 min-w-[220px] max-w-[540px]">
        <button
          type="button"
          onClick={() => setReplayPlaying(!replay.playing)}
          className="h-6 w-6 flex items-center justify-center rounded border border-[var(--border-strong)] bg-[var(--bg-card)] text-[var(--text-primary)] cursor-pointer shrink-0"
        >
          {replay.playing ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
        </button>

        <span className="text-[11px] font-num text-[var(--text-secondary)] shrink-0">
          {formatMs(replay.cursorMs)}
        </span>

        <input
          type="range"
          min={0}
          max={Math.max(1, replay.durationMs)}
          step={Math.max(1, replay.durationMs / 1000)}
          value={replay.cursorMs}
          onChange={(e) => seekReplay(Number(e.target.value))}
          className="flex-1 accent-[var(--accent)] cursor-pointer"
        />

        <span className="text-[11px] font-num text-[var(--text-muted)] shrink-0">
          {formatMs(replay.durationMs)}
        </span>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        {replay.dataset.markers.length > 0 && (
          <div className="hidden lg:flex items-center gap-1">
            {replay.dataset.markers.slice(0, 4).map((m, i) => (
              <button
                key={`${m.tMs}-${i}`}
                type="button"
                onClick={() => seekReplay(m.tMs)}
                title={`${m.label} @ ${(m.tMs / 1000).toFixed(2)}s`}
                className="h-5 inline-flex items-center gap-1 px-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[10px] font-num text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Flag className="w-2.5 h-2.5 text-[var(--accent)]" />
                <span className="truncate max-w-[64px]">{m.label}</span>
              </button>
            ))}
          </div>
        )}

        <div className="inline-flex rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] p-0.5 text-[10px] font-num">
          {SPEEDS.map((sp) => (
            <button
              key={sp}
              type="button"
              onClick={() => setReplaySpeed(sp)}
              className="px-1.5 py-0.5 rounded cursor-pointer"
              style={{
                backgroundColor: replay.speed === sp ? "var(--bg-elevated)" : "transparent",
                color: replay.speed === sp ? "var(--text-primary)" : "var(--text-muted)",
              }}
            >
              {sp}x
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={exitReplay}
          className="h-6 inline-flex items-center gap-1 px-2 rounded border border-[var(--border-strong)] bg-[var(--bg-card)] text-[11px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer"
        >
          <X className="w-3 h-3" />
          <span>{t(locale, "replay.exit")}</span>
        </button>
      </div>
    </div>
  );
}
