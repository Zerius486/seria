import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { AlertTriangle, Check, FolderOpen, ShieldAlert, X } from "lucide-react";
import { TopBar } from "./components/TopBar";
import { TabBar } from "./components/TabBar";
import { ReplayBar } from "./components/ReplayBar";
import { GridCanvas } from "./components/GridCanvas";
import { StatusBar } from "./components/StatusBar";
import { SettingsModal } from "./components/SettingsModal";
import { CommandPalette } from "./components/CommandPalette";
import { ExportModal } from "./components/ExportModal";
import { ConfigPreviewModal } from "./components/ConfigPreviewModal";
import { ToastHost } from "./components/ToastHost";
import { WindowResizeHandles } from "./components/WindowResizeHandles";
import { t } from "./lib/i18n";
import { getLaunchConfigPath, isTauriRuntime } from "./lib/ipc";
import { applyShowcaseScene, getShowcaseScene } from "./lib/demoShowcase";
import { useWindowFrame } from "./lib/useWindowFrame";
import { useAppStore } from "./stores/useAppStore";
import type { DataSegment, PendingAgentAction } from "./types/telemetry";

export function App() {
  const locale = useAppStore((s) => s.locale);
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
  const syncBackendSessionState = useAppStore((s) => s.syncBackendSessionState);
  const pendingAgentAction = useAppStore((s) => s.pendingAgentAction);
  const setPendingAgentAction = useAppStore((s) => s.setPendingAgentAction);
  const resolvePendingAgentAction = useAppStore(
    (s) => s.resolvePendingAgentAction
  );
  const applyAgentSliderVal = useAppStore((s) => s.applyAgentSliderVal);
  const pushLog = useAppStore((s) => s.pushLog);
  const handleAgentPolicyLocked = useAppStore((s) => s.handleAgentPolicyLocked);
  const openReplayPath = useAppStore((s) => s.openReplayPath);
  const openReplayCsvText = useAppStore((s) => s.openReplayCsvText);
  const importWorkspaceJson = useAppStore((s) => s.importWorkspaceJson);
  const loadConfigFileWithPreview = useAppStore((s) => s.loadConfigFileWithPreview);
  const openConfigPreview = useAppStore((s) => s.openConfigPreview);
  const reloadLastConfig = useAppStore((s) => s.reloadLastConfig);
  const replaceSegmentsFromBackend = useAppStore((s) => s.replaceSegmentsFromBackend);
  const splitSegmentNow = useAppStore((s) => s.splitSegmentNow);

  const [dragActive, setDragActive] = useState(false);
  const windowFrame = useWindowFrame();

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    void refreshPorts();
    void initAgentBridge();
    void syncBackendSessionState();
    if (!isTauriRuntime()) {
      const scene = getShowcaseScene();
      if (scene) {
        return applyShowcaseScene(scene);
      }
    } else {
      void getLaunchConfigPath()
        .then((p) => {
          if (p) void loadConfigFileWithPreview(p);
        })
        .catch(() => {});
    }
  }, [refreshPorts, initAgentBridge, syncBackendSessionState, loadConfigFileWithPreview]);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    const unlisteners: (() => void)[] = [];

    const register = async <T,>(
      event: string,
      handler: (payload: T) => void
    ) => {
      const unlisten = await listen<T>(event, (ev) => {
        if (active) handler(ev.payload);
      });
      if (!active) {
        unlisten();
        return false;
      }
      unlisteners.push(unlisten);
      return true;
    };

    const setupListeners = async () => {
      if (!(await register<PendingAgentAction>("agent-action-request", setPendingAgentAction))) return;
      if (!(await register<{ id: string; val: number }>("agent-slider-updated", (p) => applyAgentSliderVal(p.id, p.val)))) return;
      if (!(await register<{ level: string; message: string }>("agent-tx-log", (p) => pushLog(p.level, p.message)))) return;
      if (!(await register<{ segments: DataSegment[] }>("segments-updated", (p) => replaceSegmentsFromBackend(p.segments ?? [])))) return;
      if (!(await register<{ rawJson: string; path?: string | null }>("config-load-request", (p) => {
        if (p.rawJson) importWorkspaceJson(p.rawJson, p.path ?? null);
      }))) return;
      await register("agent-policy-locked", () => handleAgentPolicyLocked());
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
    replaceSegmentsFromBackend,
    importWorkspaceJson,
  ]);

  // Tauri native drag-and-drop for .mcap / .csv replay
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    let unlistenDrop: (() => void) | null = null;
    void getCurrentWebview()
      .onDragDropEvent((ev) => {
        if (!active) return;
        const p = ev.payload;
        if (p.type === "enter" || p.type === "over") {
          setDragActive(true);
        } else if (p.type === "leave") {
          setDragActive(false);
        } else if (p.type === "drop") {
          setDragActive(false);
          const first = p.paths[0];
          if (!first) return;
          const lower = first.toLowerCase();
          if (lower.endsWith(".mcap") || lower.endsWith(".csv")) {
            void openReplayPath(first);
          } else if (lower.endsWith(".json")) {
            void loadConfigFileWithPreview(first);
          }
        }
      })
      .then((fn) => {
        if (active) unlistenDrop = fn;
        else fn();
      })
      .catch(() => {});

    return () => {
      active = false;
      if (unlistenDrop) unlistenDrop();
    };
  }, [openReplayPath, loadConfigFileWithPreview]);

  // HTML5 drag-and-drop fallback (browser preview / .csv / .seria.json)
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes("Files")) {
        e.preventDefault();
        setDragActive(true);
      }
    };
    const onDragLeave = (e: DragEvent) => {
      if (e.clientX <= 0 || e.clientY <= 0) {
        setDragActive(false);
      }
    };
    const onDrop = (e: DragEvent) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      setDragActive(false);
      const file = e.dataTransfer.files[0];
      const lower = file.name.toLowerCase();
      if (lower.endsWith(".csv")) {
        const reader = new FileReader();
        reader.onload = () => {
          void openReplayCsvText(String(reader.result ?? ""), file.name);
        };
        reader.readAsText(file);
      } else if (lower.endsWith(".json")) {
        const reader = new FileReader();
        reader.onload = () => {
          openConfigPreview(String(reader.result ?? ""), file.name);
        };
        reader.readAsText(file);
      }
    };
    window.addEventListener("dragover", onDragOver);
    window.addEventListener("dragleave", onDragLeave);
    window.addEventListener("drop", onDrop);
    return () => {
      window.removeEventListener("dragover", onDragOver);
      window.removeEventListener("dragleave", onDragLeave);
      window.removeEventListener("drop", onDrop);
    };
  }, [openReplayCsvText, openConfigPreview]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!import.meta.env.DEV) {
        const lower = e.key.toLowerCase();
        const isReload =
          e.key === "F5" ||
          ((e.ctrlKey || e.metaKey) && e.shiftKey && lower === "r");
        const isPrint = (e.ctrlKey || e.metaKey) && lower === "p";
        if (isReload || isPrint || e.key === "F7") {
          e.preventDefault();
          return;
        }
      }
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
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === "l") {
        e.preventDefault();
        void reloadLastConfig();
        return;
      }
      if (
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey &&
        e.key.toLowerCase() === "s" &&
        !paletteOpen &&
        !inInput
      ) {
        e.preventDefault();
        splitSegmentNow();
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
    const onContextMenu = (e: MouseEvent) => {
      if (import.meta.env.DEV) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag !== "input" && tag !== "textarea" && !target?.isContentEditable) {
        e.preventDefault();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("contextmenu", onContextMenu);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("contextmenu", onContextMenu);
    };
  }, [
    paletteOpen,
    setPaletteOpen,
    togglePause,
    connected,
    recording,
    toggleRecording,
    addMarker,
    reloadLastConfig,
    splitSegmentNow,
  ]);

  return (
    <div
      className={`h-screen w-screen flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)] relative ${
        windowFrame.isTauri && !windowFrame.isMaximized
          ? "border border-[var(--border-strong)]"
          : ""
      }`}
    >
      <WindowResizeHandles
        isTauri={windowFrame.isTauri}
        isMaximized={windowFrame.isMaximized}
        onResizeStart={windowFrame.startResizeDragging}
      />
      <TopBar windowFrame={windowFrame} />
      <TabBar />
      <ReplayBar />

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
      <ExportModal />
      <ConfigPreviewModal />
      <ToastHost />

      {dragActive && (
        <div className="absolute inset-0 z-50 bg-[var(--bg-canvas)]/80 backdrop-blur-[2px] flex items-center justify-center pointer-events-none">
          <div className="px-6 py-4 rounded-xl border-2 border-dashed border-[var(--accent)] bg-[var(--bg-card)] shadow-[var(--shadow-popover)] flex items-center gap-3 text-sm font-medium text-[var(--text-primary)]">
            <FolderOpen className="w-5 h-5 text-[var(--accent)]" />
            <span>{t(locale, "replay.dropHint")}</span>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
