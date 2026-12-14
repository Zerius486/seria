import { useEffect, useRef, useState } from "react";
import { CustomSelect, type SelectOption } from "../../components/ui/CustomSelect";
import { getChannelLabel, telemetryBus } from "../../lib/telemetryBus";
import { useAppStore } from "../../stores/useAppStore";
import type { AttitudeMode } from "../../types/telemetry";

const MODE_OPTIONS: SelectOption[] = [
  { value: "euler_deg", label: "Euler (deg)" },
  { value: "euler_rad", label: "Euler (rad)" },
  { value: "quat", label: "Quat (w,x,y,z)" },
];

type Vec3 = [number, number, number];

function rotateByEuler(v: Vec3, roll: number, pitch: number, yaw: number): Vec3 {
  const [x0, y0, z0] = v;
  const cr = Math.cos(roll), sr = Math.sin(roll);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cy = Math.cos(yaw), sy = Math.sin(yaw);

  const y1 = y0 * cr - z0 * sr;
  const z1 = y0 * sr + z0 * cr;
  const x1 = x0;

  const x2 = x1 * cp + z1 * sp;
  const z2 = -x1 * sp + z1 * cp;
  const y2 = y1;

  return [x2 * cy - y2 * sy, x2 * sy + y2 * cy, z2];
}

function quatToEuler(w: number, x: number, y: number, z: number): [number, number, number] {
  const norm = Math.hypot(w, x, y, z) || 1;
  w /= norm; x /= norm; y /= norm; z /= norm;
  const sinr = 2 * (w * x + y * z);
  const cosr = 1 - 2 * (x * x + y * y);
  const roll = Math.atan2(sinr, cosr);

  const sinp = 2 * (w * y - z * x);
  const pitch = Math.abs(sinp) >= 1 ? Math.sign(sinp) * (Math.PI / 2) : Math.asin(sinp);

  const siny = 2 * (w * z + x * y);
  const cosy = 1 - 2 * (y * y + z * z);
  const yaw = Math.atan2(siny, cosy);
  return [roll, pitch, yaw];
}

const CUBE_VERTS: Vec3[] = [
  [-1, -0.7, -0.35],
  [1, -0.7, -0.35],
  [1, 0.7, -0.35],
  [-1, 0.7, -0.35],
  [-1, -0.7, 0.35],
  [1, -0.7, 0.35],
  [1, 0.7, 0.35],
  [-1, 0.7, 0.35],
];

const CUBE_EDGES: [number, number][] = [
  [0, 1], [1, 2], [2, 3], [3, 0],
  [4, 5], [5, 6], [6, 7], [7, 4],
  [0, 4], [1, 5], [2, 6], [3, 7],
];

export function AttitudeWidget() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sizeRef = useRef<{ w: number; h: number; dpr: number }>({
    w: 0,
    h: 0,
    dpr: 1,
  });
  const theme = useAppStore((s) => s.theme);
  const channelCount = useAppStore((s) => s.channelCount);
  const channelAliases = useAppStore((s) => s.channelAliases);
  const binding = useAppStore((s) => s.attitudeBinding);
  const setAttitudeBinding = useAppStore((s) => s.setAttitudeBinding);

  const { mode, ch0, ch1, ch2, ch3 } = binding;
  const [eulerDeg, setEulerDeg] = useState<[number, number, number]>([0, 0, 0]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const getVar = (k: string, fb: string) =>
      getComputedStyle(document.documentElement).getPropertyValue(k).trim() || fb;

    const syncCanvasSize = () => {
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 20 || rect.height < 20) return false;
      const dpr = window.devicePixelRatio || 1;
      const pw = Math.round(rect.width * dpr);
      const ph = Math.round(rect.height * dpr);
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }
      sizeRef.current = { w: rect.width, h: rect.height, dpr };
      return true;
    };

    const draw = () => {
      if (sizeRef.current.w < 20 || sizeRef.current.h < 20) {
        if (!syncCanvasSize()) return;
      }
      const { w, h, dpr } = sizeRef.current;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const cx = w / 2;
      const cy = h / 2;
      const scale = Math.min(w, h) * 0.28;

      const latest = telemetryBus.getLatestValues();
      let roll = 0, pitch = 0, yaw = 0;
      if (mode === "euler_deg") {
        roll = ((latest[ch0] ?? 0) * Math.PI) / 180;
        pitch = ((latest[ch1] ?? 0) * Math.PI) / 180;
        yaw = ((latest[ch2] ?? 0) * Math.PI) / 180;
      } else if (mode === "euler_rad") {
        roll = latest[ch0] ?? 0;
        pitch = latest[ch1] ?? 0;
        yaw = latest[ch2] ?? 0;
      } else {
        [roll, pitch, yaw] = quatToEuler(
          latest[ch0] ?? 1,
          latest[ch1] ?? 0,
          latest[ch2] ?? 0,
          latest[ch3] ?? 0
        );
      }

      const project = (pt: Vec3): [number, number] => {
        const cam = rotateByEuler(pt, 0.45, -0.35, 0);
        const depth = 4.2 / (4.2 - cam[2] * 0.6);
        return [cx + cam[0] * scale * depth, cy - cam[1] * scale * depth];
      };

      const borderStrong = getVar("--text-secondary", "#a1a1aa");
      const faceFill =
        theme === "dark" ? "rgba(255,255,255,0.06)" : "rgba(24,24,27,0.06)";

      const transformed = CUBE_VERTS.map((v) => rotateByEuler(v, roll, pitch, yaw));
      const pts = transformed.map(project);

      ctx.beginPath();
      ctx.moveTo(pts[4][0], pts[4][1]);
      ctx.lineTo(pts[5][0], pts[5][1]);
      ctx.lineTo(pts[6][0], pts[6][1]);
      ctx.lineTo(pts[7][0], pts[7][1]);
      ctx.closePath();
      ctx.fillStyle = faceFill;
      ctx.fill();

      ctx.strokeStyle = borderStrong;
      ctx.lineWidth = 1.4;
      for (const [a, b] of CUBE_EDGES) {
        ctx.beginPath();
        ctx.moveTo(pts[a][0], pts[a][1]);
        ctx.lineTo(pts[b][0], pts[b][1]);
        ctx.stroke();
      }

      const origin = project([0, 0, 0]);
      const axes: { vec: Vec3; color: string; label: string }[] = [
        { vec: [1.55, 0, 0], color: "#ef4444", label: "X" },
        { vec: [0, 1.55, 0], color: "#22c55e", label: "Y" },
        { vec: [0, 0, 1.35], color: "#38bdf8", label: "Z" },
      ];
      ctx.font = '11px "Geist Variable", "Geist", sans-serif';
      for (const ax of axes) {
        const end = project(rotateByEuler(ax.vec, roll, pitch, yaw));
        ctx.strokeStyle = ax.color;
        ctx.fillStyle = ax.color;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(origin[0], origin[1]);
        ctx.lineTo(end[0], end[1]);
        ctx.stroke();
        ctx.fillText(ax.label, end[0] + 4, end[1] + 4);
      }
    };

    let lastText = 0;
    const unsub = telemetryBus.subscribe(() => {
      draw();
      const now = performance.now();
      if (now - lastText >= 100) {
        lastText = now;
        const latest = telemetryBus.getLatestValues();
        if (mode === "euler_deg") {
          setEulerDeg([latest[ch0] ?? 0, latest[ch1] ?? 0, latest[ch2] ?? 0]);
        } else if (mode === "euler_rad") {
          setEulerDeg([
            ((latest[ch0] ?? 0) * 180) / Math.PI,
            ((latest[ch1] ?? 0) * 180) / Math.PI,
            ((latest[ch2] ?? 0) * 180) / Math.PI,
          ]);
        } else {
          const [r, p, y] = quatToEuler(
            latest[ch0] ?? 1,
            latest[ch1] ?? 0,
            latest[ch2] ?? 0,
            latest[ch3] ?? 0
          );
          setEulerDeg([
            (r * 180) / Math.PI,
            (p * 180) / Math.PI,
            (y * 180) / Math.PI,
          ]);
        }
      }
    });

    const ro = new ResizeObserver(() => {
      syncCanvasSize();
      draw();
    });
    ro.observe(canvas);
    syncCanvasSize();
    draw();

    return () => {
      unsub();
      ro.disconnect();
    };
  }, [theme, mode, ch0, ch1, ch2, ch3]);

  const chOpts: SelectOption[] = Array.from({ length: channelCount }, (_, i) => ({
    value: String(i),
    label: getChannelLabel(i, channelAliases),
  }));

  return (
    <div className="flex flex-col h-full min-h-0 gap-2">
      <div className="flex flex-wrap items-center gap-1 pb-1.5 border-b border-[var(--border-subtle)] shrink-0">
        <CustomSelect
          value={mode}
          options={MODE_OPTIONS}
          onChange={(v) => setAttitudeBinding({ mode: v as AttitudeMode })}
          className="w-28"
          menuWidthClass="w-36"
        />
        <CustomSelect value={String(ch0)} options={chOpts} onChange={(v) => setAttitudeBinding({ ch0: Number(v) })} className="w-16" menuWidthClass="w-24" />
        <CustomSelect value={String(ch1)} options={chOpts} onChange={(v) => setAttitudeBinding({ ch1: Number(v) })} className="w-16" menuWidthClass="w-24" />
        <CustomSelect value={String(ch2)} options={chOpts} onChange={(v) => setAttitudeBinding({ ch2: Number(v) })} className="w-16" menuWidthClass="w-24" />
        {mode === "quat" && (
          <CustomSelect value={String(ch3)} options={chOpts} onChange={(v) => setAttitudeBinding({ ch3: Number(v) })} className="w-16" menuWidthClass="w-24" align="right" />
        )}
      </div>

      <div className="flex-1 min-h-0 relative">
        <canvas ref={canvasRef} className="w-full h-full block" />
      </div>

      <div className="grid grid-cols-3 gap-1.5 text-[11px] font-num shrink-0">
        {[
          { k: "Roll", v: eulerDeg[0] },
          { k: "Pitch", v: eulerDeg[1] },
          { k: "Yaw", v: eulerDeg[2] },
        ].map((item) => (
          <div
            key={item.k}
            className="px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-center"
          >
            <span className="text-[var(--text-muted)] mr-1">{item.k}</span>
            <span className="text-[var(--text-primary)] font-semibold">
              {item.v.toFixed(1)}°
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
