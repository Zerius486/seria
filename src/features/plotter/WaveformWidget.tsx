import { useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  Check,
  Crosshair,
  Download,
  Eraser,
  Layers,
  Lock,
  Plug,
  Radio,
  Rows3,
  Sliders,
  Unlock,
  Zap,
} from "lucide-react";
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
import type { DataSegment, ScopeWidgetId } from "../../types/telemetry";

interface WaveformWidgetProps {
  scopeId: ScopeWidgetId;
  syncKey?: string;
}

const TIMEBASE_OPTIONS = [1, 2, 5, 10, 30] as const;
type TimebaseWindow = (typeof TIMEBASE_OPTIONS)[number];
type TriggerEdge = "off" | "rising" | "falling";
type TriggerState = "idle" | "armed" | "post";
type LayoutMode = "overlay" | "stacked";

interface CursorAnchor {
  absSec: number;
}

function getCssVar(name: string, fallback: string): string {
  const val = getComputedStyle(document.documentElement)
    .getPropertyValue(name)
    .trim();
  return val || fallback;
}

function drawSampleDots(u: uPlot, showSeriesIndices: number[]) {
  const xData = u.data[0];
  if (!xData || xData.length === 0 || xData.length > 360) return;
  const ctx = u.ctx;
  const dpr = window.devicePixelRatio || 1;
  const r = Math.max(1.8, 2.2 * dpr);
  const { left, top, width, height } = u.bbox;

  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, width, height);
  ctx.clip();

  for (const sIdx of showSeriesIndices) {
    const s = u.series[sIdx];
    const yData = u.data[sIdx];
    if (!s || !s.show || !yData) continue;
    const scaleKey = s.scale || "y";
    const stroke = typeof s.stroke === "string" ? s.stroke : "#38bdf8";
    ctx.fillStyle = stroke;
    for (let i = 0; i < xData.length; i++) {
      const xv = xData[i];
      const yv = yData[i];
      if (xv == null || yv == null) continue;
      const cx = u.valToPos(xv, "x", true);
      const cy = u.valToPos(yv, scaleKey, true);
      if (!Number.isFinite(cx) || !Number.isFinite(cy)) continue;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function drawSegments(
  u: uPlot,
  anchorSec: number,
  segments: DataSegment[],
  isDark: boolean
) {
  if (!segments.length) return;
  const ctx = u.ctx;
  const { left, top, width, height } = u.bbox;
  const dpr = window.devicePixelRatio || 1;
  const accent = isDark ? "rgba(59, 130, 246, 0.72)" : "rgba(37, 99, 235, 0.72)";
  const excludedFill = isDark ? "rgba(113, 113, 122, 0.14)" : "rgba(161, 161, 170, 0.18)";
  const pillBg = isDark ? "rgba(24, 24, 27, 0.9)" : "rgba(255, 255, 255, 0.92)";
  const pillText = isDark ? "#e4e4e7" : "#18181b";

  ctx.save();
  ctx.beginPath();
  ctx.rect(left, top, width, height);
  ctx.clip();

  for (const seg of segments) {
    const startRel = seg.startMs / 1000 - anchorSec;
    const xStart = u.valToPos(startRel, "x", true);
    const xEnd =
      seg.endMs !== null
        ? u.valToPos(seg.endMs / 1000 - anchorSec, "x", true)
        : left + width;

    if (seg.excluded && Number.isFinite(xStart) && Number.isFinite(xEnd)) {
      const rx = Math.max(left, xStart);
      const rw = Math.min(left + width, xEnd) - rx;
      if (rw > 1) {
        ctx.fillStyle = excludedFill;
        ctx.fillRect(rx, top, rw, height);
      }
    }

    if (Number.isFinite(xStart) && xStart >= left && xStart <= left + width) {
      ctx.strokeStyle = seg.excluded ? "rgba(161, 161, 170, 0.65)" : accent;
      ctx.lineWidth = Math.max(1, dpr);
      ctx.setLineDash([4 * dpr, 3 * dpr]);
      ctx.beginPath();
      ctx.moveTo(xStart, top);
      ctx.lineTo(xStart, top + height);
      ctx.stroke();
      ctx.setLineDash([]);

      const tag = `#${seg.id} ${seg.label}`.slice(0, 18);
      ctx.font = `600 ${9 * dpr}px ${CANVAS_SANS_FONT}`;
      const tw = ctx.measureText(tag).width + 8 * dpr;
      const th = 14 * dpr;
      const bx = Math.min(left + width - tw - 2 * dpr, xStart + 3 * dpr);
      const by = top + 3 * dpr;
      ctx.fillStyle = pillBg;
      ctx.fillRect(bx, by, tw, th);
      ctx.strokeStyle = seg.excluded ? "rgba(161, 161, 170, 0.5)" : accent;
      ctx.lineWidth = Math.max(0.8, 0.8 * dpr);
      ctx.strokeRect(bx, by, tw, th);
      ctx.fillStyle = pillText;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(tag, bx + 4 * dpr, by + th / 2);
    }
  }
  ctx.restore();
}

function drawAbCursors(
  u: uPlot,
  anchorSec: number,
  cursorA: CursorAnchor | null,
  cursorB: CursorAnchor | null
) {
  if (!cursorA && !cursorB) return;
  const ctx = u.ctx;
  const { left, top, width, height } = u.bbox;
  const dpr = window.devicePixelRatio || 1;

  const paint = (c: CursorAnchor | null, tag: string, color: string) => {
    if (!c) return;
    const relT = c.absSec - anchorSec;
    const cx = u.valToPos(relT, "x", true);
    if (!Number.isFinite(cx) || cx < left || cx > left + width) return;
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1, dpr);
    ctx.beginPath();
    ctx.moveTo(cx, top);
    ctx.lineTo(cx, top + height);
    ctx.stroke();

    const boxW = 14 * dpr;
    const boxH = 14 * dpr;
    const boxX = Math.min(left + width - boxW - 2 * dpr, cx + 2 * dpr);
    ctx.fillStyle = color;
    ctx.fillRect(boxX, top + 3 * dpr, boxW, boxH);
    ctx.fillStyle = "#09090b";
    ctx.font = `600 ${9.5 * dpr}px ${CANVAS_SANS_FONT}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(tag, boxX + boxW / 2, top + 3 * dpr + boxH / 2);
    ctx.restore();
  };

  paint(cursorA, "A", "#38bdf8");
  paint(cursorB, "B", "#f59e0b");
}

interface StackedLaneProps {
  chIdx: number;
  label: string;
  unit: string;
  syncKey: string;
  theme: "dark" | "light";
  dpr: number;
  windowRef: React.MutableRefObject<number>;
  frozenEndRef: React.MutableRefObject<number | null>;
  measureModeRef: React.MutableRefObject<boolean>;
  cursorARef: React.MutableRefObject<CursorAnchor | null>;
  cursorBRef: React.MutableRefObject<CursorAnchor | null>;
  onFreezeAndPan: (nextEndSec: number | null) => void;
  onZoomX: (nextWindowSec: number, nextEndSec: number | null) => void;
  onPlaceCursor: (absSec: number) => void;
  onHoverVal: (chIdx: number, val: number | null, relT: number | null) => void;
  onResetLive: () => void;
  refreshTick: number;
}

function StackedLane({
  chIdx,
  label,
  unit,
  syncKey,
  theme,
  dpr,
  windowRef,
  frozenEndRef,
  measureModeRef,
  cursorARef,
  cursorBRef,
  onFreezeAndPan,
  onZoomX,
  onPlaceCursor,
  onHoverVal,
  onResetLive,
  refreshTick,
}: StackedLaneProps) {
  const elRef = useRef<HTMLDivElement | null>(null);
  const plotRef = useRef<uPlot | null>(null);
  const widthRef = useRef(500);
  const anchorSecRef = useRef(0);
  const isRawRef = useRef(false);

  useEffect(() => {
    const el = elRef.current;
    if (!el) return;

    const textColor = getCssVar("--text-muted", "#71717a");
    const gridColor = getCssVar("--grid-line", "rgba(255,255,255,0.055)");
    const strokeColor = getCssVar(getChannelColorVar(chIdx), "#38bdf8");
    const axisFont = `10px ${CANVAS_SANS_FONT}`;

    const initialW = Math.max(180, el.clientWidth);
    const initialH = Math.max(60, el.clientHeight);
    widthRef.current = initialW;

    const initialSlice = telemetryBus.extractWindow(
      windowRef.current,
      [chIdx],
      [true],
      Math.min(720, Math.max(180, Math.floor(initialW / 2))),
      frozenEndRef.current ?? undefined
    );
    anchorSecRef.current = initialSlice.anchorLatestSec;
    isRawRef.current = initialSlice.isRawSamples;

    const initSpan = Math.max(0.5, initialSlice.yMax - initialSlice.yMin);
    const initPad = initSpan * 0.14;

    const opts: uPlot.Options = {
      width: initialW,
      height: initialH,
      legend: { show: false },
      cursor: {
        sync: { key: syncKey },
        drag: { x: false, y: false },
      },
      hooks: {
        setCursor: [
          (u) => {
            const idx = u.cursor.idx;
            if (idx == null || !u.data[0] || u.data[0][idx] == null) {
              onHoverVal(chIdx, null, null);
            } else {
              const tVal = Number(u.data[0][idx]);
              const yVal = u.data[1]?.[idx] != null ? Number(u.data[1][idx]) : null;
              onHoverVal(chIdx, yVal, tVal);
            }
          },
        ],
        draw: [
          (u) => {
            if (isRawRef.current) {
              drawSampleDots(u, [1]);
            }
            drawSegments(
              u,
              anchorSecRef.current,
              useAppStore.getState().segments,
              theme === "dark"
            );

            if (measureModeRef.current) {
              drawAbCursors(u, anchorSecRef.current, cursorARef.current, cursorBRef.current);
            }
          },
        ],
      },
      scales: {
        x: { time: false, auto: false, min: -windowRef.current, max: 0 },
        y: { auto: false, min: initialSlice.yMin - initPad, max: initialSlice.yMax + initPad },
      },
      axes: [
        {
          stroke: textColor,
          grid: { stroke: gridColor, width: 1 },
          ticks: { stroke: gridColor, width: 1 },
          size: 20,
          font: axisFont,
          values: (_u, splits) =>
            splits.map((v) => (Math.abs(v) < 1e-4 ? "0s" : `${v.toFixed(1)}s`)),
        },
        {
          stroke: textColor,
          grid: { stroke: gridColor, width: 1 },
          ticks: { stroke: gridColor, width: 1 },
          size: 46,
          font: axisFont,
        },
      ],
      series: [
        { label: "Time" },
        { label, stroke: strokeColor, width: 1.5, points: { show: false } },
      ],
    };

    const u = new uPlot(opts, initialSlice.data, el);
    plotRef.current = u;

    const updateFromBus = () => {
      const plot = plotRef.current;
      if (!plot) return;
      const win = windowRef.current;
      const slice = telemetryBus.extractWindow(
        win,
        [chIdx],
        [true],
        Math.min(720, Math.max(180, Math.floor(widthRef.current / 2))),
        frozenEndRef.current ?? undefined
      );
      anchorSecRef.current = slice.anchorLatestSec;
      isRawRef.current = slice.isRawSamples;
      const span = Math.max(0.5, slice.yMax - slice.yMin);
      const pad = span * 0.14;
      plot.batch(() => {
        plot.setData(slice.data);
        plot.setScale("x", { min: -win, max: 0 });
        plot.setScale("y", { min: slice.yMin - pad, max: slice.yMax + pad });
      });
    };

    const unsub = telemetryBus.subscribe(updateFromBus);

    let panning = false;
    let panStartX = 0;
    let panStartEnd = 0;

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || measureModeRef.current) return;
      panning = true;
      panStartX = e.clientX;
      panStartEnd = frozenEndRef.current ?? telemetryBus.getLatestTimestampSec();
      el.setPointerCapture(e.pointerId);
    };

    const onPointerMove = (e: PointerEvent) => {
      if (!panning || !telemetryBus.hasData()) return;
      const dx = e.clientX - panStartX;
      const dt = -(dx / Math.max(120, widthRef.current)) * windowRef.current;
      const liveLatest = telemetryBus.getLatestTimestampSec();
      const oldest = telemetryBus.getOldestTimestampSec();
      const clamped = Math.min(liveLatest, Math.max(oldest, panStartEnd + dt));
      onFreezeAndPan(clamped >= liveLatest - 0.02 ? null : clamped);
    };

    const onPointerUp = (e: PointerEvent) => {
      if (!panning) return;
      panning = false;
      try {
        el.releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    };

    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (!telemetryBus.hasData()) return;
      const curWin = windowRef.current;
      const factor = e.deltaY < 0 ? 0.8 : 1.25;
      const nextWin = Math.min(240, Math.max(0.05, curWin * factor));
      const rect = el.getBoundingClientRect();
      const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left - 46) / Math.max(80, rect.width - 52)));
      const anchor = frozenEndRef.current ?? telemetryBus.getLatestTimestampSec();
      const cursorAbs = anchor - (1 - ratio) * curWin;
      const liveLatest = telemetryBus.getLatestTimestampSec();
      const oldest = telemetryBus.getOldestTimestampSec();
      const nextEnd = Math.min(liveLatest, Math.max(oldest, cursorAbs + (1 - ratio) * nextWin));
      onZoomX(nextWin, nextEnd >= liveLatest - 0.02 && frozenEndRef.current === null ? null : nextEnd);
    };

    const onClick = () => {
      if (!measureModeRef.current || !plotRef.current) return;
      const idx = plotRef.current.cursor.idx;
      if (idx == null || !plotRef.current.data[0]?.[idx]) return;
      const relT = Number(plotRef.current.data[0][idx]);
      if (Number.isFinite(relT)) {
        onPlaceCursor(anchorSecRef.current + relT);
      }
    };

    const onDblClick = () => onResetLive();

    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("pointermove", onPointerMove);
    el.addEventListener("pointerup", onPointerUp);
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("click", onClick);
    el.addEventListener("dblclick", onDblClick);

    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry || !plotRef.current) return;
      const w = Math.floor(entry.contentRect.width);
      const h = Math.floor(entry.contentRect.height);
      if (w > 40 && h > 40) {
        widthRef.current = w;
        plotRef.current.setSize({ width: w, height: h });
      }
    });
    ro.observe(el);

    return () => {
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("pointermove", onPointerMove);
      el.removeEventListener("pointerup", onPointerUp);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("click", onClick);
      el.removeEventListener("dblclick", onDblClick);
      unsub();
      ro.disconnect();
      u.destroy();
      plotRef.current = null;
    };
  }, [
    chIdx,
    label,
    syncKey,
    theme,
    dpr,
    windowRef,
    frozenEndRef,
    measureModeRef,
    cursorARef,
    cursorBRef,
    onFreezeAndPan,
    onZoomX,
    onPlaceCursor,
    onHoverVal,
    onResetLive,
  ]);

  useEffect(() => {
    const plot = plotRef.current;
    if (!plot) return;
    const win = windowRef.current;
    const slice = telemetryBus.extractWindow(
      win,
      [chIdx],
      [true],
      Math.min(720, Math.max(180, Math.floor(widthRef.current / 2))),
      frozenEndRef.current ?? undefined
    );
    anchorSecRef.current = slice.anchorLatestSec;
    isRawRef.current = slice.isRawSamples;
    const span = Math.max(0.5, slice.yMax - slice.yMin);
    const pad = span * 0.14;
    plot.batch(() => {
      plot.setData(slice.data);
      plot.setScale("x", { min: -win, max: 0 });
      plot.setScale("y", { min: slice.yMin - pad, max: slice.yMax + pad });
    });
  }, [refreshTick, chIdx, windowRef, frozenEndRef]);

  return (
    <div className="flex-1 min-h-[72px] relative border-b last:border-b-0 border-[var(--border-subtle)]/70">
      <div className="absolute left-13 top-1 z-10 inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-[var(--bg-card)]/85 border border-[var(--border-subtle)] text-[10px] font-num pointer-events-none">
        <span
          className="w-1.5 h-1.5 rounded-full"
          style={{ backgroundColor: `var(${getChannelColorVar(chIdx)})` }}
        />
        <span className="text-[var(--text-secondary)]">{label}</span>
        {unit && <span className="text-[var(--text-muted)]">{unit}</span>}
      </div>
      <div ref={elRef} className="w-full h-full" />
    </div>
  );
}

const DEFAULT_SCOPE_CHANNELS = [0, 1, 2];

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
  const anchorSecRef = useRef<number>(0);
  const isRawRef = useRef<boolean>(false);
  const yBoundsRef = useRef<{
    min: number;
    max: number;
    shrinkFrames: number;
  } | null>(null);
  const y2BoundsRef = useRef<{
    min: number;
    max: number;
    shrinkFrames: number;
  } | null>(null);

  const dpr = useDevicePixelRatio();
  const theme = useAppStore((s) => s.theme);
  const connected = useAppStore((s) => s.connected);
  const connect = useAppStore((s) => s.connect);
  const clearWaveform = useAppStore((s) => s.clearWaveform);
  const paused = useAppStore((s) => s.paused);
  const channelCount = useAppStore((s) => s.channelCount);
  const channelAliases = useAppStore((s) => s.channelAliases);
  const channelUnits = useAppStore((s) => s.channelUnits);
  const derivedChannels = useAppStore((s) => s.derivedChannels);
  const boundChannels =
    useAppStore(
      (s) => s.widgets[scopeId]?.scopeChannels ?? s.scopeBindings[scopeId]
    ) ?? DEFAULT_SCOPE_CHANNELS;
  const toggleScopeChannel = useAppStore((s) => s.toggleScopeChannel);
  const saveExport = useAppStore((s) => s.saveExport);
  const segments = useAppStore((s) => s.segments);
  const segmentFocusRequest = useAppStore((s) => s.segmentFocusRequest);
  const createRangeSegment = useAppStore((s) => s.createRangeSegment);
  const openExportModal = useAppStore((s) => s.openExportModal);

  const segmentsRef = useRef<DataSegment[]>(segments);
  segmentsRef.current = segments;
  const themeRef = useRef(theme);
  themeRef.current = theme;

  const [presetWindowSec, setPresetWindowSec] = useState<TimebaseWindow>(5);
  const [viewWindowSec, setViewWindowSec] = useState<number>(5);
  const [frozenEndSec, setFrozenEndSec] = useState<number | null>(null);
  const [layoutMode, setLayoutMode] = useState<LayoutMode>("overlay");
  const [y2Map, setY2Map] = useState<Record<number, boolean>>({});
  const [yLocked, setYLocked] = useState<boolean>(false);
  const [hiddenMap, setHiddenMap] = useState<Record<number, boolean>>({});
  const [latestVals, setLatestVals] = useState<Record<number, number>>({});
  const [hoverVals, setHoverVals] = useState<Record<number, number> | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [triggerOpen, setTriggerOpen] = useState(false);
  const [triggerEdge, setTriggerEdge] = useState<TriggerEdge>("off");
  const [triggerChannel, setTriggerChannel] = useState<number>(0);
  const [triggerLevel, setTriggerLevel] = useState<number>(10);
  const [triggerState, setTriggerState] = useState<TriggerState>("idle");
  const [refreshTick, setRefreshTick] = useState(0);

  const [measureMode, setMeasureMode] = useState<boolean>(false);
  const [cursorA, setCursorA] = useState<CursorAnchor | null>(null);
  const [cursorB, setCursorB] = useState<CursorAnchor | null>(null);

  const viewWindowRef = useRef(viewWindowSec);
  viewWindowRef.current = viewWindowSec;
  const frozenEndRef = useRef(frozenEndSec);
  frozenEndRef.current = frozenEndSec;
  const yLockedRef = useRef(false);
  yLockedRef.current = yLocked;
  const measureModeRef = useRef(false);
  measureModeRef.current = measureMode;
  const cursorARef = useRef<CursorAnchor | null>(null);
  cursorARef.current = cursorA;
  const cursorBRef = useRef<CursorAnchor | null>(null);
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

  const bumpRefresh = () => setRefreshTick((t) => t + 1);

  const handleSetPresetWindow = (sec: TimebaseWindow) => {
    setPresetWindowSec(sec);
    viewWindowRef.current = sec;
    setViewWindowSec(sec);
    bumpRefresh();
  };

  const handleResetLive = () => {
    frozenEndRef.current = null;
    setFrozenEndSec(null);
    viewWindowRef.current = presetWindowSec;
    setViewWindowSec(presetWindowSec);
    yBoundsRef.current = null;
    y2BoundsRef.current = null;
    setYLocked(false);
    bumpRefresh();
  };

  const handleFreezeAndPan = (nextEndSec: number | null) => {
    frozenEndRef.current = nextEndSec;
    setFrozenEndSec(nextEndSec);
    bumpRefresh();
  };

  const handleZoomX = (nextWin: number, nextEndSec: number | null) => {
    viewWindowRef.current = nextWin;
    frozenEndRef.current = nextEndSec;
    setViewWindowSec(nextWin);
    setFrozenEndSec(nextEndSec);
    bumpRefresh();
  };

  const handlePlaceCursor = (absSec: number) => {
    const curA = cursorARef.current;
    const curB = cursorBRef.current;
    if (!curA || curB) {
      cursorARef.current = { absSec };
      cursorBRef.current = null;
      setCursorA({ absSec });
      setCursorB(null);
      if (frozenEndRef.current === null && telemetryBus.hasData()) {
        const freezeAt = anchorSecRef.current || telemetryBus.getLatestTimestampSec();
        frozenEndRef.current = freezeAt;
        setFrozenEndSec(freezeAt);
      }
    } else {
      cursorBRef.current = { absSec };
      setCursorB({ absSec });
    }
    bumpRefresh();
    plotRef.current?.redraw(false);
  };

  const handleChannelPillClick = (idx: number, e: React.MouseEvent) => {
    if (e.altKey) {
      const visibleOthers = boundChannels.filter((c) => c !== idx && !hiddenMap[c]);
      if (visibleOthers.length === 0 && !hiddenMap[idx]) {
        setHiddenMap({});
      } else {
        const next: Record<number, boolean> = {};
        for (const c of boundChannels) {
          next[c] = c !== idx;
        }
        setHiddenMap(next);
      }
      return;
    }
    setHiddenMap((prev) => ({ ...prev, [idx]: !prev[idx] }));
  };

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
  }, [measureMode, cursorA, cursorB, triggerEdge, triggerLevel]);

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
        .map((idx) => `${idx}:${hiddenMap[idx] ? 0 : 1}:${y2Map[idx] ? 2 : 1}`)
        .join(","),
    [boundChannels, hiddenMap, y2Map]
  );

  const hasY2 = useMemo(
    () => boundChannels.some((ch) => !hiddenMap[ch] && y2Map[ch]),
    [boundChannels, hiddenMap, y2Map]
  );

  // Main overlay uPlot effect
  useEffect(() => {
    if (layoutMode !== "overlay") return;
    const el = containerRef.current;
    if (!el) return;

    if (!yLockedRef.current) {
      yBoundsRef.current = null;
      y2BoundsRef.current = null;
    }

    const textColor = getCssVar("--text-muted", "#71717a");
    const gridColor = getCssVar("--grid-line", "rgba(255,255,255,0.055)");
    const axisFont = `11px ${CANVAS_SANS_FONT}`;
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
          scale: y2Map[chIdx] ? "y2" : "y",
          points: { show: false },
        };
      }),
    ];

    const initialW = Math.max(200, el.clientWidth);
    const initialH = Math.max(100, el.clientHeight);
    plotWidthRef.current = initialW;

    const curWin = viewWindowRef.current;
    const initialSlice = telemetryBus.extractWindow(
      curWin,
      boundChannels,
      visibleFlags,
      Math.min(720, Math.max(220, Math.floor(initialW / 2))),
      frozenEndRef.current ?? undefined
    );
    anchorSecRef.current = initialSlice.anchorLatestSec;
    isRawRef.current = initialSlice.isRawSamples;

    const computeAxisRange = (scaleKey: "y" | "y2", sliceData: uPlot.AlignedData) => {
      let lo = Infinity;
      let hi = -Infinity;
      for (let c = 0; c < boundChannels.length; c++) {
        if (hiddenMapRef.current[boundChannels[c]]) continue;
        const chScale = y2Map[boundChannels[c]] ? "y2" : "y";
        if (chScale !== scaleKey) continue;
        const arr = sliceData[c + 1];
        if (!arr) continue;
        for (let i = 0; i < arr.length; i++) {
          const v = arr[i];
          if (v != null && Number.isFinite(v)) {
            if (v < lo) lo = v;
            if (v > hi) hi = v;
          }
        }
      }
      if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { lo: -1, hi: 1 };
      return { lo, hi };
    };

    const r1 = computeAxisRange("y", initialSlice.data);
    const pad1 = Math.max(0.5, r1.hi - r1.lo) * 0.12;
    const initYMin = yBoundsRef.current?.min ?? r1.lo - pad1;
    const initYMax = yBoundsRef.current?.max ?? r1.hi + pad1;
    if (!yBoundsRef.current) {
      yBoundsRef.current = { min: initYMin, max: initYMax, shrinkFrames: 0 };
    }

    const r2 = computeAxisRange("y2", initialSlice.data);
    const pad2 = Math.max(0.5, r2.hi - r2.lo) * 0.12;
    const initY2Min = y2BoundsRef.current?.min ?? r2.lo - pad2;
    const initY2Max = y2BoundsRef.current?.max ?? r2.hi + pad2;
    if (hasY2 && !y2BoundsRef.current) {
      y2BoundsRef.current = { min: initY2Min, max: initY2Max, shrinkFrames: 0 };
    }

    const axes: uPlot.Axis[] = [
      {
        stroke: textColor,
        grid: { stroke: gridColor, width: 1 },
        ticks: { stroke: gridColor, width: 1 },
        font: axisFont,
        splits: (_u, _axisIdx, scaleMin, scaleMax) => {
          const step = (scaleMax - scaleMin) / 4;
          return [scaleMin, scaleMin + step, scaleMin + step * 2, scaleMin + step * 3, scaleMax];
        },
        values: (_u, splits) =>
          splits.map((v) => (Math.abs(v) < 1e-4 ? "0s" : `${v.toFixed(curWin < 1 ? 2 : 1)}s`)),
      },
      {
        scale: "y",
        stroke: textColor,
        grid: { stroke: gridColor, width: 1 },
        ticks: { stroke: gridColor, width: 1 },
        size: 48,
        font: axisFont,
      },
    ];
    if (hasY2) {
      axes.push({
        scale: "y2",
        side: 1,
        stroke: "#f59e0b",
        grid: { show: false },
        ticks: { stroke: "rgba(245,158,11,0.35)", width: 1 },
        size: 48,
        font: axisFont,
      });
    }

    const opts: uPlot.Options = {
      width: initialW,
      height: initialH,
      legend: { show: false },
      cursor: {
        sync: { key: syncKey },
        drag: { x: false, y: false },
      },
      hooks: {
        setCursor: [
          (u) => {
            const idx = u.cursor.idx;
            if (idx == null || !u.data[0] || u.data[0][idx] == null) {
              if (cursorRef.current) cursorRef.current.textContent = "Live";
              setHoverVals(null);
            } else {
              const val = Number(u.data[0][idx]);
              if (cursorRef.current) {
                cursorRef.current.textContent =
                  Math.abs(val) < 1e-4 ? "t = 0.000s" : `t = ${val.toFixed(3)}s`;
              }
              const map: Record<number, number> = {};
              const curBound = boundChannelsRef.current;
              for (let c = 0; c < curBound.length; c++) {
                const yv = u.data[c + 1]?.[idx];
                if (yv != null && Number.isFinite(yv)) {
                  map[curBound[c]] = Number(yv);
                }
              }
              setHoverVals(map);
            }
          },
        ],
        draw: [
          (u) => {
            if (isRawRef.current) {
              const idxs = boundChannelsRef.current.map((_, c) => c + 1);
              drawSampleDots(u, idxs);
            }

            const tcfg = triggerCfgRef.current;
            if (tcfg.edge !== "off") {
              const ctx = u.ctx;
              const { left, top, width, height } = u.bbox;
              const scaleKey = y2Map[tcfg.ch] ? "y2" : "y";
              const ty = u.valToPos(tcfg.level, scaleKey, true);
              if (Number.isFinite(ty) && ty >= top && ty <= top + height) {
                const dprVal = window.devicePixelRatio || 1;
                ctx.save();
                ctx.strokeStyle = "#f59e0b";
                ctx.lineWidth = Math.max(1, dprVal);
                ctx.setLineDash([5 * dprVal, 4 * dprVal]);
                ctx.beginPath();
                ctx.moveTo(left, ty);
                ctx.lineTo(left + width, ty);
                ctx.stroke();
                ctx.setLineDash([]);

                const tag = `T ${tcfg.level.toFixed(1)}`;
                ctx.font = `600 ${9.5 * dprVal}px ${CANVAS_SANS_FONT}`;
                const tw = ctx.measureText(tag).width + 8 * dprVal;
                const th = 14 * dprVal;
                const bx = left + width - tw - 2 * dprVal;
                const by = Math.max(top + 2 * dprVal, ty - th / 2);
                ctx.fillStyle = "rgba(245, 158, 11, 0.9)";
                ctx.fillRect(bx, by, tw, th);
                ctx.fillStyle = "#09090b";
                ctx.textAlign = "center";
                ctx.textBaseline = "middle";
                ctx.fillText(tag, bx + tw / 2, by + th / 2);
                ctx.restore();
              }
            }

            drawSegments(
              u,
              anchorSecRef.current,
              segmentsRef.current,
              themeRef.current === "dark"
            );

            if (measureModeRef.current) {
              drawAbCursors(u, anchorSecRef.current, cursorARef.current, cursorBRef.current);
            }
          },
        ],
      },
      scales: {
        x: { time: false, auto: false, min: -curWin, max: 0 },
        y: { auto: false, min: initYMin, max: initYMax },
        ...(hasY2 ? { y2: { auto: false, min: initY2Min, max: initY2Max } } : {}),
      },
      axes,
      series,
    };

    const u = new uPlot(opts, initialSlice.data, el);
    plotRef.current = u;

    const smoothScaleUpdate = (
      ref: React.MutableRefObject<{ min: number; max: number; shrinkFrames: number } | null>,
      lo: number,
      hi: number
    ) => {
      const rawSpan = Math.max(0.5, hi - lo);
      const pad = rawSpan * 0.12;
      const targetMin = lo - pad;
      const targetMax = hi + pad;
      const cur = ref.current;
      if (!cur) {
        ref.current = { min: targetMin, max: targetMax, shrinkFrames: 0 };
        return true;
      }
      if (lo < cur.min || hi > cur.max) {
        cur.min = Math.min(cur.min, targetMin);
        cur.max = Math.max(cur.max, targetMax);
        cur.shrinkFrames = 0;
        return true;
      }
      const curSpan = cur.max - cur.min;
      if (curSpan > 0 && rawSpan / curSpan < 0.58) {
        cur.shrinkFrames += 1;
        if (cur.shrinkFrames > 60) {
          const nextMin = cur.min * 0.85 + targetMin * 0.15;
          const nextMax = cur.max * 0.85 + targetMax * 0.15;
          if (Math.abs(nextMin - cur.min) > 1e-3 || Math.abs(nextMax - cur.max) > 1e-3) {
            cur.min = nextMin;
            cur.max = nextMax;
            return true;
          }
        }
      } else {
        cur.shrinkFrames = 0;
      }
      return false;
    };

    const drawFromBus = () => {
      const plot = plotRef.current;
      if (!plot) return;

      const win = viewWindowRef.current;
      const maxBuckets = Math.min(720, Math.max(220, Math.floor(plotWidthRef.current / 2)));
      const slice = telemetryBus.extractWindow(
        win,
        boundChannels,
        visibleFlags,
        maxBuckets,
        frozenEndRef.current ?? undefined
      );
      anchorSecRef.current = slice.anchorLatestSec;
      isRawRef.current = slice.isRawSamples;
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
          postTrigTargetTsRef.current = res.hitTsSec + win * 0.75;
          setTriggerState("post");
        }
      } else if (tcfg.state === "post" && !telemetryBus.paused) {
        const targetTs = postTrigTargetTsRef.current;
        if (targetTs !== null && telemetryBus.getLatestTimestampSec() >= targetTs) {
          postTrigTargetTsRef.current = null;
          setTriggerState("idle");
          frozenEndRef.current = targetTs;
          setFrozenEndSec(targetTs);
        }
      }

      let y1Changed = false;
      let y2Changed = false;
      if (!yLockedRef.current) {
        const b1 = computeAxisRange("y", slice.data);
        y1Changed = smoothScaleUpdate(yBoundsRef, b1.lo, b1.hi);
        if (hasY2) {
          const b2 = computeAxisRange("y2", slice.data);
          y2Changed = smoothScaleUpdate(y2BoundsRef, b2.lo, b2.hi);
        }
      }

      plot.batch(() => {
        plot.setData(slice.data);
        plot.setScale("x", { min: -win, max: 0 });
        if (y1Changed && yBoundsRef.current) {
          plot.setScale("y", { min: yBoundsRef.current.min, max: yBoundsRef.current.max });
        }
        if (hasY2 && y2Changed && y2BoundsRef.current) {
          plot.setScale("y2", { min: y2BoundsRef.current.min, max: y2BoundsRef.current.max });
        }
      });
    };

    let lastReadout = 0;
    const unsub = telemetryBus.subscribe(() => {
      drawFromBus();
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

    let dragMode: "none" | "pan" | "trigger" = "none";
    let panStartX = 0;
    let panStartEnd = 0;

    const onPointerDown = (e: PointerEvent) => {
      if (e.button !== 0 || !plotRef.current) return;
      const tcfg = triggerCfgRef.current;
      if (tcfg.edge !== "off") {
        const rect = el.getBoundingClientRect();
        const cssY = e.clientY - rect.top;
        const scaleKey = y2Map[tcfg.ch] ? "y2" : "y";
        const tyCss = plotRef.current.valToPos(tcfg.level, scaleKey, false) + plotRef.current.bbox.top / (window.devicePixelRatio || 1);
        if (Math.abs(cssY - tyCss) <= 10) {
          dragMode = "trigger";
          el.setPointerCapture(e.pointerId);
          return;
        }
      }
      if (!measureModeRef.current && telemetryBus.hasData()) {
        dragMode = "pan";
        panStartX = e.clientX;
        panStartEnd = frozenEndRef.current ?? telemetryBus.getLatestTimestampSec();
        el.setPointerCapture(e.pointerId);
      }
    };

    const onPointerMove = (e: PointerEvent) => {
      if (dragMode === "trigger" && plotRef.current) {
        const rect = el.getBoundingClientRect();
        const dprVal = window.devicePixelRatio || 1;
        const plotTop = plotRef.current.bbox.top / dprVal;
        const localY = e.clientY - rect.top - plotTop;
        const scaleKey = y2Map[triggerCfgRef.current.ch] ? "y2" : "y";
        const nextLevel = plotRef.current.posToVal(localY, scaleKey);
        if (Number.isFinite(nextLevel)) {
          const rounded = Number(nextLevel.toFixed(2));
          triggerCfgRef.current.level = rounded;
          setTriggerLevel(rounded);
        }
        return;
      }
      if (dragMode === "pan" && telemetryBus.hasData()) {
        const dx = e.clientX - panStartX;
        const dt = -(dx / Math.max(120, plotWidthRef.current)) * viewWindowRef.current;
        const liveLatest = telemetryBus.getLatestTimestampSec();
        const oldest = telemetryBus.getOldestTimestampSec();
        const clamped = Math.min(liveLatest, Math.max(oldest, panStartEnd + dt));
        const nextEnd = clamped >= liveLatest - 0.02 ? null : clamped;
        frozenEndRef.current = nextEnd;
        setFrozenEndSec(nextEnd);
        drawFromBus();
      }
    };

    const onPointerUp = (e: PointerEvent) => {
      if (dragMode !== "none") {
        dragMode = "none";
        try {
          el.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }
    };

    const onWheel = (e: WheelEvent) => {
      if (!plotRef.current) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const localX = e.clientX - rect.left;
      const dprVal = window.devicePixelRatio || 1;
      const plotTop = plotRef.current.bbox.top / dprVal;
      const localY = e.clientY - rect.top - plotTop;
      const factor = e.deltaY < 0 ? 0.8 : 1.25;

      if (e.shiftKey || localX < 50) {
        const curMin = yBoundsRef.current?.min ?? -1;
        const curMax = yBoundsRef.current?.max ?? 1;
        const anchorVal = plotRef.current.posToVal(localY, "y");
        const span = Math.max(1e-3, curMax - curMin);
        const ratio = Math.min(1, Math.max(0, (anchorVal - curMin) / span));
        const nextSpan = Math.max(1e-3, span * factor);
        const nextMin = anchorVal - ratio * nextSpan;
        const nextMax = anchorVal + (1 - ratio) * nextSpan;
        yBoundsRef.current = { min: nextMin, max: nextMax, shrinkFrames: 0 };
        yLockedRef.current = true;
        setYLocked(true);
        plotRef.current.setScale("y", { min: nextMin, max: nextMax });
        return;
      }

      if (!telemetryBus.hasData()) return;
      const curWin = viewWindowRef.current;
      const nextWin = Math.min(240, Math.max(0.05, curWin * factor));
      const ratio = Math.min(1, Math.max(0, (localX - 48) / Math.max(80, rect.width - 56)));
      const anchor = frozenEndRef.current ?? telemetryBus.getLatestTimestampSec();
      const cursorAbs = anchor - (1 - ratio) * curWin;
      const liveLatest = telemetryBus.getLatestTimestampSec();
      const oldest = telemetryBus.getOldestTimestampSec();
      const nextEnd = Math.min(liveLatest, Math.max(oldest, cursorAbs + (1 - ratio) * nextWin));
      const finalEnd = nextEnd >= liveLatest - 0.02 && frozenEndRef.current === null ? null : nextEnd;
      viewWindowRef.current = nextWin;
      frozenEndRef.current = finalEnd;
      setViewWindowSec(nextWin);
      setFrozenEndSec(finalEnd);
      drawFromBus();
    };

    const onClick = () => {
      if (!measureModeRef.current || !plotRef.current) return;
      const plot = plotRef.current;
      const idx = plot.cursor.idx;
      if (idx == null || !plot.data[0]?.[idx]) return;
      const relT = Number(plot.data[0][idx]);
      if (!Number.isFinite(relT)) return;
      handlePlaceCursor(anchorSecRef.current + relT);
    };

    const onDblClick = () => handleResetLive();

    el.addEventListener("pointerdown", onPointerDown);
    el.addEventListener("pointermove", onPointerMove);
    el.addEventListener("pointerup", onPointerUp);
    el.addEventListener("wheel", onWheel, { passive: false });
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

    return () => {
      el.removeEventListener("pointerdown", onPointerDown);
      el.removeEventListener("pointermove", onPointerMove);
      el.removeEventListener("pointerup", onPointerUp);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("click", onClick);
      el.removeEventListener("dblclick", onDblClick);
      unsub();
      ro.disconnect();
      u.destroy();
      plotRef.current = null;
    };
  }, [theme, dpr, layoutMode, seriesKey, hasY2, syncKey, boundChannels, channelAliases, derivedChannels, y2Map]);

  // Trigger overlay redraw when preset window / pan / zoom buttons change
  useEffect(() => {
    if (layoutMode !== "overlay" || !plotRef.current) return;
    const plot = plotRef.current;
    const win = viewWindowRef.current;
    const visibleFlags = boundChannels.map((chIdx) => !hiddenMap[chIdx]);
    const slice = telemetryBus.extractWindow(
      win,
      boundChannels,
      visibleFlags,
      Math.min(720, Math.max(220, Math.floor(plotWidthRef.current / 2))),
      frozenEndRef.current ?? undefined
    );
    anchorSecRef.current = slice.anchorLatestSec;
    isRawRef.current = slice.isRawSamples;
    plot.batch(() => {
      plot.setData(slice.data);
      plot.setScale("x", { min: -win, max: 0 });
    });
  }, [refreshTick, layoutMode, boundChannels, hiddenMap, segments]);

  useEffect(() => {
    if (!segmentFocusRequest) return;
    const span = Math.max(0.05, segmentFocusRequest.endSec - segmentFocusRequest.startSec);
    const pad = span * 0.06;
    const nextWin = Math.min(240, Math.max(0.05, span + pad * 2));
    const nextEnd = segmentFocusRequest.endSec + pad;
    viewWindowRef.current = nextWin;
    frozenEndRef.current = nextEnd;
    setViewWindowSec(nextWin);
    setFrozenEndSec(nextEnd);
    bumpRefresh();
  }, [segmentFocusRequest]);

  const rawIndices = Array.from({ length: channelCount }, (_, i) => i);
  const derivedIndices = derivedChannels
    .filter((d) => d.enabled)
    .map((d) => MAX_RAW_CHANNELS + d.id);
  const allSelectable = [...rawIndices, ...derivedIndices];
  const visibleChannels = boundChannels.filter((idx) => !hiddenMap[idx]);

  const triggerChannelOpts: SelectOption[] = allSelectable.map((idx) => ({
    value: String(idx),
    label: getChannelLabel(idx, channelAliases, derivedChannels),
    badge: idx >= MAX_RAW_CHANNELS ? "V" : undefined,
  }));

  const handleExportCsv = async () => {
    if (segments.length > 0) {
      openExportModal({ scope: "split_dir" });
      return;
    }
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
    y2BoundsRef.current = null;
    frozenEndRef.current = null;
    setFrozenEndSec(null);
    postTrigTargetTsRef.current = null;
    setTriggerState("idle");
    setCursorA(null);
    setCursorB(null);
    clearWaveform();
  };

  const liveLatestSec = telemetryBus.hasData() ? telemetryBus.getLatestTimestampSec() : 0;
  const frozenLagSec =
    frozenEndSec !== null ? Math.max(0, liveLatestSec - frozenEndSec) : 0;

  const rangeStats = useMemo(() => {
    if (!measureMode || !cursorA || !cursorB || visibleChannels.length === 0) return [];
    void refreshTick;
    return telemetryBus.computeRangeStats(visibleChannels, cursorA.absSec, cursorB.absSec);
  }, [measureMode, cursorA, cursorB, visibleChannels, refreshTick]);

  const dtMs = cursorA && cursorB ? Math.abs(cursorB.absSec - cursorA.absSec) * 1000 : null;
  const freqHz = dtMs && dtMs > 0.01 ? 1000 / dtMs : null;

  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 mb-1 border-b border-[var(--border-subtle)] shrink-0">
        <div className="flex flex-wrap items-center gap-1.5">
          {boundChannels.map((idx) => {
            const active = !hiddenMap[idx];
            const color = `var(${getChannelColorVar(idx)})`;
            const val = hoverVals?.[idx] ?? latestVals[idx] ?? 0;
            const unit = idx < MAX_RAW_CHANNELS ? channelUnits[idx]?.trim() : "";
            const isY2 = !!y2Map[idx];
            return (
              <button
                key={idx}
                type="button"
                onClick={(e) => handleChannelPillClick(idx, e)}
                title="点击显隐曲线 · Alt+点击独显 (Solo)"
                className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-num cursor-pointer transition select-none"
                style={{
                  borderColor: active
                    ? hoverVals && idx in hoverVals
                      ? "var(--accent)"
                      : "var(--border-strong)"
                    : "var(--border-subtle)",
                  backgroundColor: active ? "var(--bg-elevated)" : "transparent",
                  opacity: active ? 1 : 0.4,
                }}
              >
                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: color }} />
                <span className="text-[var(--text-secondary)]">
                  {getChannelLabel(idx, channelAliases, derivedChannels)}
                </span>
                {layoutMode === "overlay" && isY2 && (
                  <span className="text-[9px] text-[var(--warning)]">Y2</span>
                )}
                <span className="text-[var(--text-primary)] font-medium">
                  {val.toFixed(2)}
                </span>
                {unit && <span className="text-[10px] text-[var(--text-muted)]">{unit}</span>}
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
              <div className="absolute left-0 mt-1.5 w-60 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-[var(--shadow-popover)] p-1 z-50 space-y-0.5 max-h-64 overflow-y-auto">
                <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                  通道绑定与 Y1/Y2 坐标轴
                </div>
                {allSelectable.map((idx) => {
                  const bound = boundChannels.includes(idx);
                  const isY2 = !!y2Map[idx];
                  const color = `var(${getChannelColorVar(idx)})`;
                  return (
                    <div
                      key={idx}
                      className="flex items-center gap-1 px-1.5 py-0.5 rounded hover:bg-[var(--bg-elevated)]"
                    >
                      <button
                        type="button"
                        onClick={() => toggleScopeChannel(scopeId, idx)}
                        className="flex-1 flex items-center justify-between text-xs font-num cursor-pointer py-0.5"
                      >
                        <span className="flex items-center gap-2">
                          <span className="w-2 h-2 rounded-full" style={{ backgroundColor: color }} />
                          <span className="text-[var(--text-primary)]">
                            {getChannelLabel(idx, channelAliases, derivedChannels)}
                          </span>
                        </span>
                        {bound && <Check className="w-3.5 h-3.5 text-[var(--text-primary)]" />}
                      </button>
                      {bound && (
                        <button
                          type="button"
                          onClick={() =>
                            setY2Map((prev) => ({ ...prev, [idx]: !prev[idx] }))
                          }
                          title="切换左 Y1 / 右 Y2 坐标轴"
                          className="px-1.5 py-0.2 rounded border text-[9px] font-num cursor-pointer shrink-0"
                          style={{
                            borderColor: isY2 ? "var(--warning)" : "var(--border-subtle)",
                            color: isY2 ? "var(--warning)" : "var(--text-muted)",
                          }}
                        >
                          {isY2 ? "Y2" : "Y1"}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setLayoutMode((m) => (m === "overlay" ? "stacked" : "overlay"))}
            title={layoutMode === "overlay" ? "切换为同图分栏叠放 (Stacked Lanes)" : "切换为叠加模式"}
            className="h-6 inline-flex items-center gap-1 px-1.5 rounded border text-[10px] font-num cursor-pointer transition"
            style={{
              borderColor: layoutMode === "stacked" ? "var(--accent)" : "var(--border-subtle)",
              backgroundColor: layoutMode === "stacked" ? "var(--accent-soft)" : "var(--bg-canvas)",
              color: layoutMode === "stacked" ? "var(--accent)" : "var(--text-muted)",
            }}
          >
            {layoutMode === "stacked" ? <Rows3 className="w-3 h-3" /> : <Layers className="w-3 h-3" />}
            <span>{layoutMode === "stacked" ? "分栏" : "叠加"}</span>
          </button>

          <div ref={triggerRef} className="relative">
            <button
              type="button"
              onClick={() => setTriggerOpen((v) => !v)}
              title="边沿单次触发（支持拖拽图上虚线调整电平，仅冻结当前示波器）"
              className="h-6 inline-flex items-center gap-1 px-1.5 rounded border text-[10px] font-num cursor-pointer transition"
              style={{
                borderColor: triggerState !== "idle" ? "var(--warning)" : "var(--border-subtle)",
                backgroundColor: triggerState !== "idle" ? "var(--warning-soft)" : "var(--bg-canvas)",
                color: triggerState !== "idle" ? "var(--warning)" : "var(--text-muted)",
              }}
            >
              <Zap className="w-3 h-3" />
              <span>
                {triggerState === "post" ? "Post..." : triggerState === "armed" ? "Armed" : "Trig"}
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
                        borderColor: triggerEdge === edge ? "var(--border-strong)" : "var(--border-subtle)",
                        backgroundColor: triggerEdge === edge ? "var(--bg-elevated)" : "var(--bg-canvas)",
                        color: triggerEdge === edge ? "var(--text-primary)" : "var(--text-muted)",
                      }}
                    >
                      {edge === "off" ? "关闭" : edge === "rising" ? "↑ 上升沿" : "↓ 下降沿"}
                    </button>
                  ))}
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[var(--text-muted)] shrink-0">触发源</span>
                  <CustomSelect
                    value={String(triggerChannel)}
                    options={triggerChannelOpts}
                    onChange={(v) => setTriggerChannel(Number(v))}
                    className="w-32"
                    menuWidthClass="w-36"
                    align="right"
                  />
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-[var(--text-muted)]">阈值 Level</span>
                  <input
                    type="number"
                    step={0.5}
                    value={triggerLevel}
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      if (Number.isFinite(n)) setTriggerLevel(n);
                    }}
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
                    handleResetLive();
                    setTriggerState("armed");
                    setTriggerOpen(false);
                  }}
                  className="w-full py-1 rounded text-xs font-medium cursor-pointer"
                  style={{ backgroundColor: "var(--primary)", color: "var(--primary-fg)" }}
                >
                  {triggerState !== "idle" ? "取消触发等待" : "启动单次捕获 (Arm Single)"}
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setYLocked((v) => !v)}
            title={yLocked ? "已锁定 Y 轴量程 (Shift+滚轮也可缩放 Y)" : "锁定当前 Y 轴量程"}
            className="h-6 inline-flex items-center gap-1 px-1.5 rounded border text-[10px] font-num cursor-pointer transition"
            style={{
              borderColor: yLocked ? "var(--border-strong)" : "var(--border-subtle)",
              backgroundColor: yLocked ? "var(--bg-elevated)" : "var(--bg-canvas)",
              color: yLocked ? "var(--text-primary)" : "var(--text-muted)",
            }}
          >
            {yLocked ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
            <span>{yLocked ? "Lock Y" : "Auto Y"}</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setMeasureMode((v) => !v);
              setCursorA(null);
              setCursorB(null);
              bumpRefresh();
            }}
            title="双游标测量 (仅冻结当前示波器，显示全可见通道区间统计)"
            className="h-6 inline-flex items-center gap-1 px-1.5 rounded border text-[10px] font-num cursor-pointer transition"
            style={{
              borderColor: measureMode ? "var(--border-strong)" : "var(--border-subtle)",
              backgroundColor: measureMode ? "var(--bg-elevated)" : "var(--bg-canvas)",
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
              const active = Math.abs(viewWindowSec - sec) < 0.05;
              return (
                <button
                  key={sec}
                  type="button"
                  onClick={() => handleSetPresetWindow(sec)}
                  className="px-1.5 py-0.2 rounded cursor-pointer transition"
                  style={{
                    backgroundColor: active ? "var(--bg-elevated)" : "transparent",
                    color: active ? "var(--text-primary)" : "var(--text-muted)",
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
            {viewWindowSec < 1 ? `${Math.round(viewWindowSec * 1000)}ms` : `${viewWindowSec.toFixed(viewWindowSec % 1 === 0 ? 0 : 1)}s`}
          </span>
        </div>
      </div>

      {measureMode && (
        <div className="flex flex-col gap-1 px-2 py-1 mb-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] font-num text-[var(--text-secondary)] shrink-0">
          <div className="flex items-center justify-between gap-2">
            <span>
              {!cursorA
                ? "点击波形放置游标 A (仅冻结当前示波器，后台持续缓存)"
                : !cursorB
                ? `A @ ${cursorA.absSec.toFixed(3)}s · 点击放置游标 B`
                : `Δt = ${dtMs?.toFixed(2)} ms · f = ${freqHz ? `${freqHz.toFixed(2)} Hz` : "--"}`}
            </span>
            {(cursorA || cursorB) && (
              <div className="flex items-center gap-2">
                {cursorA && cursorB && (
                  <button
                    type="button"
                    onClick={() =>
                      createRangeSegment(cursorA.absSec * 1000, cursorB.absSec * 1000)
                    }
                    className="px-1.5 py-0.2 rounded border border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[10px] text-[var(--accent)] cursor-pointer"
                  >
                    存为片段
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setCursorA(null);
                    setCursorB(null);
                    bumpRefresh();
                  }}
                  className="text-[10px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  清除游标
                </button>
              </div>
            )}
          </div>
          {rangeStats.length > 0 && (
            <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px]">
              {rangeStats.map((st) => (
                <span key={st.chIdx} className="inline-flex items-center gap-1">
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: `var(${getChannelColorVar(st.chIdx)})` }}
                  />
                  <span className="text-[var(--text-primary)]">
                    {getChannelLabel(st.chIdx, channelAliases, derivedChannels)}
                  </span>
                  <span className="text-[var(--text-muted)]">
                    Δy={st.dy.toFixed(3)} · RMS={st.rms.toFixed(3)} · Vpp={st.vpp.toFixed(3)}
                  </span>
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="flex-1 min-h-0 w-full relative overflow-hidden">
        {layoutMode === "overlay" ? (
          <div ref={containerRef} className="w-full h-full" />
        ) : (
          <div className="w-full h-full flex flex-col">
            {visibleChannels.map((chIdx) => (
              <StackedLane
                key={chIdx}
                chIdx={chIdx}
                label={getChannelLabel(chIdx, channelAliases, derivedChannels)}
                unit={chIdx < MAX_RAW_CHANNELS ? channelUnits[chIdx]?.trim() || "" : ""}
                syncKey={syncKey}
                theme={theme}
                dpr={dpr}
                windowRef={viewWindowRef}
                frozenEndRef={frozenEndRef}
                measureModeRef={measureModeRef}
                cursorARef={cursorARef}
                cursorBRef={cursorBRef}
                onFreezeAndPan={handleFreezeAndPan}
                onZoomX={handleZoomX}
                onPlaceCursor={handlePlaceCursor}
                onHoverVal={(c, v, relT) => {
                  if (v == null || relT == null) {
                    setHoverVals(null);
                  } else {
                    setHoverVals((prev) => ({ ...(prev ?? {}), [c]: v }));
                    if (cursorRef.current) {
                      cursorRef.current.textContent =
                        Math.abs(relT) < 1e-4 ? "t = 0.000s" : `t = ${relT.toFixed(3)}s`;
                    }
                  }
                }}
                onResetLive={handleResetLive}
                refreshTick={refreshTick}
              />
            ))}
          </div>
        )}

        {frozenEndSec !== null && (
          <button
            type="button"
            onClick={handleResetLive}
            className="absolute right-3 top-2 z-20 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-[var(--accent)]/60 bg-[var(--bg-elevated)]/95 text-[11px] font-num text-[var(--accent)] shadow hover:bg-[var(--accent-soft)] cursor-pointer transition"
          >
            <Radio className="w-3 h-3" />
            <span>
              {frozenLagSec > 0.05 ? `已回溯 -${frozenLagSec.toFixed(1)}s` : "已冻结视图"} · 回到实时
            </span>
          </button>
        )}

        {boundChannels.length === 0 ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-[var(--bg-card)]/80">
            <span className="text-xs text-[var(--text-secondary)]">尚未绑定任何通道</span>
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
                  支持滚轮缩放 · 拖拽回溯 · 分栏叠放 · 固定时基不闪烁
                </div>
              </div>
              <button
                type="button"
                onClick={() => void connect()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer transition hover:opacity-90"
                style={{ backgroundColor: "var(--primary)", color: "var(--primary-fg)" }}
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
