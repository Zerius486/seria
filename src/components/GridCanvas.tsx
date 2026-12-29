import { useEffect, useState } from "react";
import { GridLayout, useContainerWidth } from "react-grid-layout";
import {
  Activity,
  AudioWaveform,
  Box,
  Compass,
  Gauge,
  GripVertical,
  LayoutGrid,
  LayoutDashboard,
  Plus,
  Scissors,
  SlidersHorizontal,
  Terminal,
  X,
} from "lucide-react";
import { t, type I18nKey } from "../lib/i18n";
import { useAppStore, WIDGET_CATALOG } from "../stores/useAppStore";
import { WaveformWidget } from "../features/plotter/WaveformWidget";
import { XyPlotWidget } from "../features/plotter/XyPlotWidget";
import { StatGaugeWidget } from "../features/analytics/StatGaugeWidget";
import { SegmentWidget } from "../features/segments/SegmentWidget";
import { MetricsWidget } from "../features/analytics/MetricsWidget";
import { FftWidget } from "../features/fft/FftWidget";
import { AttitudeWidget } from "../features/attitude/AttitudeWidget";
import { ControlsWidget } from "../features/controls/ControlsWidget";
import { TerminalWidget } from "../features/terminal/TerminalWidget";
import type { WidgetInstance, WidgetKind } from "../types/telemetry";

function WidgetHeaderIcon({ kind }: { kind: WidgetKind }) {
  switch (kind) {
    case "scope":
      return <Activity className="w-3.5 h-3.5 text-[var(--text-primary)] shrink-0" />;
    case "xy_plot":
      return <Compass className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />;
    case "stat_gauge":
      return <LayoutDashboard className="w-3.5 h-3.5 text-[var(--success)] shrink-0" />;
    case "segments":
      return <Scissors className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />;
    case "metrics":
      return <Gauge className="w-3.5 h-3.5 text-[var(--success)] shrink-0" />;
    case "fft":
      return <AudioWaveform className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />;
    case "attitude":
      return <Box className="w-3.5 h-3.5 text-[var(--warning)] shrink-0" />;
    case "controls":
      return <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--text-primary)] shrink-0" />;
    case "terminal":
      return <Terminal className="w-3.5 h-3.5 text-[var(--text-secondary)] shrink-0" />;
  }
}

function inferKind(id: string, instance?: WidgetInstance): WidgetKind {
  if (instance) return instance.kind;
  if (id.startsWith("xy")) return "xy_plot";
  if (id.startsWith("gauge")) return "stat_gauge";
  if (id.startsWith("segments") || id.startsWith("seg_")) return "segments";
  if (id.startsWith("scope")) return "scope";
  if (id === "metrics" || id === "fft" || id === "attitude" || id === "controls" || id === "terminal" || id === "segments") {
    return id;
  }
  return "scope";
}

function renderWidgetBody(id: string, kind: WidgetKind) {
  switch (kind) {
    case "scope":
      return <WaveformWidget scopeId={id} />;
    case "xy_plot":
      return <XyPlotWidget widgetId={id} />;
    case "stat_gauge":
      return <StatGaugeWidget widgetId={id} />;
    case "segments":
      return <SegmentWidget />;
    case "metrics":
      return <MetricsWidget />;
    case "fft":
      return <FftWidget />;
    case "attitude":
      return <AttitudeWidget />;
    case "controls":
      return <ControlsWidget />;
    case "terminal":
      return <TerminalWidget />;
  }
}

export function GridCanvas() {
  const { width, containerRef, mounted } = useContainerWidth({
    initialWidth: 1280,
  });
  const locale = useAppStore((s) => s.locale);
  const activeTabId = useAppStore((s) => s.activeTabId);
  const layout = useAppStore((s) => s.layout);
  const widgets = useAppStore((s) => s.widgets);
  const setLayout = useAppStore((s) => s.setLayout);
  const addWidgetInstance = useAppStore((s) => s.addWidgetInstance);
  const removeWidget = useAppStore((s) => s.removeWidget);
  const [interacting, setInteracting] = useState(false);
  const [containerHeight, setContainerHeight] = useState(760);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    setContainerHeight(el.clientHeight || 760);
    const ro = new ResizeObserver((entries) => {
      const h = entries[0]?.contentRect.height;
      if (h && h > 100) setContainerHeight(Math.floor(h));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [containerRef]);

  const maxBottom = layout.reduce((acc, it) => Math.max(acc, it.y + it.h), 0);
  const fitsSingleScreen = maxBottom <= 20;
  const rowHeight =
    fitsSingleScreen && containerHeight > 200
      ? Math.max(20, Math.min(36, Math.floor((containerHeight - 20 - 19 * 8) / 20)))
      : 24;

  return (
    <div
      ref={containerRef}
      className={`flex-1 min-h-0 ${
        fitsSingleScreen ? "overflow-y-auto" : "overflow-y-auto"
      } overflow-x-hidden ${interacting ? "grid-backdrop-active" : "canvas-dots"}`}
    >
      {layout.length === 0 ? (
        <div className="h-full flex flex-col items-center justify-center gap-4 p-6">
          <div className="w-10 h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] flex items-center justify-center">
            <LayoutGrid className="w-5 h-5 text-[var(--text-secondary)]" />
          </div>
          <div className="text-center space-y-1">
            <div className="text-sm font-medium text-[var(--text-primary)]">
              {t(locale, "canvas.emptyTitle")}
            </div>
            <div className="text-xs text-[var(--text-muted)]">
              {t(locale, "canvas.emptyDesc")}
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 max-w-xl">
            {WIDGET_CATALOG.map((w) => (
              <button
                key={w.kind}
                type="button"
                onClick={() => addWidgetInstance(w.kind)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition"
              >
                <Plus className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                <span>{locale === "en-US" ? w.titleEn : w.title}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        mounted && (
          <GridLayout
            key={activeTabId}
            width={width}
            layout={layout}
            gridConfig={{
              cols: 24,
              rowHeight,
              margin: [8, 8],
              containerPadding: [10, 10],
            }}
            dragConfig={{
              enabled: true,
              bounded: false,
              threshold: 3,
              handle: ".widget-drag-handle",
            }}
            resizeConfig={{
              enabled: true,
              handles: ["se"],
            }}
            onLayoutChange={(next) => setLayout(next)}
            onDragStart={() => setInteracting(true)}
            onDragStop={() => setInteracting(false)}
            onResizeStart={() => setInteracting(true)}
            onResizeStop={() => setInteracting(false)}
          >
            {layout.map((item) => {
              const instance = widgets[item.i];
              const kind = inferKind(item.i, instance);
              const meta = WIDGET_CATALOG.find((w) => w.kind === kind);
              const fallbackTitle = meta
                ? locale === "en-US"
                  ? meta.titleEn
                  : meta.title
                : t(locale, `widget.${kind}` as I18nKey);
              const displayTitle =
                locale === "en-US"
                  ? meta?.multiInstance
                    ? `${meta.titleEn} (${item.i.replace(/^.*?_/, "#")})`
                    : fallbackTitle
                  : instance?.title || fallbackTitle;

              return (
                <div
                  key={item.i}
                  className="group/card widget-card flex flex-col rounded-lg overflow-hidden"
                >
                  <div className="widget-drag-handle h-8 flex items-center justify-between gap-2 px-3 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/70 cursor-grab active:cursor-grabbing select-none shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <GripVertical className="w-3.5 h-3.5 text-[var(--text-muted)] opacity-40 group-hover/card:opacity-100 transition shrink-0" />
                      <WidgetHeaderIcon kind={kind} />
                      <span className="text-xs font-medium truncate text-[var(--text-primary)]">
                        {displayTitle}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 opacity-0 group-hover/card:opacity-100 transition-opacity">
                      <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10px] font-num text-[var(--text-muted)]">
                        {item.w}×{item.h}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeWidget(item.i)}
                        title={t(locale, "common.close")}
                        className="p-0.5 rounded hover:bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 min-h-0 p-2.5 overflow-hidden">
                    {renderWidgetBody(item.i, kind)}
                  </div>
                </div>
              );
            })}
          </GridLayout>
        )
      )}
    </div>
  );
}
