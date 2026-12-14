import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Check,
  Crosshair,
  Download,
  Eraser,
  Lock,
  Plug,
  Sliders,
  Unlock,
  Zap,
} from "lucide-react";
import uPlot from "uplot";
import {
  getChannelColorVar,
  getChannelLabel,
  MAX_RAW_CHANNELS,
  telemetryBus,
} from "../../lib/telemetryBus";
import { useAppStore } from "../../stores/useAppStore";
import type { ScopeWidgetId } from "../../types/telemetry";

interface WaveformWidgetProps {
  scopeId: ScopeWidgetId;
  syncKey?: string;
}

const TIMEBASE_OPTIONS = [1, 2, 5, 10, 30] as const;
type TimebaseWindow = (typeof TIMEBASE_OPTIONS)[number];
type TriggerEdge = "off" | "rising" | "falling";
type TriggerState = "idle" | "armed" | "post";

interface CursorPoint {
  t: number;
  y: number;
  chLabel: string;
}

function getCssVar(name: string, fallback: string): string {
  const val = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return val || fallback;
}

export function WaveformWidget({
  scopeId,
  syncKey = "seria-sync-1",
}: WaveformWidgetProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const plotRef = useRef<uPlot | null>(null);
  const plotWidthRef = useRef<number>(600);
  const cursorRef = useRef<HTMLSpanElement | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLDivElement | null>(null);
  const zoomedXRef = useRef<[number, number] | null>(null);
  const yBoundsRef = useRef<{
    min: number;
    max: number;
    shrinkFrames: number;
  } | null>(null);

  const theme = useAppStore((s) => s.theme);
  const connected = useAppStore((s) => s.connected);
  const connect = useAppStore((s) => s.connect);
  const togglePause = useAppStore((s) => s.togglePause);
  const clearWaveform = useAppStore((s) => s.clearWaveform);
  const paused = useAppStore((s) => s.paused);
  const channelCount = useAppStore((s) => s.channelCount);
  const channelAliases = useAppStore((s) => s.channelAliases);
  const channelUnits = useAppStore((s) => s.channelUnits);
  const derivedChannels = useAppStore((s) => s.derivedChannels);
  const boundChannels = useAppStore((s) => s.scopeBindings[scopeId]);
  const toggleScopeChannel = useAppStore((s) => s.toggleScopeChannel);
  const saveExport = useAppStore((s) => s.saveExport);

  const [windowSec, setWindowSec] = useState<TimebaseWindow>(5);
  const [yLocked, setYLocked] = useState<boolean>(false);
  const [hiddenMap, setHiddenMap] = useState<Record<number, boolean>>({});
  const [latestVals, setLatestVals] = useState<Record<number, number>>({});
  const [pickerOpen, setPickerOpen] = useState(false);
  const [triggerOpen, setTriggerOpen] = useState(false);
  const [triggerEdge, setTriggerEdge] = useState<TriggerEdge>("off");
  const [triggerChannel, setTriggerChannel] = useState<number>(0);
  const [triggerLevel, setTriggerLevel] = useState<number>(10);
  const [triggerState, setTriggerState] = useState<TriggerState>("idle");

  const [measureMode, setMeasureMode] = useState<boolean>(false);
  const [cursorA, setCursorA] = useState<CursorPoint | null>(null);
  const [cursorB, setCursorB] = useState<CursorPoint | null>(null);

  const yLockedRef = useRef(false);
  yLockedRef.current = yLocked;

  const measureModeRef = useRef(false);
  measureModeRef.current = measureMode;

  const cursorARef = useRef<CursorPoint | null>(null);
  cursorARef.current = cursorA;
  const cursorBRef = useRef<CursorPoint | null>(null);
  cursorBRef.current = cursorB;

  const hiddenMapRef = useRef(hiddenMap);
  hiddenMapRef.current = hiddenMap;

  const boundChannelsRef = useRef(boundChannels);
  boundChannelsRef.current = boundChannels;

  const trigSeqRef = useRef<number>(0);
  const postTrigTargetTsRef = useRef<number | null>(null);
  const triggerCfgRef = useRef({
    edge: triggerEdge,
    ch: triggerChannel,
    level: triggerLevel,
    state: triggerState,
  });
  triggerCfgRef.current = {
    edge: triggerEdge,
    ch: triggerChannel,
    level: triggerLevel,
    state: triggerState,
  };

  const [hasSamples, setHasSamples] = useState(() => telemetryBus.hasData());

  useEffect(() => {
    if (paused && triggerState !== "idle") {
      postTrigTargetTsRef.current = null;
      setTriggerState("idle");
    }
  }, [paused, triggerState]);

  useEffect(() => {
    if (!connected && triggerState !== "idle") {
      postTrigTargetTsRef.current = null;
      setTriggerState("idle");
    }
  }, [connected, triggerState]);

  useEffect(() => {
    plotRef.current?.redraw(false);
  }, [measureMode, cursorA, cursorB]);

  useEffect(() => {
    if (!pickerOpen && !triggerOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setPickerOpen(false);
      }
      if (triggerRef.current && !triggerRef.current.contains(e.target as Node)) {
        setTriggerOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [pickerOpen, triggerOpen]);

  const seriesKey = useMemo(
    () =>
      boundChannels
        .map((idx) => `${idx}:${hiddenMap[idx] ? 0 : 1}`)
        .join(","),
    [boundChannels, hiddenMap]
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    zoomedXRef.current = null;
    if (!yLockedRef.current) {
      yBoundsRef.current = null;
    }

    const textColor = getCssVar("--text-muted", "#71717a");
    const gridColor = getCssVar("--grid-line", "rgba(255,255,255,0.055)");
    const axisFont = '11px "Geist Variable", "Geist", sans-serif';
    const visibleFlags = boundChannels.map((chIdx) => !hiddenMap[chIdx]);

    const series: uPlot.Series[] = [
      {
        label: "Time",
        value: (_u, v) =>
          v == null ? "--" : Math.abs(v) < 1e-4 ? "0.000s" : `${v.toFixed(3)}s`,
      },
      ...boundChannels.map((chIdx) => {
        const strokeHex = getCssVar(getChannelColorVar(chIdx), "#38bdf8");
        return {
          label: getChannelLabel(chIdx, channelAliases, derivedChannels),
          stroke: strokeHex,
          width: 1.5,
          show: !hiddenMap[chIdx],
          points: { show: false },
        };
      }),
    ];

    const initialW = Math.max(200, el.clientWidth);
    const initialH = Math.max(100, el.clientHeight);
    plotWidthRef.current = initialW;

    const initialSlice = telemetryBus.extractWindow(
      windowSec,
      boundChannels,
      visibleFlags,
      Math.min(720, Math.max(220, Math.floor(initialW / 2)))
    );

    const initPad = Math.max(0.5, initialSlice.yMax - initialSlice.yMin) * 0.12;
    const initYMin = yBoundsRef.current?.min ?? initialSlice.yMin - initPad;
    const initYMax = yBoundsRef.current?.max ?? initialSlice.yMax + initPad;
    if (!yBoundsRef.current) {
      yBoundsRef.current = { min: initYMin, max: initYMax, shrinkFrames: 0 };
    }

    const opts: uPlot.Options = {
      width: initialW,
      height: initialH,
      legend: { show: false },
      cursor: {
        sync: { key: syncKey },
        drag: { x: true, y: false },
      },
      hooks: {
        setSelect: [
          (u) => {
            if (u.select.width > 4) {
              const xMin = u.posToVal(u.select.left, "x");
              const xMax = u.posToVal(u.select.left + u.select.width, "x");
              if (Number.isFinite(xMin) && Number.isFinite(xMax) && xMax > xMin) {
                zoomedXRef.current = [xMin, xMax];
                u.setScale("x", { min: xMin, max: xMax });
              }
            }
          },
        ],
        setCursor: [
          (u) => {
            if (!cursorRef.current) return;
            const idx = u.cursor.idx;
            if (idx == null || !u.data[0] || u.data[0][idx] == null) {
              cursorRef.current.textContent = "Sync Cursor";
            } else {
              const val = Number(u.data[0][idx]);
              cursorRef.current.textContent =
                Math.abs(val) < 1e-4 ? "t = 0.000s" : `t = ${val.toFixed(3)}s`;
            }
          },
        ],
        draw: [
          (u) => {
            if (!measureModeRef.current) return;
            const ctx = u.ctx;
            const { left, top, width, height } = u.bbox;
            const dpr = window.devicePixelRatio || 1;
            const drawCursorLine = (
              pt: CursorPoint | null,
              tag: string,
              color: string
            ) => {
              if (!pt) return;
              const cx = u.valToPos(pt.t, "x", true);
              if (!Number.isFinite(cx) || cx < left || cx > left + width) return;
              ctx.save();
              ctx.strokeStyle = color;
              ctx.lineWidth = Math.max(1, dpr);
              ctx.beginPath();
              ctx.moveTo(cx, top);
              ctx.lineTo(cx, top + height);
              ctx.stroke();

              const boxW = 15 * dpr;
              const boxH = 15 * dpr;
              const boxX = Math.min(left + width - boxW - 2 * dpr, cx + 2 * dpr);
              ctx.fillStyle = color;
              ctx.fillRect(boxX, top + 4 * dpr, boxW, boxH);
              ctx.fillStyle = "#09090b";
              ctx.font = `600 ${10 * dpr}px "Geist Variable", "Geist", sans-serif`;
              ctx.textAlign = "center";
              ctx.textBaseline = "middle";
              ctx.fillText(tag, boxX + boxW / 2, top + 4 * dpr + boxH / 2);
              ctx.restore();
            };

            drawCursorLine(cursorARef.current, "A", "#38bdf8");
            drawCursorLine(cursorBRef.current, "B", "#f59e0b");
          },
        ],
      },
      scales: {
        x: {
          time: false,
          auto: false,
          min: -windowSec,
          max: 0,
        },
        y: {
          auto: false,
          min: initYMin,
          max: initYMax,
        },
      },
      axes: [
        {
          stroke: textColor,
          grid: { stroke: gridColor, width: 1 },
          ticks: { stroke: gridColor, width: 1 },
          font: axisFont,
          splits: (_u, _axisIdx, scaleMin, scaleMax) => {
            const step = (scaleMax - scaleMin) / 4;
            return [
              scaleMin,
              scaleMin + step,
              scaleMin + step * 2,
              scaleMin + step * 3,
              scaleMax,
            ];
          },
          values: (_u, splits) =>
            splits.map((v) =>
              Math.abs(v) < 1e-4 ? "0s" : `${v.toFixed(1)}s`
            ),
        },
        {
          stroke: textColor,
          grid: { stroke: gridColor, width: 1 },
          ticks: { stroke: gridColor, width: 1 },
          size: 46,
          font: axisFont,
        },
      ],
      series,
    };

    const u = new uPlot(opts, initialSlice.data, el);
    plotRef.current = u;

    const onClick = () => {
      if (!measureModeRef.current || !plotRef.current) return;
      const plot = plotRef.current;
      const idx = plot.cursor.idx;
      if (idx == null || !plot.data[0]) return;
      const tVal = Number(plot.data[0][idx]);
      if (!Number.isFinite(tVal)) return;

      const curBound = boundChannelsRef.current;
      let visPos = curBound.findIndex((ch) => !hiddenMapRef.current[ch]);
      if (visPos < 0) visPos = 0;
      const targetChIdx = curBound[visPos] ?? 0;
      const st = useAppStore.getState();
      const chLabel = getChannelLabel(
        targetChIdx,
        st.channelAliases,
        st.derivedChannels
      );
      const ySeries = plot.data[visPos + 1];
      const yVal = ySeries && ySeries[idx] != null ? Number(ySeries[idx]) : 0;

      if (!st.paused) {
        st.togglePause();
      }

      setCursorA((prevA) => {
        if (!prevA) return { t: tVal, y: yVal, chLabel };
        setCursorB((prevB) => {
          if (!prevB) return { t: tVal, y: yVal, chLabel };
          return null;
        });
        if (cursorBRef.current) {
          return { t: tVal, y: yVal, chLabel };
        }
        return prevA;
      });
    };

    const onDblClick = () => {
      if (!zoomedXRef.current) return;
      zoomedXRef.current = null;
      u.setScale("x", { min: -windowSec, max: 0 });
    };
    el.addEventListener("click", onClick);
    el.addEventListener("dblclick", onDblClick);

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || !plotRef.current) return;
      const w = Math.floor(entry.contentRect.width);
      const h = Math.floor(entry.contentRect.height);
      if (w > 40 && h > 40) {
        plotWidthRef.current = w;
        plotRef.current.setSize({ width: w, height: h });
      }
    });
    ro.observe(el);

    let lastReadout = 0;
    const unsub = telemetryBus.subscribe(() => {
      const plot = plotRef.current;
      if (!plot) return;

      const maxBuckets = Math.min(
        720,
        Math.max(220, Math.floor(plotWidthRef.current / 2))
      );
      const slice = telemetryBus.extractWindow(
        windowSec,
        boundChannels,
        visibleFlags,
        maxBuckets
      );
      setHasSamples(slice.hasSamples);

      const tcfg = triggerCfgRef.current;
      if (tcfg.state === "armed" && tcfg.edge !== "off" && !telemetryBus.paused) {
        const res = telemetryBus.scanEdgeTrigger(
          tcfg.ch,
          tcfg.edge,
          tcfg.level,
          trigSeqRef.current
        );
        trigSeqRef.current = res.latestSeq;
        if (res.hit) {
          postTrigTargetTsRef.current = res.hitTsSec + windowSec * 0.75;
          setTriggerState("post");
        }
      } else if (tcfg.state === "post" && !telemetryBus.paused) {
        const targetTs = postTrigTargetTsRef.current;
        if (targetTs !== null && telemetryBus.getLatestTimestampSec() >= targetTs) {
          postTrigTargetTsRef.current = null;
          setTriggerState("idle");
          if (!useAppStore.getState().paused) {
            useAppStore.getState().togglePause();
          }
        }
      }

      let yChanged = false;
      if (!yLockedRef.current) {
        const rawSpan = Math.max(0.5, slice.yMax - slice.yMin);
        const pad = rawSpan * 0.12;
        const targetMin = slice.yMin - pad;
        const targetMax = slice.yMax + pad;
        const cur = yBoundsRef.current;

        if (!cur) {
          yBoundsRef.current = { min: targetMin, max: targetMax, shrinkFrames: 0 };
          yChanged = true;
        } else if (slice.yMin < cur.min || slice.yMax > cur.max) {
          cur.min = Math.min(cur.min, targetMin);
          cur.max = Math.max(cur.max, targetMax);
          cur.shrinkFrames = 0;
          yChanged = true;
        } else {
          const curSpan = cur.max - cur.min;
          if (curSpan > 0 && rawSpan / curSpan < 0.58) {
            cur.shrinkFrames += 1;
            if (cur.shrinkFrames > 60) {
              const nextMin = cur.min * 0.85 + targetMin * 0.15;
              const nextMax = cur.max * 0.85 + targetMax * 0.15;
              if (
                Math.abs(nextMin - cur.min) > 1e-3 ||
                Math.abs(nextMax - cur.max) > 1e-3
              ) {
                cur.min = nextMin;
                cur.max = nextMax;
                yChanged = true;
              }
            }
          } else {
            cur.shrinkFrames = 0;
          }
        }
      }

      if (yChanged && yBoundsRef.current) {
        const yb = yBoundsRef.current;
        plot.batch(() => {
          plot.setData(slice.data);
          plot.setScale("y", { min: yb.min, max: yb.max });
        });
      } else {
        plot.setData(slice.data);
      }

      const now = performance.now();
      if (now - lastReadout >= 110) {
        lastReadout = now;
        const latest = telemetryBus.getLatestValues();
        const next: Record<number, number> = {};
        for (const idx of boundChannels) {
          next[idx] = latest[idx] ?? 0;
        }
        setLatestVals(next);
      }
    });

    return () => {
      el.removeEventListener("click", onClick);
      el.removeEventListener("dblclick", onDblClick);
      unsub();
      ro.disconnect();
      u.destroy();
      plotRef.current = null;
    };
  }, [theme, seriesKey, syncKey, boundChannels, channelAliases, derivedChannels, windowSec]);

  const rawIndices = Array.from({ length: channelCount }, (_, i) => i);
  const derivedIndices = derivedChannels
    .filter((d) => d.enabled)
    .map((d) => MAX_RAW_CHANNELS + d.id);
  const allSelectable = [...rawIndices, ...derivedIndices];

  const handleExportCsv = async () => {
    const chs = boundChannels.length > 0 ? boundChannels : rawIndices;
    const csv = telemetryBus.exportCsv(
      chs,
      channelAliases,
      derivedChannels,
      channelUnits
    );
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    await saveExport(`seria_${scopeId}_${ts}.csv`, csv);
  };

  const handleClear = () => {
    yBoundsRef.current = null;
    zoomedXRef.current = null;
    postTrigTargetTsRef.current = null;
    setTriggerState("idle");
    setCursorA(null);
    setCursorB(null);
    clearWaveform();
  };

  const dtMs =
    cursorA && cursorB ? Math.abs(cursorB.t - cursorA.t) * 1000 : null;
  const freqHz = dtMs && dtMs > 0.01 ? 1000 / dtMs : null;
  const dyVal = cursorA && cursorB ? cursorB.y - cursorA.y : null;

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 mb-1 border-b border-[var(--border-subtle)] shrink-0">
        <div className="flex flex-wrap items-center gap-1.5">
          {boundChannels.map((idx) => {
            const active = !hiddenMap[idx];
            const color = `var(${getChannelColorVar(idx)})`;
            const val = latestVals[idx] ?? 0;
            const unit = idx < MAX_RAW_CHANNELS ? channelUnits[idx]?.trim() : "";
            return (
              <button
                key={idx}
                type="button"
                onClick={() =>
                  setHiddenMap((prev) => ({ ...prev, [idx]: !prev[idx] }))
                }
                title="点击显示/隐藏曲线"
                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-num cursor-pointer transition select-none"
                style={{
                  borderColor: active
                    ? "var(--border-strong)"
                    : "var(--border-subtle)",
                  backgroundColor: active
                    ? "var(--bg-elevated)"
                    : "transparent",
                  opacity: active ? 1 : 0.4,
                }}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: color }}
                />
                <span className="text-[var(--text-secondary)]">
                  {getChannelLabel(idx, channelAliases, derivedChannels)}
                </span>
                <span className="text-[var(--text-primary)] font-medium">
                  {val.toFixed(2)}
                </span>
                {unit && (
                  <span className="text-[10px] text-[var(--text-muted)]">{unit}</span>
                )}
              </button>
            );
          })}

          <div ref={pickerRef} className="relative">
            <button
              type="button"
              onClick={() => setPickerOpen((v) => !v)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-dashed border-[var(--border-strong)] hover:border-[var(--text-secondary)] text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition"
            >
              <Sliders className="w-3 h-3" />
              <span>通道</span>
            </button>

            {pickerOpen && (
              <div className="absolute left-0 mt-1.5 w-52 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-[var(--shadow-popover)] p-1 z-50 space-y-0.5 max-h-64 overflow-y-auto">
                <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  数据通道 (CH / 虚拟派生 V)
                </div>
                {allSelectable.map((idx) => {
                  const bound = boundChannels.includes(idx);
                  const color = `var(${getChannelColorVar(idx)})`;
                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => toggleScopeChannel(scopeId, idx)}
                      className="w-full flex items-center justify-between px-2 py-1 rounded hover:bg-[var(--bg-elevated)] text-xs font-num cursor-pointer transition"
                    >
                      <span className="flex items-center gap-2">
                        <span
                          className="w-2 h-2 rounded-full"
                          style={{ backgroundColor: color }}
                        />
                        <span className="text-[var(--text-primary)]">
                          {getChannelLabel(idx, channelAliases, derivedChannels)}
                        </span>
                      </span>
                      {bound && (
                        <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1">
          <div ref={triggerRef} className="relative">
            <button
              type="button"
              onClick={() => setTriggerOpen((v) => !v)}
              title="边沿单次触发冻结 (保留 75% 触发后波形)"
              className="h-6 inline-flex items-center gap-1 px-1.5 rounded border text-[10px] font-num cursor-pointer transition"
              style={{
                borderColor:
                  triggerState !== "idle"
                    ? "var(--warning)"
                    : "var(--border-subtle)",
                backgroundColor:
                  triggerState !== "idle"
                    ? "var(--warning-soft)"
                    : "var(--bg-canvas)",
                color:
                  triggerState !== "idle"
                    ? "var(--warning)"
                    : "var(--text-muted)",
              }}
            >
              <Zap className="w-3 h-3" />
              <span>
                {triggerState === "post"
                  ? "Post..."
                  : triggerState === "armed"
                  ? "Armed"
                  : "Trig"}
              </span>
            </button>

            {triggerOpen && (
              <div className="absolute right-0 mt-1.5 w-60 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-[var(--shadow-popover)] p-2.5 z-50 space-y-2 text-xs">
                <div className="font-medium text-[var(--text-primary)]">
                  单次边沿触发 (Post-Trigger 75%)
                </div>
                <div className="grid grid-cols-3 gap-1">
                  {(["off", "rising", "falling"] as const).map((edge) => (
                    <button
                      key={edge}
                      type="button"
                      onClick={() => setTriggerEdge(edge)}
                      className="py-1 rounded border text-[11px] cursor-pointer"
                      style={{
                        borderColor:
                          triggerEdge === edge
                            ? "var(--border-strong)"
                            : "var(--border-subtle)",
                        backgroundColor:
                          triggerEdge === edge
                            ? "var(--bg-elevated)"
                            : "var(--bg-canvas)",
                        color:
                          triggerEdge === edge
                            ? "var(--text-primary)"
                            : "var(--text-muted)",
                      }}
                    >
                      {edge === "off" ? "关闭" : edge === "rising" ? "↑ 上升沿" : "↓ 下降沿"}
                    </button>
                  ))}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[var(--text-muted)]">通道 CH</span>
                  <input
                    type="number"
                    min={0}
                    max={channelCount - 1}
                    value={triggerChannel}
                    onChange={(e) => setTriggerChannel(Number(e.target.value))}
                    className="w-20 px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs font-num outline-none"
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[var(--text-muted)]">阈值 Level</span>
                  <input
                    type="number"
                    step={0.5}
                    value={triggerLevel}
                    onChange={(e) => setTriggerLevel(Number(e.target.value))}
                    className="w-20 px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs font-num outline-none"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (triggerState !== "idle") {
                      postTrigTargetTsRef.current = null;
                      setTriggerState("idle");
                      setTriggerOpen(false);
                      return;
                    }
                    if (triggerEdge === "off") setTriggerEdge("rising");
                    trigSeqRef.current = telemetryBus.getSampleSeq();
                    postTrigTargetTsRef.current = null;
                    if (paused) togglePause();
                    setTriggerState("armed");
                    setTriggerOpen(false);
                  }}
                  className="w-full py-1 rounded text-xs font-medium cursor-pointer"
                  style={{
                    backgroundColor: "var(--primary)",
                    color: "var(--primary-fg)",
                  }}
                >
                  {triggerState !== "idle"
                    ? "取消触发等待"
                    : "启动单次捕获 (Arm Single)"}
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setYLocked((v) => !v)}
            title={yLocked ? "已锁定 Y 轴量程 (点击恢复自适应)" : "锁定当前 Y 轴量程"}
            className="h-6 inline-flex items-center gap-1 px-1.5 rounded border text-[10px] font-num cursor-pointer transition"
            style={{
              borderColor: yLocked
                ? "var(--border-strong)"
                : "var(--border-subtle)",
              backgroundColor: yLocked
                ? "var(--bg-elevated)"
                : "var(--bg-canvas)",
              color: yLocked ? "var(--text-primary)" : "var(--text-muted)",
            }}
          >
            {yLocked ? (
              <Lock className="w-3 h-3" />
            ) : (
              <Unlock className="w-3 h-3" />
            )}
            <span>{yLocked ? "Lock Y" : "Auto Y"}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setMeasureMode((v) => !v);
              setCursorA(null);
              setCursorB(null);
            }}
            title="双游标测量 (点击图面放置 A/B 点)"
            className="h-6 inline-flex items-center gap-1 px-1.5 rounded border text-[10px] font-num cursor-pointer transition"
            style={{
              borderColor: measureMode
                ? "var(--border-strong)"
                : "var(--border-subtle)",
              backgroundColor: measureMode
                ? "var(--bg-elevated)"
                : "var(--bg-canvas)",
              color: measureMode ? "var(--text-primary)" : "var(--text-muted)",
            }}
          >
            <Crosshair className="w-3 h-3" />
            <span>A/B</span>
          </button>

          <button
            type="button"
            onClick={handleClear}
            title="清空波形缓冲"
            className="h-6 w-6 flex items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition"
          >
            <Eraser className="w-3 h-3" />
          </button>

          <button
            type="button"
            onClick={() => void handleExportCsv()}
            title="导出当前缓冲 CSV 到 Downloads"
            className="h-6 w-6 flex items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition"
          >
            <Download className="w-3 h-3" />
          </button>

          <div className="inline-flex items-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[10px] font-num">
            {TIMEBASE_OPTIONS.map((sec) => {
              const active = windowSec === sec;
              return (
                <button
                  key={sec}
                  type="button"
                  onClick={() => setWindowSec(sec)}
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
                  {sec}s
                </button>
              );
            })}
          </div>

          <span
            ref={cursorRef}
            className="hidden sm:inline text-[11px] font-num text-[var(--text-muted)] px-1.5 py-0.5 rounded bg-[var(--bg-canvas)] border border-[var(--border-subtle)]"
          >
            Sync Cursor
          </span>
        </div>
      </div>

      {measureMode && (
        <div className="flex items-center justify-between gap-2 px-2 py-1 mb-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] font-num text-[var(--text-secondary)] shrink-0">
          <span>
            {!cursorA
              ? "点击波形放置游标 A (自动暂停以便精确读数)"
              : !cursorB
              ? `A [${cursorA.chLabel}]: (${cursorA.t.toFixed(3)}s, ${cursorA.y.toFixed(2)}) · 点击放置游标 B`
              : `[${cursorB.chLabel}] Δt = ${dtMs?.toFixed(1)} ms · f = ${freqHz?.toFixed(2)} Hz · Δy = ${dyVal?.toFixed(3)}`}
          </span>
          {(cursorA || cursorB) && (
            <button
              type="button"
              onClick={() => {
                setCursorA(null);
                setCursorB(null);
              }}
              className="text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              重置
            </button>
          )}
        </div>
      )}

      <div className="flex-1 min-h-0 w-full relative overflow-hidden">
        <div ref={containerRef} className="w-full h-full" />

        {boundChannels.length === 0 ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-[var(--bg-card)]/80">
            <span className="text-xs text-[var(--text-secondary)]">
              尚未绑定任何通道
            </span>
            <span className="text-[11px] text-[var(--text-muted)]">
              点击上方“通道”勾选 CH0..CH{channelCount - 1}
            </span>
          </div>
        ) : (
          !connected &&
          !hasSamples && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-[var(--bg-card)]/75 backdrop-blur-[2px]">
              <div className="w-9 h-9 rounded-full border border-[var(--border-strong)] bg-[var(--bg-elevated)] flex items-center justify-center">
                <Activity className="w-4 h-4 text-[var(--text-primary)]" />
              </div>
              <div className="text-center space-y-0.5">
                <div className="text-xs font-medium text-[var(--text-primary)]">
                  等待数据流输入
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  支持硬件串口 / UDP / TCP / 内置仿真 · 固定时基不闪烁
                </div>
              </div>
              <button
                type="button"
                onClick={() => void connect()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition hover:opacity-90"
                style={{
                  backgroundColor: "var(--primary)",
                  color: "var(--primary-fg)",
                }}
              >
                <Plug className="w-3.5 h-3.5" />
                <span>连接并启动数据流</span>
              </button>
            </div>
          )
        )}
      </div>
    </div>
  );
}
