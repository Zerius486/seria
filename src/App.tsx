import { useEffect } from "react";
import { listen } from "@tauri-apps/api/event";
import { AlertTriangle, Check, ShieldAlert, X } from "lucide-react";
import { TopBar } from "./components/TopBar";
import { GridCanvas } from "./components/GridCanvas";
import { StatusBar } from "./components/StatusBar";
import { SettingsModal } from "./components/SettingsModal";
import { CommandPalette } from "./components/CommandPalette";
import { isTauriRuntime } from "./lib/ipc";
import { useAppStore } from "./stores/useAppStore";
import type { PendingAgentAction } from "./types/telemetry";

export function App() {
  const refreshPorts = useAppStore((s) => s.refreshPorts);
  const errorMessage = useAppStore((s) => s.errorMessage);
  const clearError = useAppStore((s) => s.clearError);
  const theme = useAppStore((s) => s.theme);
  const paletteOpen = useAppStore((s) => s.paletteOpen);
  const setPaletteOpen = useAppStore((s) => s.setPaletteOpen);
  const togglePause = useAppStore((s) => s.togglePause);
  const connected = useAppStore((s) => s.connected);
  const recording = useAppStore((s) => s.recording);
  const toggleRecording = useAppStore((s) => s.toggleRecording);
  const addMarker = useAppStore((s) => s.addMarker);

  const initAgentBridge = useAppStore((s) => s.initAgentBridge);
  const pendingAgentAction = useAppStore((s) => s.pendingAgentAction);
  const setPendingAgentAction = useAppStore((s) => s.setPendingAgentAction);
  const resolvePendingAgentAction = useAppStore(
    (s) => s.resolvePendingAgentAction
  );
  const applyAgentSliderVal = useAppStore((s) => s.applyAgentSliderVal);
  const pushLog = useAppStore((s) => s.pushLog);
  const handleAgentPolicyLocked = useAppStore((s) => s.handleAgentPolicyLocked);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    void refreshPorts();
    void initAgentBridge();
  }, [refreshPorts, initAgentBridge]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const unlisteners: (() => void)[] = [];

    const setupListeners = async () => {
      const u1 = await listen<PendingAgentAction>(
        "agent-action-request",
        (ev) => {
          if (active) setPendingAgentAction(ev.payload);
        }
      );
      const u2 = await listen<{ id: string; val: number }>(
        "agent-slider-updated",
        (ev) => {
          if (active) applyAgentSliderVal(ev.payload.id, ev.payload.val);
        }
      );
      const u3 = await listen<{ level: string; message: string }>(
        "agent-tx-log",
        (ev) => {
          if (active) pushLog(ev.payload.level, ev.payload.message);
        }
      );
      const u4 = await listen("agent-policy-locked", () => {
        if (active) handleAgentPolicyLocked();
      });
      unlisteners.push(u1, u2, u3, u4);
    };
    void setupListeners();

    return () => {
      active = false;
      for (const u of unlisteners) u();
    };
  }, [
    setPendingAgentAction,
    applyAgentSliderVal,
    pushLog,
    handleAgentPolicyLocked,
  ]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(!paletteOpen);
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r") {
        e.preventDefault();
        if (connected || recording) {
          void toggleRecording();
        }
        return;
      }
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      const inInput = tag === "input" || tag === "textarea" || tag === "select";
      if (e.code === "Space" && !paletteOpen && !inInput) {
        e.preventDefault();
        togglePause();
        return;
      }
      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.key.toLowerCase() === "m" &&
        !paletteOpen &&
        !inInput &&
        recording
      ) {
        e.preventDefault();
        void addMarker("marker", "");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    paletteOpen,
    setPaletteOpen,
    togglePause,
    connected,
    recording,
    toggleRecording,
    addMarker,
  ]);

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <TopBar />

      {pendingAgentAction && (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--warning)]/45 bg-[var(--warning-soft)] text-xs shrink-0">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <ShieldAlert className="w-4 h-4 text-[var(--warning)] shrink-0" />
            <span className="font-semibold text-[var(--text-primary)]">
              [AGENT 请求下发]
            </span>
            <span className="font-num text-[var(--text-primary)]">
              {pendingAgentAction.kind === "slider"
                ? `${pendingAgentAction.targetName}: ${pendingAgentAction.currentVal} → ${pendingAgentAction.requestedVal}`
                : pendingAgentAction.targetName}
            </span>
            <code className="px-1.5 py-0.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-subtle)] font-terminal text-[11px] text-[var(--text-secondary)]">
              {pendingAgentAction.previewPayload}
            </code>
            <span className="text-[11px] text-[var(--text-muted)] truncate">
              原因: {pendingAgentAction.reason}
            </span>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => void resolvePendingAgentAction(true)}
              className="h-6 inline-flex items-center gap-1 px-2.5 rounded text-[11px] font-medium cursor-pointer"
              style={{
                backgroundColor: "var(--primary)",
                color: "var(--primary-fg)",
              }}
            >
              <Check className="w-3 h-3" />
              <span>允许发送</span>
            </button>
            <button
              type="button"
              onClick={() => void resolvePendingAgentAction(false)}
              className="h-6 inline-flex items-center gap-1 px-2 rounded border border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[11px] text-[var(--text-primary)] cursor-pointer"
            >
              <X className="w-3 h-3" />
              <span>拒绝</span>
            </button>
          </div>
        </div>
      )}

      {errorMessage && (
        <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--danger)]/40 bg-[var(--danger)]/10 text-xs shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="w-4 h-4 text-[var(--danger)] shrink-0" />
            <span className="truncate font-num">{errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={clearError}
            className="p-0.5 rounded hover:bg-[var(--bg-elevated)] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      <GridCanvas />
      <StatusBar />
      <SettingsModal />
      <CommandPalette />
    </div>
  );
}

export default App;
