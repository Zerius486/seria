import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { t } from "../lib/i18n";
import { isTauriRuntime, pickOpenFilePath } from "../lib/ipc";
import { telemetryBus } from "../lib/telemetryBus";
import { useAppStore, WIDGET_CATALOG } from "../stores/useAppStore";

interface PaletteAction {
  id: string;
  label: string;
  hint?: string;
  run: () => void;
}

export function CommandPalette() {
  const open = useAppStore((s) => s.paletteOpen);
  const setOpen = useAppStore((s) => s.setPaletteOpen);
  const locale = useAppStore((s) => s.locale);
  const toggleLocale = useAppStore((s) => s.toggleLocale);

  const connected = useAppStore((s) => s.connected);
  const connect = useAppStore((s) => s.connect);
  const disconnect = useAppStore((s) => s.disconnect);
  const togglePause = useAppStore((s) => s.togglePause);
  const paused = useAppStore((s) => s.paused);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const applyPreset = useAppStore((s) => s.applyPreset);
  const addTab = useAppStore((s) => s.addTab);
  const openReplayPath = useAppStore((s) => s.openReplayPath);
  const openExportModal = useAppStore((s) => s.openExportModal);
  const splitSegmentNow = useAppStore((s) => s.splitSegmentNow);
  const reloadLastConfig = useAppStore((s) => s.reloadLastConfig);
  const layout = useAppStore((s) => s.layout);
  const widgets = useAppStore((s) => s.widgets);
  const addWidgetInstance = useAppStore((s) => s.addWidgetInstance);
  const removeWidget = useAppStore((s) => s.removeWidget);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const estop = useAppStore((s) => s.estop);
  const recording = useAppStore((s) => s.recording);
  const toggleRecording = useAppStore((s) => s.toggleRecording);
  const addMarker = useAppStore((s) => s.addMarker);
  const lastRecording = useAppStore((s) => s.lastRecording);
  const exportLastRecordingCsv = useAppStore((s) => s.exportLastRecordingCsv);
  const clearWaveform = useAppStore((s) => s.clearWaveform);
  const resetMetricsStats = useAppStore((s) => s.resetMetricsStats);
  const channelCount = useAppStore((s) => s.channelCount);
  const channelAliases = useAppStore((s) => s.channelAliases);
  const channelUnits = useAppStore((s) => s.channelUnits);
  const derivedChannels = useAppStore((s) => s.derivedChannels);
  const saveExport = useAppStore((s) => s.saveExport);

  const [query, setQuery] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery("");
      setSelectedIdx(0);
    }
  }, [open]);

  const actions = useMemo<PaletteAction[]>(() => {
    const en = locale === "en-US";
    const base: PaletteAction[] = [
      {
        id: "conn",
        label: connected
          ? en
            ? "Disconnect active stream"
            : "断开当前数据流"
          : en
          ? "Connect / Listen to data source"
          : "连接 / 监听当前数据源",
        hint: "Connection",
        run: () => void (connected ? disconnect() : connect()),
      },
      {
        id: "split-seg",
        label: en ? "Split Data Segment Now" : "立即切分新数据段",
        hint: "S",
        run: () => splitSegmentNow(),
      },
      {
        id: "open-export",
        label: en ? "Export Data Package (CSV / MCAP / NumPy .npy)" : "高速导出数据（CSV / MCAP / NumPy .npy）",
        hint: "Export",
        run: () => openExportModal(null),
      },
      {
        id: "reload-cfg",
        label: en ? "Reload Last JSON Config" : "重载上次加载的 JSON 配置",
        hint: "Ctrl+Shift+L",
        run: () => void reloadLastConfig(),
      },
      {
        id: "new-tab",
        label: en ? "New Workspace Tab" : "新建工作区标签页",
        hint: "Tab",
        run: () => addTab("standard"),
      },
      ...(isTauriRuntime()
        ? [
            {
              id: "open-replay",
              label: en
                ? "Open offline replay (.mcap / .csv)"
                : "打开离线回放 (.mcap / .csv)",
              hint: "Replay",
              run: () => {
                void pickOpenFilePath([
                  { name: "Telemetry Replay", extensions: ["mcap", "csv"] },
                ]).then((p) => {
                  if (p) void openReplayPath(p);
                });
              },
            },
          ]
        : []),
      {
        id: "pause",
        label: paused
          ? en
            ? "Resume live waveform refresh"
            : "恢复示波器实时刷新"
          : en
          ? "Pause live waveform refresh"
          : "暂停示波器实时刷新",
        hint: "Space",
        run: () => togglePause(),
      },
      {
        id: "rec",
        label: recording
          ? en
            ? "Stop lossless recording (.mcap)"
            : "停止无损录包 (.mcap)"
          : en
          ? "Start lossless recording (.mcap)"
          : "开始后台无损录包 (.mcap)",
        hint: "Ctrl+R",
        run: () => void toggleRecording(),
      },
      ...(recording
        ? [
            {
              id: "marker",
              label: en ? "Add Marker Tag" : "添加录包事件标记 (Marker Tag)",
              hint: "M",
              run: () => void addMarker("marker", ""),
            },
          ]
        : []),
      ...(lastRecording
        ? [
            {
              id: "export-mcap-csv",
              label: en
                ? `Export last recording to CSV (${lastRecording.frames} frames)`
                : `导出上次录包为完整 CSV (${lastRecording.frames} 帧)`,
              hint: "Export",
              run: () => void exportLastRecordingCsv(),
            },
          ]
        : []),
      {
        id: "clear-wave",
        label: en ? "Clear waveform buffer" : "清空示波器波形缓冲",
        hint: "Scope",
        run: () => clearWaveform(),
      },
      {
        id: "reset-metrics",
        label: en ? "Reset control metrics window" : "重置实时误差与阶跃统计",
        hint: "Metrics",
        run: () => void resetMetricsStats(),
      },
      {
        id: "settings",
        label: en ? "Open workspace settings" : "打开工作区与协议设置",
        hint: "Settings",
        run: () => setSettingsOpen(true),
      },
      {
        id: "theme",
        label: en ? "Toggle Dark / Light theme" : "切换 Dark / Light 主题",
        hint: "Appearance",
        run: () => toggleTheme(),
      },
      {
        id: "lang",
        label: en ? "Switch language to 简体中文" : "切换界面语言至 English",
        hint: "Language",
        run: () => toggleLocale(),
      },
      {
        id: "csv",
        label: en ? "Export all buffered channels to CSV" : "导出全部通道缓冲区为 CSV",
        hint: "Export",
        run: () => {
          const chs = Array.from({ length: channelCount }, (_, i) => i);
          const csv = telemetryBus.exportCsv(
            chs,
            channelAliases,
            derivedChannels,
            channelUnits
          );
          const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
          void saveExport(`seria_all_${ts}.csv`, csv);
        },
      },
      {
        id: "preset-std",
        label: en ? "Apply preset: Workbench" : "切换布局预设：默认工作台",
        hint: "Preset",
        run: () => applyPreset("standard"),
      },
      {
        id: "preset-scope",
        label: en ? "Apply preset: Scopes" : "切换布局预设：纯示波器",
        hint: "Preset",
        run: () => applyPreset("scope"),
      },
      {
        id: "preset-analysis",
        label: en ? "Apply preset: FFT & 3D" : "切换布局预设：频谱与姿态分析",
        hint: "Preset",
        run: () => applyPreset("analysis"),
      },
      {
        id: "preset-xy-gauge",
        label: en ? "Apply preset: XY & Gauge" : "切换布局预设：XY 与仪表盘",
        hint: "Preset",
        run: () => applyPreset("xy_gauge"),
      },
      {
        id: "preset-blank",
        label: en ? "Apply preset: Blank Canvas" : "切换布局预设：空白画布",
        hint: "Preset",
        run: () => applyPreset("blank"),
      },
      {
        id: "estop",
        label: en ? "Trigger E-STOP" : "触发 E-STOP 紧急停机指令",
        hint: "Safety",
        run: () => void estop(),
      },
    ];

    for (const w of WIDGET_CATALOG) {
      const name = en ? w.titleEn : w.title;
      if (w.multiInstance) {
        base.push({
          id: `add-${w.kind}`,
          label: en ? `Add widget: ${name}` : `添加控件实例：${name}`,
          hint: "Widget",
          run: () => {
            addWidgetInstance(w.kind);
          },
        });
      } else {
        const existing = layout.find(
          (item) => item.i === w.kind || widgets[item.i]?.kind === w.kind
        );
        base.push({
          id: `widget-${w.kind}`,
          label: existing
            ? en
              ? `Close widget: ${name}`
              : `关闭控件：${name}`
            : en
            ? `Add widget: ${name}`
            : `添加控件：${name}`,
          hint: "Widget",
          run: () => (existing ? removeWidget(existing.i) : addWidgetInstance(w.kind)),
        });
      }
    }
    return base;
  }, [
    locale,
    connected,
    paused,
    recording,
    lastRecording,
    layout,
    widgets,
    channelCount,
    channelAliases,
    channelUnits,
    derivedChannels,
    connect,
    disconnect,
    addTab,
    openReplayPath,
    togglePause,
    toggleRecording,
    addMarker,
    exportLastRecordingCsv,
    clearWaveform,
    resetMetricsStats,
    setSettingsOpen,
    toggleTheme,
    toggleLocale,
    saveExport,
    applyPreset,
    estop,
    addWidgetInstance,
    removeWidget,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        (a.hint && a.hint.toLowerCase().includes(q))
    );
  }, [actions, query]);

  if (!open) return null;

  const exec = (action?: PaletteAction) => {
    if (!action) return;
    setOpen(false);
    action.run();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-20 bg-black/55 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="w-full max-w-lg rounded-xl border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-[var(--shadow-popover)] overflow-hidden">
        <div className="flex items-center gap-2 px-3 py-2.5 border-b border-[var(--border-subtle)]">
          <Search className="w-4 h-4 text-[var(--text-muted)] shrink-0" />
          <input
            type="text"
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIdx(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                setOpen(false);
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setSelectedIdx((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSelectedIdx((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                exec(filtered[selectedIdx]);
              }
            }}
            placeholder={t(locale, "palette.placeholder")}
            className="flex-1 bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
          <span className="px-1.5 py-0.5 rounded border border-[var(--border-subtle)] text-[10px] font-num text-[var(--text-muted)]">
            ESC
          </span>
        </div>

        <div className="max-h-72 overflow-y-auto p-1.5 space-y-0.5">
          {filtered.length === 0 ? (
            <div className="py-6 text-center text-xs text-[var(--text-muted)]">
              {t(locale, "palette.noMatch")}
            </div>
          ) : (
            filtered.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                onClick={() => exec(item)}
                onMouseEnter={() => setSelectedIdx(idx)}
                className="w-full flex items-center justify-between px-2.5 py-2 rounded-md text-left text-xs cursor-pointer transition"
                style={{
                  backgroundColor:
                    idx === selectedIdx ? "var(--bg-elevated)" : "transparent",
                  color:
                    idx === selectedIdx
                      ? "var(--text-primary)"
                      : "var(--text-secondary)",
                }}
              >
                <span>{item.label}</span>
                {item.hint && (
                  <span className="text-[10px] font-num text-[var(--text-muted)]">
                    {item.hint}
                  </span>
                )}
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
