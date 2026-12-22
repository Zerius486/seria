import { useEffect, useRef, useState } from "react";
import { RotateCcw, Target } from "lucide-react";
import { CustomSelect, type SelectOption } from "../../components/ui/CustomSelect";
import { getChannelLabel, telemetryBus } from "../../lib/telemetryBus";
import { CANVAS_SANS_FONT, useDevicePixelRatio } from "../../lib/useDevicePixelRatio";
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

function readRawEulerRad(
  latest: number[],
  mode: AttitudeMode,
  ch0: number,
  ch1: number,
  ch2: number,
  ch3: number
): [number, number, number] {
  if (mode === "euler_deg") {
    return [
      ((latest[ch0] ?? 0) * Math.PI) / 180,
      ((latest[ch1] ?? 0) * Math.PI) / 180,
      ((latest[ch2] ?? 0) * Math.PI) / 180,
    ];
  }
  if (mode === "euler_rad") {
    return [latest[ch0] ?? 0, latest[ch1] ?? 0, latest[ch2] ?? 0];
  }
  return quatToEuler(
    latest[ch0] ?? 1,
    latest[ch1] ?? 0,
    latest[ch2] ?? 0,
    latest[ch3] ?? 0
  );
}

const CUBE_VERTS: Vec3[] = [
  [-1.05, -0.7, -0.34],
  [1.05, -0.7, -0.34],
  [1.05, 0.7, -0.34],
  [-1.05, 0.7, -0.34],
  [-1.05, -0.7, 0.34],
  [1.05, -0.7, 0.34],
  [1.05, 0.7, 0.34],
  [-1.05, 0.7, 0.34],
];

const CUBE_FACES: { idx: [number, number, number, number]; tint: "top" | "bottom" | "front" | "side" }[] = [
  { idx: [4, 5, 6, 7], tint: "top" },
  { idx: [0, 3, 2, 1], tint: "bottom" },
  { idx: [1, 2, 6, 5], tint: "front" }, // +X nose face
  { idx: [0, 4, 7, 3], tint: "side" },
  { idx: [3, 7, 6, 2], tint: "side" },
  { idx: [0, 1, 5, 4], tint: "side" },
];

export function AttitudeWidget() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const sizeRef = useRef<{ w: number; h: number; dpr: number }>({
    w: 0,
    h: 0,
    dpr: 1,
  });
  const dpr = useDevicePixelRatio();
  const theme = useAppStore((s) => s.theme);
  const channelCount = useAppStore((s) => s.channelCount);
  const channelAliases = useAppStore((s) => s.channelAliases);
  const binding = useAppStore((s) => s.attitudeBinding);
  const setAttitudeBinding = useAppStore((s) => s.setAttitudeBinding);

  const { mode, ch0, ch1, ch2, ch3 } = binding;
  const [eulerDeg, setEulerDeg] = useState<[number, number, number]>([0, 0, 0]);
  const [tareOffset, setTareOffset] = useState<[number, number, number] | null>(null);
  const tareRef = useRef<[number, number, number]>([0, 0, 0]);
  tareRef.current = tareOffset ?? [0, 0, 0];

  const handleTare = () => {
    const latest = telemetryBus.getLatestValues();
    setTareOffset(readRawEulerRad(latest, mode, ch0, ch1, ch2, ch3));
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const getVar = (k: string, fb: string) =>
      getComputedStyle(document.documentElement).getPropertyValue(k).trim() || fb;

    const syncCanvasSize = () => {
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
        if (!syncCanvasSize()) return;
      }
      const { w, h, dpr: curDpr } = sizeRef.current;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      ctx.setTransform(curDpr, 0, 0, curDpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const cx = w / 2;
      const cy = h / 2;
      const scale = Math.min(w, h) * 0.27;

      const latest = telemetryBus.getLatestValues();
      const [rawR, rawP, rawY] = readRawEulerRad(latest, mode, ch0, ch1, ch2, ch3);
      const [offR, offP, offY] = tareRef.current;
      const roll = rawR - offR;
      const pitch = rawP - offP;
      const yaw = rawY - offY;

      const project = (pt: Vec3): [number, number, number] => {
        const cam = rotateByEuler(pt, 0.48, -0.34, 0);
        const depth = 4.2 / (4.2 - cam[2] * 0.58);
        return [cx + cam[0] * scale * depth, cy - cam[1] * scale * depth, cam[2]];
      };

      // Subtle horizon reference ring
      const gridColor = getVar("--border-subtle", "rgba(255,255,255,0.1)");
      const mutedText = getVar("--text-muted", "#71717a");
      ctx.save();
      ctx.strokeStyle = gridColor;
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      for (let i = 0; i <= 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        const p = project([Math.cos(a) * 1.68, Math.sin(a) * 1.68, 0]);
        if (i === 0) ctx.moveTo(p[0], p[1]);
        else ctx.lineTo(p[0], p[1]);
      }
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.font = `10px ${CANVAS_SANS_FONT}`;
      ctx.fillStyle = mutedText;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const nPt = project([1.86, 0, 0]);
      ctx.fillText("N", nPt[0], nPt[1]);
      ctx.restore();

      const borderStrong =
        theme === "dark" ? "rgba(255,255,255,0.28)" : "rgba(24,24,27,0.32)";

      const transformed = CUBE_VERTS.map((v) => rotateByEuler(v, roll, pitch, yaw));
      const proj = transformed.map(project);

      // Painter's algorithm depth-sorted faces with directional shading
      const sortedFaces = CUBE_FACES.map((face) => {
        const avgZ =
          (proj[face.idx[0]][2] +
            proj[face.idx[1]][2] +
            proj[face.idx[2]][2] +
            proj[face.idx[3]][2]) /
          4;
        const shade = Math.max(0.18, Math.min(1, 0.55 + avgZ * 0.35));
        return { face, avgZ, shade };
      }).sort((a, b) => a.avgZ - b.avgZ);

      for (const { face, shade } of sortedFaces) {
        ctx.beginPath();
        const p0 = proj[face.idx[0]];
        ctx.moveTo(p0[0], p0[1]);
        for (let k = 1; k < 4; k++) {
          const pk = proj[face.idx[k]];
          ctx.lineTo(pk[0], pk[1]);
        }
        ctx.closePath();

        if (face.tint === "front") {
          ctx.fillStyle = `rgba(56, 189, 248, ${(0.24 + shade * 0.28).toFixed(2)})`;
        } else if (face.tint === "top") {
          ctx.fillStyle =
            theme === "dark"
              ? `rgba(255, 255, 255, ${(0.08 + shade * 0.14).toFixed(2)})`
              : `rgba(24, 24, 27, ${(0.06 + shade * 0.12).toFixed(2)})`;
        } else if (face.tint === "bottom") {
          ctx.fillStyle =
            theme === "dark"
              ? `rgba(0, 0, 0, ${(0.22 + shade * 0.18).toFixed(2)})`
              : `rgba(24, 24, 27, ${(0.12 + shade * 0.12).toFixed(2)})`;
        } else {
          ctx.fillStyle =
            theme === "dark"
              ? `rgba(161, 161, 170, ${(0.06 + shade * 0.14).toFixed(2)})`
              : `rgba(113, 113, 122, ${(0.08 + shade * 0.14).toFixed(2)})`;
        }
        ctx.fill();
        ctx.strokeStyle = borderStrong;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      }

      // Highlighted nose pointer arrow along +X
      const noseBase = project(rotateByEuler([1.05, 0, 0.34], roll, pitch, yaw));
      const noseTip = project(rotateByEuler([1.48, 0, 0.34], roll, pitch, yaw));
      ctx.strokeStyle = "#38bdf8";
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(noseBase[0], noseBase[1]);
      ctx.lineTo(noseTip[0], noseTip[1]);
      ctx.stroke();

      const origin = project([0, 0, 0]);
      const axes: { vec: Vec3; color: string; label: string }[] = [
        { vec: [1.62, 0, 0], color: "#ef4444", label: "X" },
        { vec: [0, 1.62, 0], color: "#22c55e", label: "Y" },
        { vec: [0, 0, 1.38], color: "#38bdf8", label: "Z" },
      ];
      ctx.font = `600 11px ${CANVAS_SANS_FONT}`;
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      for (const ax of axes) {
        const end = project(rotateByEuler(ax.vec, roll, pitch, yaw));
        ctx.strokeStyle = ax.color;
        ctx.fillStyle = ax.color;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(origin[0], origin[1]);
        ctx.lineTo(end[0], end[1]);
        ctx.stroke();
        ctx.fillText(ax.label, end[0] + 4, end[1]);
      }
    };

    let lastText = 0;
    const unsub = telemetryBus.subscribe(() => {
      draw();
      const now = performance.now();
      if (now - lastText >= 100) {
        lastText = now;
        const latest = telemetryBus.getLatestValues();
        const [r, p, y] = readRawEulerRad(latest, mode, ch0, ch1, ch2, ch3);
        const [offR, offP, offY] = tareRef.current;
        setEulerDeg([
          ((r - offR) * 180) / Math.PI,
          ((p - offP) * 180) / Math.PI,
          ((y - offY) * 180) / Math.PI,
        ]);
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
  }, [theme, dpr, mode, ch0, ch1, ch2, ch3]);

  const chOpts: SelectOption[] = Array.from({ length: channelCount }, (_, i) => ({
    value: String(i),
    label: getChannelLabel(i, channelAliases),
  }));

  return (
    <div className="flex flex-col h-full min-h-0 gap-2">
      <div className="flex flex-wrap items-center justify-between gap-1 pb-1.5 border-b border-[var(--border-subtle)] shrink-0">
        <div className="flex flex-wrap items-center gap-1">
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

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={handleTare}
            title="以当前姿态为参考零点 (Tare)"
            className="h-6 inline-flex items-center gap-1 px-1.5 rounded border text-[10px] font-num cursor-pointer transition"
            style={{
              borderColor: tareOffset ? "var(--accent)" : "var(--border-subtle)",
              backgroundColor: tareOffset ? "var(--accent-soft)" : "var(--bg-canvas)",
              color: tareOffset ? "var(--accent)" : "var(--text-secondary)",
            }}
          >
            <Target className="w-3 h-3" />
            <span>置零</span>
          </button>
          {tareOffset && (
            <button
              type="button"
              onClick={() => setTareOffset(null)}
              title="清除姿态置零偏移"
              className="h-6 w-6 flex items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
            </button>
          )}
        </div>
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
