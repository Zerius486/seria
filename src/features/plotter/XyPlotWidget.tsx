import { useEffect, useRef, useState } from "react";
import { Eraser, Lock, Unlock } from "lucide-react";
import { CustomSelect, type SelectOption } from "../../components/ui/CustomSelect";
import { t } from "../../lib/i18n";
import {
  getChannelColorVar,
  getChannelLabel,
  MAX_RAW_CHANNELS,
  telemetryBus,
} from "../../lib/telemetryBus";
import { CANVAS_SANS_FONT, useDevicePixelRatio } from "../../lib/useDevicePixelRatio";
import { useAppStore } from "../../stores/useAppStore";
import type { XyPlotConfig } from "../../types/telemetry";

const DEFAULT_XY_CONFIG: XyPlotConfig = {
  xCh: 0,
  yCh: 1,
  trailPoints: 1500,
  equalAspect: true,
  showFade: true,
  lockRange: false,
};

const TRAIL_OPTIONS: SelectOption[] = [
  { value: "300", label: "300 pts" },
  { value: "800", label: "800 pts" },
  { value: "1500", label: "1.5k pts" },
  { value: "4000", label: "4k pts" },
  { value: "10000", label: "10k pts" },
];

export function XyPlotWidget({ widgetId }: { widgetId: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1 });
  const clearSeqRef = useRef(0);
  const lockedRangeRef = useRef<{ minX: number; maxX: number; minY: number; maxY: number } | null>(
    null
  );

  const locale = useAppStore((s) => s.locale);
  const theme = useAppStore((s) => s.theme);
  const dpr = useDevicePixelRatio();
  const channelCount = useAppStore((s) => s.channelCount);
  const channelAliases = useAppStore((s) => s.channelAliases);
  const channelUnits = useAppStore((s) => s.channelUnits);
  const derivedChannels = useAppStore((s) => s.derivedChannels);
  const widget = useAppStore((s) => s.widgets[widgetId]);
  const updateWidgetConfig = useAppStore((s) => s.updateWidgetConfig);

  const cfg: XyPlotConfig = widget?.xyConfig ?? DEFAULT_XY_CONFIG;
  const [readout, setReadout] = useState({ x: 0, y: 0, r: 0, deg: 0 });

  const updateCfg = (partial: Partial<XyPlotConfig>) => {
    const next: XyPlotConfig = { ...cfg, ...partial };
    updateWidgetConfig(widgetId, { xyConfig: next });
  };

  const channelOptions: SelectOption[] = [
    ...Array.from({ length: Math.max(channelCount, cfg.xCh + 1, cfg.yCh + 1) }, (_, i) => ({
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

  useEffect(() => {
    if (!cfg.lockRange) {
      lockedRangeRef.current = null;
    } else if (
      cfg.rangeMinX !== undefined &&
      cfg.rangeMaxX !== undefined &&
      cfg.rangeMinY !== undefined &&
      cfg.rangeMaxY !== undefined
    ) {
      lockedRangeRef.current = {
        minX: cfg.rangeMinX,
        maxX: cfg.rangeMaxX,
        minY: cfg.rangeMinY,
        maxY: cfg.rangeMaxY,
      };
    }
  }, [cfg.lockRange, cfg.rangeMinX, cfg.rangeMaxX, cfg.rangeMinY, cfg.rangeMaxY]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const getVar = (k: string, fb: string) =>
      getComputedStyle(document.documentElement).getPropertyValue(k).trim() || fb;

    const syncSize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 20) return false;
      const curDpr = window.devicePixelRatio || dpr || 1;
      const pw = Math.round(rect.width * curDpr);
      const ph = Math.round(rect.height * curDpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      sizeRef.current = { w: rect.width, h: rect.height, dpr: curDpr };
      return true;
    };

    const draw = () => {
      if (sizeRef.current.w < 20 || sizeRef.current.h < 20) {
        if (!syncSize()) return;
      }
      const { w, h, dpr: curDpr } = sizeRef.current;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.setTransform(curDpr, 0, 0, curDpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const padL = 44;
      const padR = 14;
      const padT = 12;
      const padB = 26;
      const plotW = Math.max(20, w - padL - padR);
      const plotH = Math.max(20, h - padT - padB);

      const gridColor = getVar("--grid-line", "rgba(128,128,128,0.12)");
      const axisColor = getVar("--border-strong", "rgba(128,128,128,0.3)");
      const textColor = getVar("--text-muted", "#71717a");
      const strokeColor = getVar(getChannelColorVar(cfg.yCh), "#0284c7");
      const headColor = getVar(getChannelColorVar(cfg.xCh), "#059669");

      const curSeq = telemetryBus.getSampleSeq();
      const maxPts = Math.max(10, Math.min(cfg.trailPoints, Math.max(0, curSeq - clearSeqRef.current)));
      const { xs, ys, count } = telemetryBus.getRecentPairs(cfg.xCh, cfg.yCh, maxPts);

      let minX = -1;
      let maxX = 1;
      let minY = -1;
      let maxY = 1;

      if (cfg.lockRange && lockedRangeRef.current) {
        ({ minX, maxX, minY, maxY } = lockedRangeRef.current);
      } else if (count > 0) {
        let loX = Infinity;
        let hiX = -Infinity;
        let loY = Infinity;
        let hiY = -Infinity;
        for (let i = 0; i < count; i++) {
          const xv = xs[i];
          const yv = ys[i];
          if (xv < loX) loX = xv;
          if (xv > hiX) hiX = xv;
          if (yv < loY) loY = yv;
          if (yv > hiY) hiY = yv;
        }
        const spanX = Math.max(0.2, hiX - loX);
        const spanY = Math.max(0.2, hiY - loY);
        minX = loX - spanX * 0.14;
        maxX = hiX + spanX * 0.14;
        minY = loY - spanY * 0.14;
        maxY = hiY + spanY * 0.14;
      }

      if (cfg.equalAspect) {
        const cx = (minX + maxX) / 2;
        const cy = (minY + maxY) / 2;
        const scale = Math.max((maxX - minX) / plotW, (maxY - minY) / plotH);
        const halfX = (plotW * scale) / 2;
        const halfY = (plotH * scale) / 2;
        minX = cx - halfX;
        maxX = cx + halfX;
        minY = cy - halfY;
        maxY = cy + halfY;
      }

      if (!cfg.lockRange && count > 0) {
        lockedRangeRef.current = { minX, maxX, minY, maxY };
      }

      const toPxX = (v: number) => padL + ((v - minX) / Math.max(1e-9, maxX - minX)) * plotW;
      const toPxY = (v: number) => padT + plotH - ((v - minY) / Math.max(1e-9, maxY - minY)) * plotH;

      // Grid lines & ticks
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      ctx.font = `10px ${CANVAS_SANS_FONT}`;
      ctx.fillStyle = textColor;

      const ticks = 4;
      ctx.beginPath();
      for (let i = 0; i <= ticks; i++) {
        const ratio = i / ticks;
        const gx = padL + ratio * plotW;
        const gy = padT + ratio * plotH;
        ctx.moveTo(gx, padT);
        ctx.lineTo(gx, padT + plotH);
        ctx.moveTo(padL, gy);
        ctx.lineTo(padL + plotW, gy);
      }
      ctx.stroke();

      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      for (let i = 0; i <= ticks; i++) {
        const ratio = i / ticks;
        const val = minX + ratio * (maxX - minX);
        ctx.fillText(val.toFixed(Math.abs(maxX - minX) < 4 ? 2 : 1), padL + ratio * plotW, padT + plotH + 5);
      }

      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      for (let i = 0; i <= ticks; i++) {
        const ratio = i / ticks;
        const val = maxY - ratio * (maxY - minY);
        ctx.fillText(val.toFixed(Math.abs(maxY - minY) < 4 ? 2 : 1), padL - 6, padT + ratio * plotH);
      }

      // Origin crosshair
      ctx.save();
      ctx.strokeStyle = axisColor;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      if (minX <= 0 && maxX >= 0) {
        const zx = toPxX(0);
        ctx.moveTo(zx, padT);
        ctx.lineTo(zx, padT + plotH);
      }
      if (minY <= 0 && maxY >= 0) {
        const zy = toPxY(0);
        ctx.moveTo(padL, zy);
        ctx.lineTo(padL + plotW, zy);
      }
      ctx.stroke();
      ctx.restore();

      // Plot frame
      ctx.strokeStyle = axisColor;
      ctx.strokeRect(padL, padT, plotW, plotH);

      // Trajectory with optional persistence fade
      if (count >= 2) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(padL, padT, plotW, plotH);
        ctx.clip();
        ctx.lineJoin = "round";
        ctx.lineCap = "round";

        if (cfg.showFade) {
          const bands = 8;
          const chunk = Math.max(2, Math.floor(count / bands));
          for (let b = 0; b < bands; b++) {
            const start = Math.max(0, b * chunk - 1);
            const end = b === bands - 1 ? count - 1 : Math.min(count - 1, (b + 1) * chunk);
            if (end <= start) continue;
            const alpha = 0.12 + 0.88 * ((b + 1) / bands);
            ctx.globalAlpha = alpha;
            ctx.strokeStyle = strokeColor;
            ctx.lineWidth = b === bands - 1 ? 2 : 1.4;
            ctx.beginPath();
            ctx.moveTo(toPxX(xs[start]), toPxY(ys[start]));
            for (let i = start + 1; i <= end; i++) {
              ctx.lineTo(toPxX(xs[i]), toPxY(ys[i]));
            }
            ctx.stroke();
          }
          ctx.globalAlpha = 1;
        } else {
          ctx.strokeStyle = strokeColor;
          ctx.lineWidth = 1.6;
          ctx.beginPath();
          ctx.moveTo(toPxX(xs[0]), toPxY(ys[0]));
          for (let i = 1; i < count; i++) {
            ctx.lineTo(toPxX(xs[i]), toPxY(ys[i]));
          }
          ctx.stroke();
        }

        // Latest head marker
        const lx = xs[count - 1];
        const ly = ys[count - 1];
        const px = toPxX(lx);
        const py = toPxY(ly);
        ctx.fillStyle = headColor;
        ctx.beginPath();
        ctx.arc(px, py, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = getVar("--bg-card", "#ffffff");
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();

        const r = Math.hypot(lx, ly);
        const deg = (Math.atan2(ly, lx) * 180) / Math.PI;
        setReadout({ x: lx, y: ly, r, deg });
      }
    };

    const ro = new ResizeObserver(() => {
      syncSize();
      draw();
    });
    ro.observe(canvas);
    syncSize();
    draw();

    const unsub = telemetryBus.subscribe(draw);
    return () => {
      unsub();
      ro.disconnect();
    };
  }, [cfg.xCh, cfg.yCh, cfg.trailPoints, cfg.equalAspect, cfg.showFade, cfg.lockRange, theme, dpr]);

  const xLabel = getChannelLabel(cfg.xCh, channelAliases, derivedChannels);
  const yLabel = getChannelLabel(cfg.yCh, channelAliases, derivedChannels);
  const xUnit = cfg.xCh < MAX_RAW_CHANNELS ? channelUnits[cfg.xCh]?.trim() ?? "" : "";
  const yUnit = cfg.yCh < MAX_RAW_CHANNELS ? channelUnits[cfg.yCh]?.trim() ?? "" : "";

  return (
    <div className="flex flex-col h-full min-h-0 gap-1.5 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-1.5 pb-1.5 border-b border-[var(--border-subtle)] shrink-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-[10px] text-[var(--text-muted)]">X</span>
          <CustomSelect
            value={String(cfg.xCh)}
            options={channelOptions}
            onChange={(v) => updateCfg({ xCh: Number(v) })}
            className="w-[82px]"
            menuWidthClass="w-36"
          />
          <span className="text-[10px] text-[var(--text-muted)]">Y</span>
          <CustomSelect
            value={String(cfg.yCh)}
            options={channelOptions}
            onChange={(v) => updateCfg({ yCh: Number(v) })}
            className="w-[82px]"
            menuWidthClass="w-36"
          />
          <CustomSelect
            value={String(cfg.trailPoints)}
            options={TRAIL_OPTIONS}
            onChange={(v) => updateCfg({ trailPoints: Number(v) })}
            className="w-[74px]"
            menuWidthClass="w-28"
          />
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => updateCfg({ equalAspect: !cfg.equalAspect })}
            className="h-6 px-1.5 rounded border text-[10px] font-num cursor-pointer"
            style={{
              borderColor: cfg.equalAspect ? "var(--accent)" : "var(--border-subtle)",
              backgroundColor: cfg.equalAspect ? "var(--accent-soft)" : "var(--bg-canvas)",
              color: cfg.equalAspect ? "var(--accent)" : "var(--text-muted)",
            }}
          >
            {t(locale, "xy.equalAspect")}
          </button>
          <button
            type="button"
            onClick={() => updateCfg({ showFade: !cfg.showFade })}
            className="h-6 px-1.5 rounded border text-[10px] cursor-pointer"
            style={{
              borderColor: cfg.showFade ? "var(--accent)" : "var(--border-subtle)",
              backgroundColor: cfg.showFade ? "var(--accent-soft)" : "var(--bg-canvas)",
              color: cfg.showFade ? "var(--accent)" : "var(--text-muted)",
            }}
          >
            {t(locale, "xy.fade")}
          </button>
          <button
            type="button"
            onClick={() => {
              if (!cfg.lockRange && lockedRangeRef.current) {
                const { minX, maxX, minY, maxY } = lockedRangeRef.current;
                updateCfg({
                  lockRange: true,
                  rangeMinX: minX,
                  rangeMaxX: maxX,
                  rangeMinY: minY,
                  rangeMaxY: maxY,
                });
              } else {
                updateCfg({ lockRange: !cfg.lockRange });
              }
            }}
            title={t(locale, "xy.lock")}
            className="h-6 w-6 flex items-center justify-center rounded border text-[10px] cursor-pointer"
            style={{
              borderColor: cfg.lockRange ? "var(--warning)" : "var(--border-subtle)",
              backgroundColor: cfg.lockRange ? "var(--warning-soft)" : "var(--bg-canvas)",
              color: cfg.lockRange ? "var(--warning)" : "var(--text-muted)",
            }}
          >
            {cfg.lockRange ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
          </button>
          <button
            type="button"
            onClick={() => {
              clearSeqRef.current = telemetryBus.getSampleSeq();
            }}
            title={t(locale, "xy.clear")}
            className="h-6 w-6 flex items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <Eraser className="w-3 h-3" />
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] font-num text-[var(--text-secondary)] shrink-0">
        <span>
          {xLabel}: <strong className="text-[var(--text-primary)]">{readout.x.toFixed(3)}</strong>
          {xUnit ? ` ${xUnit}` : ""}
        </span>
        <span>
          {yLabel}: <strong className="text-[var(--text-primary)]">{readout.y.toFixed(3)}</strong>
          {yUnit ? ` ${yUnit}` : ""}
        </span>
        <span>
          r: <strong className="text-[var(--text-primary)]">{readout.r.toFixed(3)}</strong>
        </span>
        <span>
          θ: <strong className="text-[var(--text-primary)]">{readout.deg.toFixed(1)}°</strong>
        </span>
      </div>

      <div className="flex-1 min-h-0 relative">
        <canvas ref={canvasRef} className="w-full h-full block" />
      </div>
    </div>
  );
}
