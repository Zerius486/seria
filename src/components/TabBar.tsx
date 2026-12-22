import { useEffect, useRef, useState } from "react";
import { Copy, FolderOpen, Plus, X } from "lucide-react";
import { t, type I18nKey } from "../lib/i18n";
import { isTauriRuntime, pickOpenFilePath } from "../lib/ipc";
import { useAppStore } from "../stores/useAppStore";
import type { PresetId } from "../types/telemetry";

const PRESET_ITEMS: { id: PresetId; key: I18nKey }[] = [
  { id: "standard", key: "tabs.presetStandard" },
  { id: "scope", key: "tabs.presetScope" },
  { id: "analysis", key: "tabs.presetAnalysis" },
  { id: "xy_gauge", key: "tabs.presetXyGauge" },
  { id: "blank", key: "tabs.presetBlank" },
];

export function TabBar() {
  const locale = useAppStore((s) => s.locale);
  const tabs = useAppStore((s) => s.tabs);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const addTab = useAppStore((s) => s.addTab);
  const renameTab = useAppStore((s) => s.renameTab);
  const duplicateTab = useAppStore((s) => s.duplicateTab);
  const closeTab = useAppStore((s) => s.closeTab);
  const openReplayPath = useAppStore((s) => s.openReplayPath);
  const openReplayCsvText = useAppStore((s) => s.openReplayCsvText);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!newMenuOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setNewMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setNewMenuOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [newMenuOpen]);

  const handleOpenReplay = async () => {
    if (isTauriRuntime()) {
      const picked = await pickOpenFilePath([
        { name: "Telemetry Replay", extensions: ["mcap", "csv"] },
      ]);
      if (picked) {
        await openReplayPath(picked);
      }
      return;
    }
    fileInputRef.current?.click();
  };

  return (
    <div className="h-[30px] flex items-center justify-between gap-2 px-2 border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)] shrink-0 select-none z-20">
      <div className="flex items-center gap-1 min-w-0 overflow-x-auto no-scrollbar">
        {tabs.map((tab) => {
          const active = tab.id === activeTabId;
          return (
            <div
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              onDoubleClick={() => {
                setEditingId(tab.id);
                setDraftTitle(tab.title);
              }}
              className="group/tab h-[22px] inline-flex items-center gap-1.5 px-2.5 rounded-[5px] border text-[11px] font-medium cursor-pointer transition shrink-0 max-w-[180px]"
              style={{
                borderColor: active ? "var(--border-strong)" : "transparent",
                backgroundColor: active ? "var(--bg-card)" : "transparent",
                color: active ? "var(--text-primary)" : "var(--text-muted)",
              }}
            >
              {editingId === tab.id ? (
                <input
                  type="text"
                  autoFocus
                  value={draftTitle}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setDraftTitle(e.target.value)}
                  onBlur={() => {
                    renameTab(tab.id, draftTitle);
                    setEditingId(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      renameTab(tab.id, draftTitle);
                      setEditingId(null);
                    } else if (e.key === "Escape") {
                      setEditingId(null);
                    }
                  }}
                  className="w-24 bg-transparent outline-none text-[11px] text-[var(--text-primary)]"
                />
              ) : (
                <span className="truncate">{tab.title}</span>
              )}

              {active && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    duplicateTab(tab.id);
                  }}
                  title={t(locale, "tabs.duplicateTab")}
                  className="opacity-0 group-hover/tab:opacity-100 p-0.5 rounded hover:bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition"
                >
                  <Copy className="w-2.5 h-2.5" />
                </button>
              )}

              {tabs.length > 1 && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(tab.id);
                  }}
                  title={t(locale, "tabs.closeTab")}
                  className="p-0.5 rounded hover:bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition"
                >
                  <X className="w-2.5 h-2.5" />
                </button>
              )}
            </div>
          );
        })}

        <div ref={menuRef} className="relative shrink-0">
          <button
            type="button"
            onClick={() => setNewMenuOpen((v) => !v)}
            title={t(locale, "tabs.newTab")}
            className="h-[22px] w-[22px] flex items-center justify-center rounded-[5px] hover:bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          {newMenuOpen && (
            <div className="absolute left-0 mt-1 w-40 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-[var(--shadow-popover)] p-1 z-50">
              {PRESET_ITEMS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    addTab(item.id, t(locale, item.key));
                    setNewMenuOpen(false);
                  }}
                  className="w-full text-left px-2.5 py-1.5 rounded text-xs text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] cursor-pointer transition"
                >
                  {t(locale, item.key)}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => void handleOpenReplay()}
          title={t(locale, "tabs.openReplayTip")}
          className="h-[22px] inline-flex items-center gap-1 px-2 rounded-[5px] border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-strong)] text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition"
        >
          <FolderOpen className="w-3 h-3" />
          <span>{t(locale, "tabs.openReplay")}</span>
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept=".csv"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => {
              void openReplayCsvText(String(reader.result ?? ""), file.name);
            };
            reader.readAsText(file);
            e.target.value = "";
          }}
        />
      </div>
    </div>
  );
}
