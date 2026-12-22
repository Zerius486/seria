import { useEffect, useRef, useState } from "react";
import uPlot from "uplot";
import { CustomSelect, type SelectOption } from "../../components/ui/CustomSelect";
import {
  getChannelColorVar,
  getChannelLabel,
  MAX_RAW_CHANNELS,
  telemetryBus,
} from "../../lib/telemetryBus";
import { CANVAS_SANS_FONT, useDevicePixelRatio } from "../../lib/useDevicePixelRatio";
import { useAppStore } from "../../stores/useAppStore";
import type { FftFrame } from "../../types/telemetry";

const FFT_SIZES = [512, 1024, 2048] as const;

function getCssVar(name: string, fallback: string): string {
  const val = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return val || fallback;
}

export function FftWidget() {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const plotRef = useRef<uPlot | null>(null);

  const theme = useAppStore((s) => s.theme);
  const dpr = useDevicePixelRatio();
  const channelCount = useAppStore((s) => s.channelCount);
  const channelAliases = useAppStore((s) => s.channelAliases);
  const derivedChannels = useAppStore((s) => s.derivedChannels);
  const fftChannel = useAppStore((s) => s.fftChannel);
  const fftWindowSize = useAppStore((s) => s.fftWindowSize);
  const setFftEnabled = useAppStore((s) => s.setFftEnabled);
  const setFftParams = useAppStore((s) => s.setFftParams);

  const [peakInfo, setPeakInfo] = useState<{ freq: number; db: number } | null>(null);

  useEffect(() => {
    void setFftEnabled(true);
    return () => {
      void setFftEnabled(false);
    };
  }, [setFftEnabled]);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const textColor = getCssVar("--text-muted", "#71717a");
    const gridColor = getCssVar("--grid-line", "rgba(255,255,255,0.055)");
    const strokeColor = getCssVar(getChannelColorVar(fftChannel), "#38bdf8");
    const axisFont = `11px ${CANVAS_SANS_FONT}`;

    const opts: uPlot.Options = {
      width: Math.max(200, el.clientWidth),
      height: Math.max(100, el.clientHeight),
      legend: { show: false },
      cursor: { drag: { x: true, y: false } },
      scales: {
        x: { time: false },
        y: { auto: false, min: -90, max: 15 },
      },
      axes: [
        {
          stroke: textColor,
          grid: { stroke: gridColor, width: 1 },
          ticks: { stroke: gridColor, width: 1 },
          font: axisFont,
          values: (_u, splits) => splits.map((v) => `${Math.round(v)} Hz`),
        },
        {
          stroke: textColor,
          grid: { stroke: gridColor, width: 1 },
          ticks: { stroke: gridColor, width: 1 },
          size: 58,
          font: axisFont,
          values: (_u, splits) => splits.map((v) => `${Math.round(v)} dB`),
        },
      ],
      series: [
        { label: "Freq" },
        {
          label: "Mag (dB)",
          stroke: strokeColor,
          width: 1.5,
          points: { show: false },
        },
      ],
    };

    const u = new uPlot(
      opts,
      [new Float64Array([0, 500]), new Float64Array([-90, -90])],
      el
    );
    plotRef.current = u;

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || !plotRef.current) return;
      const w = Math.floor(entry.contentRect.width);
      const h = Math.floor(entry.contentRect.height);
      if (w > 40 && h > 40) {
        plotRef.current.setSize({ width: w, height: h });
      }
    });
    ro.observe(el);

    const onFrame = (frame: FftFrame | null) => {
      if (!frame || !plotRef.current) return;
      plotRef.current.setData([frame.freqsHz, frame.magnitudesDb]);
      setPeakInfo({ freq: frame.peakFreqHz, db: frame.peakDb });
    };

    const unsub = telemetryBus.subscribeFft(onFrame);
    if (telemetryBus.fftFrame) onFrame(telemetryBus.fftFrame);

    return () => {
      unsub();
      ro.disconnect();
      u.destroy();
      plotRef.current = null;
    };
  }, [theme, dpr, fftChannel]);

  const chOptions: SelectOption[] = [
    ...Array.from({ length: channelCount }, (_, i) => ({
      value: String(i),
      label: getChannelLabel(i, channelAliases, derivedChannels),
    })),
    ...derivedChannels
      .filter((d) => d.enabled)
      .map((d) => ({
        value: String(MAX_RAW_CHANNELS + d.id),
        label: getChannelLabel(MAX_RAW_CHANNELS + d.id, channelAliases, derivedChannels),
        badge: "V",
      })),
  ];

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 mb-1 border-b border-[var(--border-subtle)] shrink-0">
        <div className="flex items-center gap-1.5">
          <CustomSelect
            value={String(fftChannel)}
            options={chOptions}
            onChange={(v) => void setFftParams(Number(v), fftWindowSize)}
            className="w-24"
            menuWidthClass="w-32"
          />

          <div className="inline-flex items-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[10px] font-num">
            {FFT_SIZES.map((sz) => {
              const active = fftWindowSize === sz;
              return (
                <button
                  key={sz}
                  type="button"
                  onClick={() => void setFftParams(fftChannel, sz)}
                  className="px-1.5 py-0.2 rounded cursor-pointer transition"
                  style={{
                    backgroundColor: active
                      ? "var(--bg-elevated)"
                      : "transparent",
                    color: active
                      ? "var(--text-primary)"
                      : "var(--text-muted)",
                  }}
                >
                  {sz}
                </button>
              );
            })}
          </div>
        </div>

        <div className="px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] font-num">
          {peakInfo ? (
            <span>
              <span className="text-[var(--text-muted)] mr-1">Peak</span>
              <span className="text-[var(--text-primary)] font-semibold">
                {peakInfo.freq.toFixed(1)} Hz
              </span>
              <span className="text-[var(--text-muted)] ml-1.5">
                ({peakInfo.db.toFixed(1)} dB)
              </span>
            </span>
          ) : (
            <span className="text-[var(--text-muted)]">等待采样满窗...</span>
          )}
        </div>
      </div>

      <div ref={containerRef} className="flex-1 min-h-0 w-full overflow-hidden" />
    </div>
  );
}
