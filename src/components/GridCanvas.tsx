import { useState } from "react";
import { GridLayout, useContainerWidth } from "react-grid-layout";
import {
  Activity,
  AudioWaveform,
  Box,
  Gauge,
  GripVertical,
  LayoutGrid,
  Plus,
  SlidersHorizontal,
  Terminal,
  X,
} from "lucide-react";
import { useAppStore, WIDGET_CATALOG } from "../stores/useAppStore";
import { WaveformWidget } from "../features/plotter/WaveformWidget";
import { MetricsWidget } from "../features/analytics/MetricsWidget";
import { FftWidget } from "../features/fft/FftWidget";
import { AttitudeWidget } from "../features/attitude/AttitudeWidget";
import { ControlsWidget } from "../features/controls/ControlsWidget";
import { TerminalWidget } from "../features/terminal/TerminalWidget";
import type { WidgetId } from "../types/telemetry";

function WidgetHeaderIcon({ id }: { id: WidgetId }) {
  switch (id) {
    case "scope_1":
    case "scope_2":
      return <Activity className="w-3.5 h-3.5 text-[var(--text-primary)] shrink-0" />;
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

function renderWidgetBody(id: WidgetId) {
  switch (id) {
    case "scope_1":
      return <WaveformWidget scopeId="scope_1" />;
    case "scope_2":
      return <WaveformWidget scopeId="scope_2" />;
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
  const layout = useAppStore((s) => s.layout);
  const setLayout = useAppStore((s) => s.setLayout);
  const addWidget = useAppStore((s) => s.addWidget);
  const removeWidget = useAppStore((s) => s.removeWidget);
  const [interacting, setInteracting] = useState(false);

  return (
    <div
      ref={containerRef}
      className={`flex-1 min-h-0 overflow-y-auto overflow-x-hidden ${
        interacting ? "grid-backdrop-active" : "canvas-dots"
      }`}
    >
      {layout.length === 0 ? (
        <div className="h-full flex flex-col items-center justify-center gap-4 p-6">
          <div className="w-10 h-10 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] flex items-center justify-center">
            <LayoutGrid className="w-5 h-5 text-[var(--text-secondary)]" />
          </div>
          <div className="text-center space-y-1">
            <div className="text-sm font-medium text-[var(--text-primary)]">
              空白工作区画布
            </div>
            <div className="text-xs text-[var(--text-muted)]">
              按需添加以下组件，所有卡片支持 24 列网格吸附拖拽与自由缩放
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 max-w-xl">
            {WIDGET_CATALOG.map((w) => (
              <button
                key={w.id}
                type="button"
                onClick={() => addWidget(w.id)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition"
              >
                <Plus className="w-3.5 h-3.5 text-[var(--text-muted)]" />
                <span>{w.title}</span>
              </button>
            ))}
          </div>
        </div>
      ) : (
        mounted && (
          <GridLayout
            width={width}
            layout={layout}
            gridConfig={{
              cols: 24,
              rowHeight: 24,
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
              const id = item.i as WidgetId;
              const meta = WIDGET_CATALOG.find((w) => w.id === id);
              return (
                <div
                  key={item.i}
                  className="group/card widget-card flex flex-col rounded-lg overflow-hidden"
                >
                  <div className="widget-drag-handle h-8 flex items-center justify-between gap-2 px-3 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]/70 cursor-grab active:cursor-grabbing select-none shrink-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <GripVertical className="w-3.5 h-3.5 text-[var(--text-muted)] opacity-40 group-hover/card:opacity-100 transition shrink-0" />
                      <WidgetHeaderIcon id={id} />
                      <span className="text-xs font-medium truncate text-[var(--text-primary)]">
                        {meta?.title ?? item.i}
                      </span>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0 opacity-0 group-hover/card:opacity-100 transition-opacity">
                      <span className="px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10px] font-num text-[var(--text-muted)]">
                        {item.w}×{item.h}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeWidget(id)}
                        title="关闭此控件"
                        className="p-0.5 rounded hover:bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="flex-1 min-h-0 p-2.5 overflow-hidden">
                    {renderWidgetBody(id)}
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
