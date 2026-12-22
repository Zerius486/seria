import { useEffect, useRef, useState } from "react";
import {
  Minus,
  Pencil,
  Play,
  Plus,
  Send,
  Square,
  Trash2,
} from "lucide-react";
import { CustomSelect, type SelectOption } from "../../components/ui/CustomSelect";
import { Switch } from "../../components/ui/Switch";
import { isTauriRuntime, sendTemplatePayload } from "../../lib/ipc";
import { useAppStore } from "../../stores/useAppStore";
import type { ChecksumKind, CustomSliderDef } from "../../types/telemetry";

type DeckTab = "commands" | "sliders" | "joystick";

const CHECKSUM_OPTIONS: SelectOption[] = [
  { value: "none", label: "无校验" },
  { value: "sum8", label: "SUM8" },
  { value: "xor8", label: "XOR8" },
  { value: "crc8", label: "CRC8" },
  { value: "crc16_modbus", label: "CRC16 Modbus" },
  { value: "crc16_ccitt", label: "CRC16 CCITT" },
  { value: "crc32", label: "CRC32" },
];

function parseFinite(raw: string, fallback: number): number {
  const trimmed = raw.trim();
  if (trimmed === "") return fallback;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : fallback;
}

interface SliderRowProps {
  item: CustomSliderDef;
  onChangeVal: (v: number) => void;
  onSend: (v: number) => void;
  onEdit: () => void;
  onRemove: () => void;
}

function SliderRow({
  item,
  onChangeVal,
  onSend,
  onEdit,
  onRemove,
}: SliderRowProps) {
  const trackRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [editingVal, setEditingVal] = useState(false);
  const [draftVal, setDraftVal] = useState("");
  const lastLiveSendRef = useRef(0);
  const dragStartValRef = useRef(item.val);

  const range = Math.max(1e-6, item.max - item.min);
  const pct = Math.max(0, Math.min(100, ((item.val - item.min) / range) * 100));

  const computeVal = (clientX: number) => {
    const el = trackRef.current;
    if (!el) return item.val;
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const raw = item.min + ratio * range;
    const step = Math.max(1e-5, item.step || 1);
    const snapped = Math.round(raw / step) * step;
    return Number(Math.max(item.min, Math.min(item.max, snapped)).toFixed(item.digits));
  };

  const stepBy = (delta: number) => {
    const next = Number(
      Math.max(item.min, Math.min(item.max, item.val + delta)).toFixed(item.digits)
    );
    onChangeVal(next);
    onSend(next);
  };

  const commitInlineVal = () => {
    const n = Number(draftVal.trim());
    if (Number.isFinite(n)) {
      const clamped = Number(
        Math.max(item.min, Math.min(item.max, n)).toFixed(item.digits)
      );
      onChangeVal(clamped);
      onSend(clamped);
    }
    setEditingVal(false);
  };

  return (
    <div className="p-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-1.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="font-medium text-[var(--text-primary)] truncate">
            {item.name}
          </span>
          <span className="px-1 rounded border border-[var(--border-subtle)] text-[9px] font-num uppercase text-[var(--text-muted)] shrink-0">
            {item.mode}
            {item.checksum !== "none" ? `+${item.checksum}` : ""}
            {!item.sendOnRelease ? " · 实时" : ""}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => stepBy(-item.step)}
            title={`减少 ${item.step}`}
            className="w-5 h-5 flex items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[var(--text-secondary)] cursor-pointer"
          >
            <Minus className="w-2.5 h-2.5" />
          </button>

          {editingVal ? (
            <input
              type="number"
              step="any"
              autoFocus
              value={draftVal}
              onChange={(e) => setDraftVal(e.target.value)}
              onBlur={commitInlineVal}
              onKeyDown={(e) => {
                if (e.key === "Enter") commitInlineVal();
                if (e.key === "Escape") setEditingVal(false);
              }}
              className="w-16 px-1 py-0.5 rounded border border-[var(--accent)] bg-[var(--bg-card)] text-right font-num text-[11px] outline-none"
            />
          ) : (
            <button
              type="button"
              onClick={() => {
                setDraftVal(item.val.toFixed(item.digits));
                setEditingVal(true);
              }}
              title="点击直接输入精确数值"
              className="min-w-[44px] px-1 py-0.5 rounded hover:bg-[var(--bg-elevated)] text-right font-num font-semibold text-[var(--text-primary)] cursor-text"
            >
              {item.val.toFixed(item.digits)}
            </button>
          )}

          <button
            type="button"
            onClick={() => stepBy(item.step)}
            title={`增加 ${item.step}`}
            className="w-5 h-5 flex items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[var(--text-secondary)] cursor-pointer"
          >
            <Plus className="w-2.5 h-2.5" />
          </button>

          <button
            type="button"
            onClick={() => onSend(item.val)}
            title="立即发送当前值"
            className="p-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <Send className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={onEdit}
            title="编辑滑块参数与模板"
            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <Pencil className="w-3 h-3" />
          </button>
          <button
            type="button"
            onClick={onRemove}
            title="删除滑块"
            className="p-1 rounded text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>

      <div
        ref={trackRef}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragging(true);
          dragStartValRef.current = item.val;
          const v = computeVal(e.clientX);
          onChangeVal(v);
          if (!item.sendOnRelease) {
            lastLiveSendRef.current = performance.now();
            onSend(v);
          }
        }}
        onPointerMove={(e) => {
          if (!dragging) return;
          const v = computeVal(e.clientX);
          onChangeVal(v);
          if (!item.sendOnRelease) {
            const now = performance.now();
            if (now - lastLiveSendRef.current >= 33) {
              lastLiveSendRef.current = now;
              onSend(v);
            }
          }
        }}
        onPointerUp={(e) => {
          if (!dragging) return;
          setDragging(false);
          const v = computeVal(e.clientX);
          onChangeVal(v);
          if (item.sendOnRelease || v !== dragStartValRef.current) {
            onSend(v);
          }
        }}
        className="relative h-4 flex items-center cursor-pointer touch-none"
      >
        <div className="w-full h-1 rounded-full bg-[var(--border-strong)] overflow-hidden">
          <div
            className="h-full rounded-full bg-[var(--primary)]"
            style={{ width: `${pct}%` }}
          />
        </div>
        <div
          className="absolute w-3 h-3 -ml-1.5 rounded-full bg-[var(--primary)] border border-[var(--bg-canvas)] shadow"
          style={{ left: `${pct}%` }}
        />
      </div>
    </div>
  );
}

export function ControlsWidget() {
  const quickCommands = useAppStore((s) => s.quickCommands);
  const addQuickCommand = useAppStore((s) => s.addQuickCommand);
  const removeQuickCommand = useAppStore((s) => s.removeQuickCommand);
  const activePeriodicLoops = useAppStore((s) => s.activePeriodicLoops);
  const togglePeriodicCommand = useAppStore((s) => s.togglePeriodicCommand);
  const customSliders = useAppStore((s) => s.customSliders);
  const addCustomSlider = useAppStore((s) => s.addCustomSlider);
  const updateCustomSlider = useAppStore((s) => s.updateCustomSlider);
  const removeCustomSlider = useAppStore((s) => s.removeCustomSlider);
  const dispatchPayload = useAppStore((s) => s.dispatchPayload);
  const connected = useAppStore((s) => s.connected);
  const pushLog = useAppStore((s) => s.pushLog);
  const estopSeq = useAppStore((s) => s.estopSeq);

  const [tab, setTab] = useState<DeckTab>(() => {
    if (
      !isTauriRuntime() &&
      typeof window !== "undefined" &&
      new URLSearchParams(window.location.search).get("showcase") === "controls"
    ) {
      return "sliders";
    }
    return "commands";
  });
  const prevEstopSeqRef = useRef(estopSeq);

  const [cmdFormOpen, setCmdFormOpen] = useState(false);
  const [cmdName, setCmdName] = useState("");
  const [cmdPayload, setCmdPayload] = useState("");
  const [cmdMode, setCmdMode] = useState<"text" | "hex">("text");
  const [cmdChecksum, setCmdChecksum] = useState<ChecksumKind>("none");
  const [cmdInterval, setCmdInterval] = useState("0");

  const [slFormOpen, setSlFormOpen] = useState(false);
  const [editingSliderId, setEditingSliderId] = useState<string | null>(null);
  const [slName, setSlName] = useState("");
  const [slMin, setSlMin] = useState("0");
  const [slMax, setSlMax] = useState("100");
  const [slStep, setSlStep] = useState("1");
  const [slMode, setSlMode] = useState<"text" | "hex">("text");
  const [slChecksum, setSlChecksum] = useState<ChecksumKind>("none");
  const [slSendOnRelease, setSlSendOnRelease] = useState(true);
  const [slTemplate, setSlTemplate] = useState("set {{name}}={{val}}");

  const padRef = useRef<HTMLDivElement | null>(null);
  const [joy, setJoy] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [joyScale, setJoyScale] = useState(1.0);
  const [joySpring, setJoySpring] = useState(true);
  const [joyTemplate, setJoyTemplate] = useState("vel {{x}} {{y}}");
  const joyDragRef = useRef(false);
  const lastJoySendRef = useRef(0);

  useEffect(() => {
    if (estopSeq !== prevEstopSeqRef.current) {
      prevEstopSeqRef.current = estopSeq;
      joyDragRef.current = false;
      setJoy({ x: 0, y: 0 });
    }
  }, [estopSeq]);

  const sendSliderVal = (s: CustomSliderDef, v: number) => {
    if (isTauriRuntime() && connected) {
      void sendTemplatePayload({
        template: s.template,
        name: s.name,
        value: v,
        digits: s.digits,
        mode: s.mode,
        lineEnding: s.lineEnding,
        checksum: s.checksum,
      })
        .then(() => {
          pushLog(
            "INFO",
            `TX [${s.mode.toUpperCase()}${s.checksum !== "none" ? `+${s.checksum}` : ""}] ${s.name}=${v.toFixed(s.digits)}`
          );
        })
        .catch((err) => pushLog("ERR", String(err)));
      return;
    }
    const formatted = s.template
      .replace(/\{\{name\}\}/g, s.name)
      .replace(/\{\{val\}\}/g, v.toFixed(s.digits));
    void dispatchPayload(formatted, s.mode, s.lineEnding, s.checksum);
  };

  const resetSliderForm = () => {
    setEditingSliderId(null);
    setSlName("");
    setSlMin("0");
    setSlMax("100");
    setSlStep("1");
    setSlMode("text");
    setSlChecksum("none");
    setSlSendOnRelease(true);
    setSlTemplate("set {{name}}={{val}}");
    setSlFormOpen(false);
  };

  const openEditSlider = (s: CustomSliderDef) => {
    setEditingSliderId(s.id);
    setSlName(s.name);
    setSlMin(String(s.min));
    setSlMax(String(s.max));
    setSlStep(String(s.step));
    setSlMode(s.mode);
    setSlChecksum(s.checksum);
    setSlSendOnRelease(s.sendOnRelease);
    setSlTemplate(s.template);
    setSlFormOpen(true);
  };

  const updateJoystick = (clientX: number, clientY: number, forceSend = false) => {
    const el = padRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const r = rect.width / 2;
    let nx = (clientX - rect.left - r) / r;
    let ny = -(clientY - rect.top - r) / r;
    const mag = Math.hypot(nx, ny);
    if (mag > 1) {
      nx /= mag;
      ny /= mag;
    }
    setJoy({ x: nx, y: ny });

    const now = performance.now();
    if (forceSend || now - lastJoySendRef.current >= 50) {
      lastJoySendRef.current = now;
      const msg = joyTemplate
        .replace(/\{\{x\}\}/g, (nx * joyScale).toFixed(3))
        .replace(/\{\{y\}\}/g, (ny * joyScale).toFixed(3));
      void dispatchPayload(msg, "text", "lf", "none");
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0 gap-2 text-xs">
      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[var(--border-subtle)] shrink-0">
        <div className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
          {(
            [
              { id: "commands", label: "快捷指令" },
              { id: "sliders", label: "自定义滑块" },
              { id: "joystick", label: "2D 摇杆" },
            ] as const
          ).map((t) => {
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className="px-2 py-0.5 rounded-[4px] font-medium cursor-pointer transition"
                style={{
                  backgroundColor: active ? "var(--bg-elevated)" : "transparent",
                  color: active ? "var(--text-primary)" : "var(--text-muted)",
                }}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        {tab === "commands" && (
          <button
            type="button"
            onClick={() => setCmdFormOpen((v) => !v)}
            className="h-6 inline-flex items-center gap-1 px-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[11px] cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>新增指令</span>
          </button>
        )}
        {tab === "sliders" && (
          <button
            type="button"
            onClick={() => {
              if (slFormOpen) {
                resetSliderForm();
              } else {
                setEditingSliderId(null);
                setSlFormOpen(true);
              }
            }}
            className="h-6 inline-flex items-center gap-1 px-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[11px] cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>新增滑块</span>
          </button>
        )}
      </div>

      {tab === "commands" && (
        <div className="flex-1 min-h-0 flex flex-col gap-2 overflow-y-auto pr-0.5">
          {cmdFormOpen && (
            <div className="p-2 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] space-y-2 shrink-0">
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  type="text"
                  value={cmdName}
                  onChange={(e) => setCmdName(e.target.value)}
                  placeholder="指令名称"
                  className="px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs outline-none"
                />
                <div className="flex gap-1">
                  <button
                    type="button"
                    onClick={() => setCmdMode(cmdMode === "text" ? "hex" : "text")}
                    className="px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] font-num uppercase cursor-pointer"
                  >
                    {cmdMode}
                  </button>
                  <CustomSelect
                    value={cmdChecksum}
                    options={CHECKSUM_OPTIONS}
                    onChange={(v) => setCmdChecksum(v as ChecksumKind)}
                    className="flex-1"
                    menuWidthClass="w-36"
                    align="right"
                  />
                </div>
              </div>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={cmdPayload}
                  onChange={(e) => setCmdPayload(e.target.value)}
                  placeholder={cmdMode === "hex" ? "AA 55 01 00" : "文本指令载荷"}
                  className="flex-1 px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs font-terminal outline-none"
                />
                <input
                  type="number"
                  min={0}
                  value={cmdInterval}
                  onChange={(e) => setCmdInterval(e.target.value)}
                  title="定时周期 (ms, 0 为单次)"
                  placeholder="ms"
                  className="w-16 px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs font-num outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!cmdPayload.trim()) return;
                    addQuickCommand({
                      id: `cmd_${Date.now()}`,
                      name: cmdName.trim() || cmdPayload.trim().slice(0, 14),
                      payload: cmdPayload.trim(),
                      mode: cmdMode,
                      lineEnding: cmdMode === "text" ? "lf" : "none",
                      checksum: cmdChecksum,
                      intervalMs: Math.max(0, parseFinite(cmdInterval, 0)),
                    });
                    setCmdName("");
                    setCmdPayload("");
                    setCmdFormOpen(false);
                  }}
                  className="px-2.5 py-1 rounded font-medium cursor-pointer"
                  style={{
                    backgroundColor: "var(--primary)",
                    color: "var(--primary-fg)",
                  }}
                >
                  保存
                </button>
              </div>
            </div>
          )}

          {quickCommands.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center text-[var(--text-muted)] p-4">
              <span>暂无自定义指令</span>
              <span className="text-[11px] mt-1">
                点击“新增指令”配置任意 Text / HEX 报文、自动 CRC 校验与定时循环
              </span>
            </div>
          ) : (
            <div className="space-y-1.5">
              {quickCommands.map((cmd) => {
                const running = !!activePeriodicLoops[cmd.id];
                return (
                  <div
                    key={cmd.id}
                    className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)]"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium text-[var(--text-primary)] truncate">
                          {cmd.name}
                        </span>
                        <span className="px-1 rounded border border-[var(--border-subtle)] text-[10px] font-num uppercase text-[var(--text-muted)]">
                          {cmd.mode}
                          {cmd.checksum !== "none" ? `+${cmd.checksum}` : ""}
                        </span>
                      </div>
                      <div className="text-[11px] font-terminal text-[var(--text-muted)] truncate">
                        {cmd.payload}
                      </div>
                    </div>

                    <div className="flex items-center gap-1 shrink-0">
                      {cmd.intervalMs > 0 && (
                        <button
                          type="button"
                          onClick={() => void togglePeriodicCommand(cmd)}
                          title={`后端定时循环 (${cmd.intervalMs}ms)`}
                          className="h-6 px-1.5 inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[10px] font-num cursor-pointer"
                          style={{
                            color: running ? "var(--success)" : "var(--text-secondary)",
                          }}
                        >
                          {running ? <Square className="w-2.5 h-2.5" /> : <Play className="w-2.5 h-2.5" />}
                          <span>{cmd.intervalMs}ms</span>
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          void dispatchPayload(
                            cmd.payload,
                            cmd.mode,
                            cmd.lineEnding,
                            cmd.checksum
                          )
                        }
                        className="h-6 px-2 inline-flex items-center gap-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[11px] cursor-pointer"
                      >
                        <Send className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeQuickCommand(cmd.id)}
                        className="p-1 text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {tab === "sliders" && (
        <div className="flex-1 min-h-0 flex flex-col gap-2 overflow-y-auto pr-0.5">
          {slFormOpen && (
            <div className="p-2 rounded-md border border-[var(--border-strong)] bg-[var(--bg-canvas)] space-y-2 shrink-0">
              <div className="grid grid-cols-4 gap-1.5">
                <input
                  type="text"
                  value={slName}
                  onChange={(e) => setSlName(e.target.value)}
                  placeholder="变量名"
                  className="col-span-2 px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs outline-none"
                />
                <input
                  type="number"
                  step="any"
                  value={slMin}
                  onChange={(e) => setSlMin(e.target.value)}
                  placeholder="Min"
                  className="px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs font-num outline-none"
                />
                <input
                  type="number"
                  step="any"
                  value={slMax}
                  onChange={(e) => setSlMax(e.target.value)}
                  placeholder="Max"
                  className="px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs font-num outline-none"
                />
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    const nextMode = slMode === "text" ? "hex" : "text";
                    setSlMode(nextMode);
                    if (!editingSliderId) {
                      setSlTemplate(
                        nextMode === "hex"
                          ? "AA 55 01 {{val:f32_le}}"
                          : "set {{name}}={{val}}"
                      );
                    }
                  }}
                  className="px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] font-num uppercase cursor-pointer"
                >
                  {slMode}
                </button>
                <CustomSelect
                  value={slChecksum}
                  options={CHECKSUM_OPTIONS}
                  onChange={(v) => setSlChecksum(v as ChecksumKind)}
                  className="w-32"
                  menuWidthClass="w-36"
                />
                <div className="flex items-center gap-1.5 ml-auto text-[11px] text-[var(--text-muted)]">
                  <span>{slSendOnRelease ? "松手发" : "拖动实时发"}</span>
                  <Switch
                    checked={!slSendOnRelease}
                    onChange={(live) => setSlSendOnRelease(!live)}
                    ariaLabel="拖动实时下发"
                  />
                </div>
              </div>

              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={slTemplate}
                  onChange={(e) => setSlTemplate(e.target.value)}
                  placeholder={
                    slMode === "hex"
                      ? "AA 55 01 {{val:f32_le}} 或 {{val*100:i16_be}}"
                      : "set {{name}}={{val:.2f}}"
                  }
                  className="flex-1 px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs font-terminal outline-none"
                />
                <input
                  type="number"
                  step="any"
                  value={slStep}
                  onChange={(e) => setSlStep(e.target.value)}
                  title="步长"
                  className="w-14 px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs font-num outline-none"
                />
                <button
                  type="button"
                  onClick={() => {
                    const name = slName.trim();
                    if (!name) return;
                    const min = parseFinite(slMin, 0);
                    const max = parseFinite(slMax, 100);
                    const step = Math.max(1e-4, parseFinite(slStep, 1));
                    const digits = step < 0.01 ? 4 : step < 0.1 ? 3 : step < 1 ? 2 : 0;
                    const payload: CustomSliderDef = {
                      id: editingSliderId ?? `sl_${Date.now()}`,
                      name,
                      val: editingSliderId
                        ? Math.max(min, Math.min(max, customSliders.find((s) => s.id === editingSliderId)?.val ?? min))
                        : min,
                      min,
                      max,
                      step,
                      digits,
                      template:
                        slTemplate.trim() ||
                        (slMode === "hex"
                          ? "AA 55 {{val:f32_le}}"
                          : `${name}={{val}}`),
                      mode: slMode,
                      lineEnding: slMode === "text" ? "lf" : "none",
                      checksum: slChecksum,
                      sendOnRelease: slSendOnRelease,
                    };
                    if (editingSliderId) {
                      updateCustomSlider(editingSliderId, payload);
                    } else {
                      addCustomSlider(payload);
                    }
                    resetSliderForm();
                  }}
                  className="px-2.5 py-1 rounded font-medium cursor-pointer"
                  style={{
                    backgroundColor: "var(--primary)",
                    color: "var(--primary-fg)",
                  }}
                >
                  {editingSliderId ? "更新" : "添加"}
                </button>
              </div>
              <div className="text-[10px] text-[var(--text-muted)] font-terminal">
                {slMode === "hex"
                  ? "HEX 支持: {{val:f32_le}} {{val:f32_be}} {{val*100:i16_le}} {{val:u16_be}} {{val:i32_le}} {{val:u8}} {{val:i8}}"
                  : "文本支持: {{name}} {{val}} {{val:.3f}} {{val*100:i16}}"}
              </div>
            </div>
          )}

          {customSliders.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center text-[var(--text-muted)] p-4">
              <span>暂无自定义参数滑块</span>
              <span className="text-[11px] mt-1">
                支持 Text 与 HEX 二进制打包模板（f32/i16/u8 + 自动 CRC）、点击精确输入与拖动实时下发
              </span>
            </div>
          ) : (
            <div className="space-y-2">
              {customSliders.map((s) => (
                <SliderRow
                  key={s.id}
                  item={s}
                  onChangeVal={(v) => updateCustomSlider(s.id, { val: v })}
                  onSend={(v) => sendSliderVal(s, v)}
                  onEdit={() => openEditSlider(s)}
                  onRemove={() => removeCustomSlider(s.id)}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {tab === "joystick" && (
        <div className="flex-1 min-h-0 flex flex-col items-center justify-between gap-2">
          <div className="w-full flex items-center gap-1.5 shrink-0">
            <input
              type="text"
              value={joyTemplate}
              onChange={(e) => setJoyTemplate(e.target.value)}
              className="flex-1 px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] font-terminal outline-none"
              title="发送模板 (使用 {{x}} 和 {{y}})"
            />
            <input
              type="number"
              step={0.5}
              value={joyScale}
              onChange={(e) => setJoyScale(parseFinite(e.target.value, 1))}
              className="w-14 px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] font-num outline-none"
              title="满量程缩放"
            />
          </div>

          <div
            ref={padRef}
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              joyDragRef.current = true;
              updateJoystick(e.clientX, e.clientY, true);
            }}
            onPointerMove={(e) => {
              if (!joyDragRef.current) return;
              updateJoystick(e.clientX, e.clientY, false);
            }}
            onPointerUp={() => {
              joyDragRef.current = false;
              if (joySpring) {
                setJoy({ x: 0, y: 0 });
                const msg = joyTemplate
                  .replace(/\{\{x\}\}/g, "0.000")
                  .replace(/\{\{y\}\}/g, "0.000");
                void dispatchPayload(msg, "text", "lf", "none");
              }
            }}
            className="relative w-36 h-36 rounded-full border border-[var(--border-strong)] bg-[var(--bg-canvas)] cursor-crosshair touch-none shrink-0"
          >
            <div className="absolute inset-x-0 top-1/2 h-px bg-[var(--border-subtle)]" />
            <div className="absolute inset-y-0 left-1/2 w-px bg-[var(--border-subtle)]" />
            <div className="absolute inset-4 rounded-full border border-dashed border-[var(--border-subtle)]" />
            <div
              className="absolute w-5 h-5 -ml-2.5 -mt-2.5 rounded-full bg-[var(--primary)] border-2 border-[var(--bg-canvas)] shadow"
              style={{
                left: `${50 + joy.x * 46}%`,
                top: `${50 - joy.y * 46}%`,
              }}
            />
          </div>

          <div className="w-full flex items-center justify-between text-[11px] font-num shrink-0">
            <span className="text-[var(--text-secondary)]">
              X: {(joy.x * joyScale).toFixed(2)} · Y: {(joy.y * joyScale).toFixed(2)}
            </span>
            <div className="flex items-center gap-1.5">
              <span className="text-[var(--text-muted)]">松手归零</span>
              <Switch checked={joySpring} onChange={setJoySpring} ariaLabel="松手归零" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
