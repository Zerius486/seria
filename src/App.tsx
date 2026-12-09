import { useEffect } from "react";
import { AlertTriangle, X } from "lucide-react";
import { TopBar } from "./components/TopBar";
import { GridCanvas } from "./components/GridCanvas";
import { StatusBar } from "./components/StatusBar";
import { SettingsModal } from "./components/SettingsModal";
import { CommandPalette } from "./components/CommandPalette";
import { useAppStore } from "./stores/useAppStore";

export function App() {
  const refreshPorts = useAppStore((s) => s.refreshPorts);
  const errorMessage = useAppStore((s) => s.errorMessage);
  const clearError = useAppStore((s) => s.clearError);
  const theme = useAppStore((s) => s.theme);
  const paletteOpen = useAppStore((s) => s.paletteOpen);
  const setPaletteOpen = useAppStore((s) => s.setPaletteOpen);
  const togglePause = useAppStore((s) => s.togglePause);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  useEffect(() => {
    void refreshPorts();
  }, [refreshPorts]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen(!paletteOpen);
        return;
      }
      if (e.code === "Space" && !paletteOpen) {
        const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
        if (tag !== "input" && tag !== "textarea" && tag !== "select") {
          e.preventDefault();
          togglePause();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [paletteOpen, setPaletteOpen, togglePause]);

  return (
    <div className="h-screen w-screen flex flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <TopBar />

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
