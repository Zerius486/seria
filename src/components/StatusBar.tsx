import { Download, X } from "lucide-react";
import { t } from "../lib/i18n";
import { useAppStore } from "../stores/useAppStore";

const SOURCE_BADGES: Record<string, string> = {
  mock: "MOCK",
  udp: "UDP",
  tcp_server: "TCP-SRV",
  tcp_client: "TCP-CLI",
  serial: "SERIAL",
};

const PROTO_LABELS: Record<string, string> = {
  just_float: "JustFloat f32",
  fire_water: "FireWater CSV",
  regex_kv: "Regex KV",
  custom_struct: "Struct Binary",
  raw_data: "RawData",
};

export function StatusBar() {
  const locale = useAppStore((s) => s.locale);
  const replay = useAppStore((s) => s.replay);
  const connected = useAppStore((s) => s.connected);
  const reconnecting = useAppStore((s) => s.reconnecting);
  const sourceKind = useAppStore((s) => s.sourceKind);
  const protocol = useAppStore((s) => s.protocol);
  const networkEndpoint = useAppStore((s) => s.networkEndpoint);
  const selectedPort = useAppStore((s) => s.selectedPort);
  const baudRate = useAppStore((s) => s.baudRate);
  const dataBits = useAppStore((s) => s.dataBits);
  const parity = useAppStore((s) => s.parity);
  const stopBits = useAppStore((s) => s.stopBits);
  const flowControl = useAppStore((s) => s.flowControl);
  const channelCount = useAppStore((s) => s.channelCount);
  const frameRateHz = useAppStore((s) => s.frameRateHz);
  const renderFps = useAppStore((s) => s.renderFps);
  const droppedFrames = useAppStore((s) => s.droppedFrames);
  const rxBytesPerSec = useAppStore((s) => s.rxBytesPerSec);
  const estopArmed = useAppStore((s) => s.estopArmed);
  const recording = useAppStore((s) => s.recording);
  const recordingFrames = useAppStore((s) => s.recordingFrames);
  const recordingMarkers = useAppStore((s) => s.recordingMarkers);
  const lastRecording = useAppStore((s) => s.lastRecording);
  const exportLastRecordingCsv = useAppStore((s) => s.exportLastRecordingCsv);
  const dismissLastRecording = useAppStore((s) => s.dismissLastRecording);
  const dtr = useAppStore((s) => s.dtr);
  const rts = useAppStore((s) => s.rts);
  const toggleDtr = useAppStore((s) => s.toggleDtr);
  const toggleRts = useAppStore((s) => s.toggleRts);
  const clearEstop = useAppStore((s) => s.clearEstop);

  const rxKbps = (rxBytesPerSec / 1024).toFixed(1);
  const isNetwork =
    sourceKind === "udp" || sourceKind === "tcp_server" || sourceKind === "tcp_client";
  const activeProto = sourceKind === "mock" ? "just_float" : protocol;
  const parityChar = parity === "even" ? "E" : parity === "odd" ? "O" : "N";
  const flowSuffix =
    flowControl === "hardware" ? " HW" : flowControl === "software" ? " SW" : "";
  const endpointSummary = replay.active && replay.dataset
    ? `${replay.dataset.sourcePath.split(/[/\\]/).pop()} · ${replay.dataset.totalFrames} frames`
    : isNetwork
    ? networkEndpoint
    : sourceKind === "serial"
    ? `${selectedPort || t(locale, "status.noPort")} · ${baudRate} ${dataBits}${parityChar}${stopBits}${flowSuffix}`
    : selectedPort;

  const statusColor = estopArmed
    ? "var(--danger)"
    : replay.active
    ? "var(--accent)"
    : reconnecting
    ? "var(--warning)"
    : connected
    ? "var(--success)"
    : "var(--text-muted)";

  const statusText = estopArmed
    ? t(locale, "status.estop")
    : replay.active
    ? t(locale, "status.replay")
    : reconnecting
    ? t(locale, "status.reconnecting")
    : connected
    ? t(locale, "status.active")
    : t(locale, "status.idle");

  return (
    <footer className="h-[26px] flex items-center justify-between gap-2 px-3 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px] font-num text-[var(--text-muted)] shrink-0 select-none">
      <div className="flex items-center gap-2.5 min-w-0">
        <span
          className="inline-flex items-center gap-1.5 font-medium"
          style={{ color: statusColor }}
        >
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{ backgroundColor: statusColor }}
          />
          {statusText}
        </span>

        {estopArmed && (
          <button
            type="button"
            onClick={() => void clearEstop()}
            title="解除 E-STOP 锁定状态（不会自动恢复已停止的定时发包）"
            className="px-1.5 py-0.2 rounded border border-[var(--danger)]/50 bg-[var(--danger-soft)] text-[10px] font-medium text-[var(--danger)] hover:opacity-90 cursor-pointer"
          >
            {t(locale, "common.reset")}
          </button>
        )}

        <span className="text-[var(--border-strong)]">|</span>

        <span className="px-1.5 py-0.2 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[10px] text-[var(--text-secondary)]">
          {SOURCE_BADGES[sourceKind] ?? sourceKind.toUpperCase()}
        </span>

        <span className="truncate text-[var(--text-secondary)]">
          {endpointSummary}
        </span>

        <span className="hidden sm:inline px-1.5 py-0.2 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[10px]">
          {PROTO_LABELS[activeProto] ?? activeProto} · {channelCount} CH
        </span>
      </div>

      <div className="flex items-center gap-2.5 shrink-0">
        {recording ? (
          <span className="inline-flex items-center gap-1 px-1.5 rounded border border-[var(--danger)]/40 bg-[var(--danger-soft)] text-[10px] text-[var(--danger)]">
            <span className="w-1.5 h-1.5 rounded-full bg-[var(--danger)] animate-pulse" />
            REC {recordingFrames}帧{recordingMarkers > 0 ? ` · ${recordingMarkers}tag` : ""}
          </span>
        ) : (
          lastRecording && (
            <div className="inline-flex items-center gap-1 px-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[10px]">
              <button
                type="button"
                onClick={() => void exportLastRecordingCsv()}
                title={`将上次录包 (${lastRecording.mcapPath}) 转为完整 CSV`}
                className="inline-flex items-center gap-1 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <Download className="w-2.5 h-2.5" />
                <span>导出完整 CSV ({lastRecording.frames})</span>
              </button>
              <button
                type="button"
                onClick={dismissLastRecording}
                title="关闭提示"
                className="text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </div>
          )
        )}

        <span>{renderFps} FPS</span>
        <span>{frameRateHz.toFixed(1)} Hz</span>
        <span
          style={{
            color: droppedFrames > 0 ? "var(--warning)" : "var(--text-muted)",
          }}
        >
          {droppedFrames} drop
        </span>
        <span>RX {rxKbps} KB/s</span>

        {sourceKind === "serial" && (
          <div className="hidden sm:flex items-center gap-1">
            <button
              type="button"
              onClick={() => void toggleDtr()}
              title={
                connected
                  ? "切换当前串口 DTR 电平（已按端口记忆）"
                  : "预设连接时的初始 DTR 电平（已按端口记忆）"
              }
              className="px-1.5 rounded border text-[10px] cursor-pointer"
              style={{
                borderColor: dtr ? "var(--success)" : "var(--border-subtle)",
                backgroundColor: dtr ? "var(--success-soft)" : "var(--bg-canvas)",
                color: dtr ? "var(--success)" : "var(--text-muted)",
              }}
            >
              DTR
            </button>
            <button
              type="button"
              disabled={flowControl === "hardware"}
              onClick={() => void toggleRts()}
              title={
                flowControl === "hardware"
                  ? "硬件流控 (RTS/CTS) 模式下 RTS 由驱动接管"
                  : connected
                  ? "切换当前串口 RTS 电平（已按端口记忆）"
                  : "预设连接时的初始 RTS 电平（已按端口记忆）"
              }
              className="px-1.5 rounded border text-[10px] cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed"
              style={{
                borderColor: rts ? "var(--success)" : "var(--border-subtle)",
                backgroundColor: rts ? "var(--success-soft)" : "var(--bg-canvas)",
                color: rts ? "var(--success)" : "var(--text-muted)",
              }}
            >
              RTS
            </button>
          </div>
        )}

        <span className="hidden md:inline px-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[10px] text-[var(--text-secondary)]">
          24-Col Snap
        </span>
      </div>
    </footer>
  );
}
