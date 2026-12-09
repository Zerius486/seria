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
};

export function StatusBar() {
  const connected = useAppStore((s) => s.connected);
  const reconnecting = useAppStore((s) => s.reconnecting);
  const sourceKind = useAppStore((s) => s.sourceKind);
  const protocol = useAppStore((s) => s.protocol);
  const networkEndpoint = useAppStore((s) => s.networkEndpoint);
  const selectedPort = useAppStore((s) => s.selectedPort);
  const baudRate = useAppStore((s) => s.baudRate);
  const channelCount = useAppStore((s) => s.channelCount);
  const frameRateHz = useAppStore((s) => s.frameRateHz);
  const renderFps = useAppStore((s) => s.renderFps);
  const droppedFrames = useAppStore((s) => s.droppedFrames);
  const rxBytesPerSec = useAppStore((s) => s.rxBytesPerSec);
  const estopArmed = useAppStore((s) => s.estopArmed);
  const dtr = useAppStore((s) => s.dtr);
  const rts = useAppStore((s) => s.rts);
  const toggleDtr = useAppStore((s) => s.toggleDtr);
  const toggleRts = useAppStore((s) => s.toggleRts);

  const rxKbps = (rxBytesPerSec / 1024).toFixed(1);
  const isNetwork =
    sourceKind === "udp" || sourceKind === "tcp_server" || sourceKind === "tcp_client";
  const activeProto = sourceKind === "mock" ? "just_float" : protocol;
  const endpointSummary = isNetwork
    ? networkEndpoint
    : sourceKind === "serial"
    ? `${selectedPort || "未选端口"} · ${baudRate} 8N1`
    : selectedPort;

  const statusColor = estopArmed
    ? "var(--danger)"
    : reconnecting
    ? "var(--warning)"
    : connected
    ? "var(--success)"
    : "var(--text-muted)";

  const statusText = estopArmed
    ? "E-STOP ACTIVE"
    : reconnecting
    ? "Reconnecting..."
    : connected
    ? "Active"
    : "Idle";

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
              disabled={!connected}
              onClick={() => void toggleDtr()}
              title="切换 DTR 电平"
              className="px-1.5 rounded border text-[10px] cursor-pointer disabled:opacity-45"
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
              disabled={!connected}
              onClick={() => void toggleRts()}
              title="切换 RTS 电平"
              className="px-1.5 rounded border text-[10px] cursor-pointer disabled:opacity-45"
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
