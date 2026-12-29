import { type MouseEvent as ReactMouseEvent, useEffect, useRef, useState } from "react";
import {
  Activity,
  AudioWaveform,
  Box,
  Check,
  ChevronDown,
  Compass,
  Copy,
  Flag,
  Gauge,
  Languages,
  LayoutDashboard,
  LayoutGrid,
  Moon,
  OctagonAlert,
  Pause,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Scissors,
  Settings,
  SlidersHorizontal,
  Sun,
  Terminal,
  Unplug,
} from "lucide-react";
import { CustomSelect, type SelectOption } from "./ui/CustomSelect";
import { Switch } from "./ui/Switch";
import { buildSnippetByLang, type SnippetLang } from "../lib/codeSnippets";
import { t } from "../lib/i18n";
import { getChannelColorVar, getChannelLabel, telemetryBus } from "../lib/telemetryBus";
import type { WindowFrameState } from "../lib/useWindowFrame";
import { useAppStore, WIDGET_CATALOG } from "../stores/useAppStore";
import type {
  SerialDataBits,
  SerialFlowControl,
  SerialParity,
  SerialStopBits,
  SourceKind,
  StreamProtocol,
  WidgetKind,
} from "../types/telemetry";

const SOURCE_OPTIONS: SelectOption[] = [
  { value: "mock", label: "内置仿真", badge: "SIM", description: "无需外部程序或硬件" },
  { value: "udp", label: "UDP 监听", badge: "SW", description: "Python/C++/仿真脚本直推数据包" },
  { value: "tcp_server", label: "TCP 服务端", badge: "SW", description: "等待外部软件连入推流" },
  { value: "tcp_client", label: "TCP 客户端", badge: "SW", description: "主动连接外部软件服务" },
  { value: "serial", label: "硬件串口", badge: "HW", description: "USB-CDC / TTL / RS485" },
];

const PROTOCOL_OPTIONS: SelectOption[] = [
  { value: "just_float", label: "JustFloat", badge: "BIN", description: "小端 f32 + 尾帧 00 00 80 7F" },
  { value: "fire_water", label: "FireWater", badge: "CSV", description: "逗号/空格分隔文本行" },
  { value: "regex_kv", label: "Regex KV", badge: "RE", description: "从任意日志中正则提取数值" },
  { value: "custom_struct", label: "Struct", badge: "RAW", description: "自定义二进制帧结构 + CRC" },
  { value: "raw_data", label: "RawData", badge: "TXT", description: "纯串口/网络文本终端，不做波形解析" },
];

const BAUD_OPTIONS: SelectOption[] = [
  { value: "115200", label: "115200", description: "标准 UART" },
  { value: "230400", label: "230400" },
  { value: "460800", label: "460800" },
  { value: "500000", label: "500000" },
  { value: "921600", label: "921600", badge: "REC", description: "推荐 1kHz+" },
  { value: "1000000", label: "1000000", description: "1 Mbps 高速 UART" },
  { value: "1500000", label: "1500000" },
  { value: "2000000", label: "2000000", description: "高速 USB-CDC" },
  { value: "3000000", label: "3000000" },
  { value: "custom", label: "Custom...", description: "输入任意波特率" },
];

const DATA_BITS_OPTIONS: SelectOption[] = [
  { value: "8", label: "8" },
  { value: "7", label: "7" },
];

const PARITY_OPTIONS: SelectOption[] = [
  { value: "none", label: "None" },
  { value: "even", label: "Even" },
  { value: "odd", label: "Odd" },
];

const STOP_BITS_OPTIONS: SelectOption[] = [
  { value: "1", label: "1" },
  { value: "2", label: "2" },
];

const FLOW_OPTIONS: SelectOption[] = [
  { value: "none", label: "None" },
  { value: "hardware", label: "RTS/CTS" },
  { value: "software", label: "XON/XOFF" },
];

const PROTO_SHORT: Record<string, string> = {
  just_float: "JustFloat",
  fire_water: "FireWater",
  regex_kv: "RegexKV",
  custom_struct: "Struct",
  raw_data: "RawData",
};

const SOURCE_BADGE: Record<string, string> = {
  mock: "MOCK",
  udp: "UDP",
  tcp_server: "TCP-SRV",
  tcp_client: "TCP-CLI",
  serial: "SERIAL",
};

const PRESET_BAUDS = new Set([
  115200, 230400, 460800, 500000, 921600, 1000000, 1500000, 2000000, 3000000,
]);

function formatElapsed(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const m = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const s = String(totalSec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

function WidgetKindIcon({ kind }: { kind: WidgetKind }) {
  switch (kind) {
    case "scope":
      return <Activity className="w-3.5 h-3.5 text-[var(--text-primary)] shrink-0" />;
    case "xy_plot":
      return <Compass className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />;
    case "stat_gauge":
      return <LayoutDashboard className="w-3.5 h-3.5 text-[var(--success)] shrink-0" />;
    case "segments":
      return <Scissors className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />;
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

export function TopBar({ windowFrame }: { windowFrame: WindowFrameState }) {
  const locale = useAppStore((s) => s.locale);
  const toggleLocale = useAppStore((s) => s.toggleLocale);
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const sourceKind = useAppStore((s) => s.sourceKind);
  const setSourceKind = useAppStore((s) => s.setSourceKind);
  const protocol = useAppStore((s) => s.protocol);
  const setProtocol = useAppStore((s) => s.setProtocol);
  const networkEndpoint = useAppStore((s) => s.networkEndpoint);
  const setNetworkEndpoint = useAppStore((s) => s.setNetworkEndpoint);
  const ports = useAppStore((s) => s.ports);
  const selectedPort = useAppStore((s) => s.selectedPort);
  const setSelectedPort = useAppStore((s) => s.setSelectedPort);
  const baudRate = useAppStore((s) => s.baudRate);
  const setBaudRate = useAppStore((s) => s.setBaudRate);
  const dataBits = useAppStore((s) => s.dataBits);
  const parity = useAppStore((s) => s.parity);
  const stopBits = useAppStore((s) => s.stopBits);
  const flowControl = useAppStore((s) => s.flowControl);
  const setSerialFraming = useAppStore((s) => s.setSerialFraming);
  const structSchema = useAppStore((s) => s.structSchema);
  const refreshPorts = useAppStore((s) => s.refreshPorts);
  const connected = useAppStore((s) => s.connected);
  const connecting = useAppStore((s) => s.connecting);
  const connect = useAppStore((s) => s.connect);
  const disconnect = useAppStore((s) => s.disconnect);
  const paused = useAppStore((s) => s.paused);
  const togglePause = useAppStore((s) => s.togglePause);
  const layout = useAppStore((s) => s.layout);
  const widgets = useAppStore((s) => s.widgets);
  const addWidgetInstance = useAppStore((s) => s.addWidgetInstance);
  const removeWidget = useAppStore((s) => s.removeWidget);
  const estopArmed = useAppStore((s) => s.estopArmed);
  const estop = useAppStore((s) => s.estop);
  const recording = useAppStore((s) => s.recording);
  const recordingElapsedMs = useAppStore((s) => s.recordingElapsedMs);
  const toggleRecording = useAppStore((s) => s.toggleRecording);
  const addMarker = useAppStore((s) => s.addMarker);
  const agentBridgeConfig = useAppStore((s) => s.agentBridgeConfig);
  const agentBridgeStatus = useAppStore((s) => s.agentBridgeStatus);
  const openSettings = useAppStore((s) => s.openSettings);
  const setSettingsOpen = useAppStore((s) => s.setSettingsOpen);
  const setPaletteOpen = useAppStore((s) => s.setPaletteOpen);
  const channelCount = useAppStore((s) => s.channelCount);
  const channelAliases = useAppStore((s) => s.channelAliases);
  const derivedChannels = useAppStore((s) => s.derivedChannels);
  const replayActive = useAppStore((s) => s.replay.active);

  const [connOpen, setConnOpen] = useState(false);
  const [connTab, setConnTab] = useState<"link" | "snippets">("link");
  const [snippetLang, setSnippetLang] = useState<SnippetLang>("python");
  const [copied, setCopied] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [customBaudMode, setCustomBaudMode] = useState(() => !PRESET_BAUDS.has(baudRate));
  const [customBaudInput, setCustomBaudInput] = useState(() => String(baudRate));
  const [, setPreviewTick] = useState(0);

  const connRef = useRef<HTMLDivElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!connOpen && !menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (connRef.current && !connRef.current.contains(e.target as Node)) {
        setConnOpen(false);
      }
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setConnOpen(false);
        setMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [connOpen, menuOpen]);

  useEffect(() => {
    if (!connOpen || connTab !== "link") return;
    let last = 0;
    const unsub = telemetryBus.subscribe(() => {
      const now = performance.now();
      if (now - last >= 150) {
        last = now;
        setPreviewTick((n) => (n + 1) % 10000);
      }
    });
    return unsub;
  }, [connOpen, connTab]);

  const filteredPorts = ports.filter((p) =>
    sourceKind === "mock" ? p.portType === "mock" : p.portType !== "mock"
  );
  const portOptions: SelectOption[] =
    filteredPorts.length > 0
      ? filteredPorts.map((p) => ({
          value: p.name,
          label: p.name,
          badge: p.portType === "mock" ? "SIM" : p.portType.toUpperCase(),
          description: p.description,
        }))
      : [{ value: "", label: t(locale, "status.noPort") }];

  const isNetwork =
    sourceKind === "udp" || sourceKind === "tcp_server" || sourceKind === "tcp_client";
  const isListener = sourceKind === "udp" || sourceKind === "tcp_server";
  const activeProto = sourceKind === "mock" ? "just_float" : protocol;
  const endpointSummary = isNetwork
    ? networkEndpoint
    : selectedPort || t(locale, "status.noPort");
  const pillMeta =
    sourceKind === "serial"
      ? `${SOURCE_BADGE.serial} · ${endpointSummary} · ${baudRate} · ${PROTO_SHORT[activeProto] ?? activeProto}`
      : `${SOURCE_BADGE[sourceKind] ?? sourceKind.toUpperCase()} · ${endpointSummary} · ${PROTO_SHORT[activeProto] ?? activeProto}`;

  const dotColor = estopArmed
    ? "var(--danger)"
    : replayActive
    ? "var(--accent)"
    : connected
    ? "var(--success)"
    : "var(--text-muted)";

  const snippetCode = buildSnippetByLang(
    snippetLang,
    sourceKind,
    networkEndpoint,
    activeProto,
    structSchema
  );

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText(snippetCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const previewVals = connOpen && connTab === "link" ? telemetryBus.getLatestValues() : [];

  const handleHeaderMouseDown = (e: ReactMouseEvent<HTMLElement>) => {
    if (!windowFrame.isTauri || e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (
      target?.closest(
        'button, a, input, select, textarea, [role="button"], [data-no-drag]'
      )
    ) {
      return;
    }
    if (e.detail === 2) {
      e.preventDefault();
      void windowFrame.toggleMaximize();
    } else if (e.detail === 1) {
      void windowFrame.startDragging();
    }
  };

  return (
    <header
      onMouseDown={handleHeaderMouseDown}
      className={`h-[42px] flex items-center gap-2 pl-3 ${
        windowFrame.showWindowControls ? "pr-0" : "pr-3"
      } border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] shrink-0 z-30 select-none`}
    >
      {/* Left: Brand + Compact Connection Capsule + Connect/Disconnect */}
      <div className="flex items-center gap-2 min-w-0 shrink">
        <div className="flex items-center gap-1.5 select-none shrink-0">
          <div className="w-6 h-6 rounded-md flex items-center justify-center border border-[var(--border-strong)] bg-[var(--bg-elevated)]">
            <Activity className="w-3.5 h-3.5 text-[var(--text-primary)]" />
          </div>
          <span className="font-semibold text-[13px] tracking-tight text-[var(--text-primary)]">
            seria
          </span>
        </div>

        <div className="h-4 w-px bg-[var(--border-subtle)] shrink-0" />

        <div ref={connRef} className="relative min-w-0">
          <button
            type="button"
            onClick={() => setConnOpen((v) => !v)}
            title={t(locale, "topbar.connTooltip")}
            className="h-7 inline-flex items-center gap-2 px-2.5 rounded-md border border-[var(--border-subtle)] hover:border-[var(--border-strong)] bg-[var(--bg-elevated)] text-xs font-num text-[var(--text-primary)] max-w-[180px] lg:max-w-[260px] xl:max-w-[360px] cursor-pointer transition"
          >
            <span
              className="w-1.5 h-1.5 rounded-full shrink-0"
              style={{ backgroundColor: dotColor }}
            />
            <span className="truncate">{pillMeta}</span>
            <ChevronDown className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
          </button>

          {connOpen && (
            <div
              data-no-drag
              className="absolute left-0 mt-1.5 w-[440px] max-w-[92vw] rounded-xl border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-[var(--shadow-popover)] p-3 z-50 space-y-3 select-text"
            >
              <div className="flex items-center justify-between border-b border-[var(--border-subtle)] pb-2">
                <span className="text-xs font-semibold text-[var(--text-primary)]">
                  {t(locale, "topbar.connTitle")}
                </span>
                <div className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setConnTab("link")}
                    className="px-2 py-0.5 rounded font-medium cursor-pointer"
                    style={{
                      backgroundColor: connTab === "link" ? "var(--bg-elevated)" : "transparent",
                      color: connTab === "link" ? "var(--text-primary)" : "var(--text-muted)",
                    }}
                  >
                    {t(locale, "topbar.tabConn")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConnTab("snippets")}
                    className="px-2 py-0.5 rounded font-medium cursor-pointer"
                    style={{
                      backgroundColor:
                        connTab === "snippets" ? "var(--bg-elevated)" : "transparent",
                      color: connTab === "snippets" ? "var(--text-primary)" : "var(--text-muted)",
                    }}
                  >
                    {t(locale, "topbar.tabSnippets")}
                  </button>
                </div>
              </div>

              {connTab === "link" ? (
                <div className="space-y-3 text-xs">
                  <div className="grid grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <label className="text-[11px] text-[var(--text-muted)]">
                        {t(locale, "topbar.source")}
                      </label>
                      <CustomSelect
                        value={sourceKind}
                        options={SOURCE_OPTIONS}
                        onChange={(v) => setSourceKind(v as SourceKind)}
                        disabled={connected}
                        className="w-full"
                        menuWidthClass="w-64"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] text-[var(--text-muted)]">
                        {t(locale, "topbar.protocol")}
                      </label>
                      <CustomSelect
                        value={activeProto}
                        options={PROTOCOL_OPTIONS}
                        onChange={(v) => setProtocol(v as StreamProtocol)}
                        disabled={connected || sourceKind === "mock"}
                        className="w-full"
                        menuWidthClass="w-64"
                      />
                    </div>
                  </div>

                  {isNetwork ? (
                    <div className="space-y-1">
                      <label className="text-[11px] text-[var(--text-muted)]">
                        {t(locale, "topbar.endpoint")}
                      </label>
                      <input
                        type="text"
                        disabled={connected}
                        value={networkEndpoint}
                        onChange={(e) => setNetworkEndpoint(e.target.value)}
                        placeholder="127.0.0.1:9000"
                        className="h-7 w-full px-2.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] font-num text-xs outline-none disabled:opacity-50"
                      />
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <div className="flex items-end gap-1.5">
                        <div className="flex-1 space-y-1 min-w-0">
                          <label className="text-[11px] text-[var(--text-muted)]">
                            {t(locale, "topbar.port")}
                          </label>
                          <CustomSelect
                            value={selectedPort}
                            options={portOptions}
                            onChange={setSelectedPort}
                            disabled={connected}
                            className="w-full"
                            menuWidthClass="w-80"
                          />
                        </div>
                        {sourceKind === "serial" && (
                          <button
                            type="button"
                            disabled={connected}
                            onClick={() => void refreshPorts()}
                            title={t(locale, "common.refresh")}
                            className="h-7 w-7 flex items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[var(--text-secondary)] disabled:opacity-45 cursor-pointer shrink-0"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>

                      {sourceKind === "serial" && (
                        <>
                          <div className="grid grid-cols-2 gap-2.5">
                            <div className="space-y-1">
                              <label className="text-[11px] text-[var(--text-muted)]">
                                {t(locale, "topbar.baudRate")}
                              </label>
                              <CustomSelect
                                value={customBaudMode ? "custom" : String(baudRate)}
                                options={BAUD_OPTIONS}
                                onChange={(v) => {
                                  if (v === "custom") {
                                    setCustomBaudInput(String(baudRate));
                                    setCustomBaudMode(true);
                                  } else {
                                    setCustomBaudMode(false);
                                    setBaudRate(Number(v));
                                  }
                                }}
                                disabled={connected}
                                className="w-full"
                                menuWidthClass="w-56"
                              />
                            </div>
                            {customBaudMode && (
                              <div className="space-y-1">
                                <label className="text-[11px] text-[var(--text-muted)]">
                                  {t(locale, "topbar.customBaud")}
                                </label>
                                <input
                                  type="number"
                                  min={300}
                                  max={12000000}
                                  disabled={connected}
                                  value={customBaudInput}
                                  onChange={(e) => {
                                    setCustomBaudInput(e.target.value);
                                    const parsed = Number(e.target.value);
                                    if (Number.isFinite(parsed) && parsed >= 300) {
                                      setBaudRate(Math.round(parsed));
                                    }
                                  }}
                                  className="h-7 w-full px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] font-num text-xs outline-none disabled:opacity-45"
                                />
                              </div>
                            )}
                          </div>

                          <div className="grid grid-cols-4 gap-1.5">
                            <div className="space-y-1">
                              <label className="text-[10px] text-[var(--text-muted)]">
                                {t(locale, "topbar.dataBits")}
                              </label>
                              <CustomSelect
                                value={String(dataBits)}
                                options={DATA_BITS_OPTIONS}
                                onChange={(v) =>
                                  setSerialFraming({ dataBits: Number(v) as SerialDataBits })
                                }
                                disabled={connected}
                                className="w-full"
                                menuWidthClass="w-20"
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="text-[10px] text-[var(--text-muted)]">
                                {t(locale, "topbar.parity")}
                              </label>
                              <CustomSelect
                                value={parity}
                                options={PARITY_OPTIONS}
                                onChange={(v) =>
                                  setSerialFraming({ parity: v as SerialParity })
                                }
                                disabled={connected}
                                className="w-full"
                                menuWidthClass="w-24"
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="text-[10px] text-[var(--text-muted)]">
                                {t(locale, "topbar.stopBits")}
                              </label>
                              <CustomSelect
                                value={String(stopBits)}
                                options={STOP_BITS_OPTIONS}
                                onChange={(v) =>
                                  setSerialFraming({ stopBits: Number(v) as SerialStopBits })
                                }
                                disabled={connected}
                                className="w-full"
                                menuWidthClass="w-20"
                              />
                            </div>
                            <div className="space-y-1">
                              <label className="text-[10px] text-[var(--text-muted)]">
                                {t(locale, "topbar.flowControl")}
                              </label>
                              <CustomSelect
                                value={flowControl}
                                options={FLOW_OPTIONS}
                                onChange={(v) =>
                                  setSerialFraming({ flowControl: v as SerialFlowControl })
                                }
                                disabled={connected}
                                className="w-full"
                                menuWidthClass="w-28"
                              />
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  )}

                  <div className="pt-2 border-t border-[var(--border-subtle)] space-y-1.5">
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="text-[var(--text-muted)]">
                        {t(locale, "topbar.livePreview")}
                      </span>
                      <span className="font-num text-[var(--text-muted)]">
                        {channelCount} CH
                      </span>
                    </div>
                    {telemetryBus.hasData() ? (
                      <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto p-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
                        {Array.from({ length: Math.min(channelCount, 12) }, (_, i) => (
                          <span
                            key={i}
                            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--bg-card)] border border-[var(--border-subtle)] text-[10px] font-num"
                          >
                            <span
                              className="w-1.5 h-1.5 rounded-full"
                              style={{ backgroundColor: `var(${getChannelColorVar(i)})` }}
                            />
                            <span className="text-[var(--text-muted)]">
                              {getChannelLabel(i, channelAliases, derivedChannels)}
                            </span>
                            <span className="text-[var(--text-primary)]">
                              {(previewVals[i] ?? 0).toFixed(3)}
                            </span>
                          </span>
                        ))}
                      </div>
                    ) : (
                      <div className="p-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[11px] text-[var(--text-muted)]">
                        {t(locale, "topbar.livePreviewEmpty")}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <div className="inline-flex rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
                      {(
                        [
                          { id: "python", label: "Python" },
                          { id: "stm32", label: "STM32 C" },
                          { id: "arduino", label: "Arduino" },
                        ] as const
                      ).map((lang) => (
                        <button
                          key={lang.id}
                          type="button"
                          onClick={() => setSnippetLang(lang.id)}
                          className="px-2 py-0.5 rounded font-medium cursor-pointer"
                          style={{
                            backgroundColor:
                              snippetLang === lang.id ? "var(--bg-elevated)" : "transparent",
                            color:
                              snippetLang === lang.id
                                ? "var(--text-primary)"
                                : "var(--text-muted)",
                          }}
                        >
                          {lang.label}
                        </button>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => void copySnippet()}
                      className="h-6 inline-flex items-center gap-1 px-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[11px] cursor-pointer"
                    >
                      {copied ? (
                        <>
                          <Check className="w-3 h-3 text-[var(--success)]" />
                          <span>{t(locale, "common.copied")}</span>
                        </>
                      ) : (
                        <>
                          <Copy className="w-3 h-3" />
                          <span>{t(locale, "common.copy")}</span>
                        </>
                      )}
                    </button>
                  </div>
                  <pre className="p-2.5 rounded-md bg-[var(--bg-canvas)] border border-[var(--border-subtle)] font-terminal text-[10.5px] leading-4 text-[var(--text-secondary)] overflow-x-auto max-h-64 select-all">
                    {snippetCode}
                  </pre>
                </div>
              )}
            </div>
          )}
        </div>

        <button
          type="button"
          disabled={connecting}
          onClick={() => void (connected ? disconnect() : connect())}
          className="h-7 inline-flex items-center gap-1.5 px-2.5 rounded-md text-xs font-medium cursor-pointer transition shrink-0"
          style={{
            backgroundColor: connected ? "var(--bg-elevated)" : "var(--primary)",
            color: connected ? "var(--text-primary)" : "var(--primary-fg)",
            border: connected
              ? "1px solid var(--border-strong)"
              : "1px solid transparent",
          }}
        >
          {connected ? (
            <>
              <Unplug className="w-3.5 h-3.5 text-[var(--danger)]" />
              <span>{isListener ? t(locale, "common.stop") : t(locale, "common.disconnect")}</span>
            </>
          ) : (
            <>
              <Plug className="w-3.5 h-3.5" />
              <span>
                {connecting
                  ? t(locale, "common.connecting")
                  : isListener
                  ? t(locale, "common.listen")
                  : t(locale, "common.connect")}
              </span>
            </>
          )}
        </button>
      </div>

      {/* Dedicated center drag zone */}
      <div className="flex-1 min-w-[20px] h-full" />

      {/* Right Actions */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => void toggleRecording()}
          disabled={!connected && !recording}
          title={
            recording ? t(locale, "topbar.recordStopTip") : t(locale, "topbar.recordStartTip")
          }
          className="h-7 inline-flex items-center gap-1.5 px-2 rounded-md border text-xs font-num font-medium cursor-pointer transition disabled:opacity-40"
          style={{
            borderColor: recording ? "var(--danger)" : "var(--border-subtle)",
            backgroundColor: recording ? "var(--danger-soft)" : "var(--bg-elevated)",
            color: recording ? "var(--danger)" : "var(--text-primary)",
          }}
        >
          <span
            className={`w-2 h-2 rounded-full ${recording ? "animate-pulse" : ""}`}
            style={{
              backgroundColor: recording ? "var(--danger)" : "var(--text-muted)",
            }}
          />
          <span>{recording ? formatElapsed(recordingElapsedMs) : t(locale, "topbar.record")}</span>
        </button>

        {recording && (
          <button
            type="button"
            onClick={() => void addMarker("marker", "")}
            title={t(locale, "topbar.tagTip")}
            className="h-7 inline-flex items-center gap-1 px-2 rounded-md border border-[var(--accent)]/50 bg-[var(--accent-soft)] text-xs font-medium text-[var(--accent)] cursor-pointer transition"
          >
            <Flag className="w-3 h-3" />
            <span>{t(locale, "topbar.tag")}</span>
          </button>
        )}

        <button
          type="button"
          onClick={togglePause}
          title="Space"
          className="h-7 inline-flex items-center gap-1.5 px-2 rounded-md border text-xs font-medium cursor-pointer transition"
          style={{
            borderColor: paused ? "var(--warning)" : "var(--border-subtle)",
            backgroundColor: paused ? "var(--warning-soft)" : "var(--bg-elevated)",
            color: paused ? "var(--warning)" : "var(--text-primary)",
          }}
        >
          {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
          <span className="hidden xl:inline">
            {paused ? t(locale, "topbar.resume") : t(locale, "topbar.pause")}
          </span>
        </button>

        {/* Widgets Dropdown (supports multi-instance additions) */}
        <div ref={menuRef} className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className="h-7 inline-flex items-center gap-1.5 px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span className="hidden xl:inline">{t(locale, "topbar.widgets")}</span>
          </button>

          {menuOpen && (
            <div
              data-no-drag
              className="absolute right-0 mt-1.5 w-60 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-[var(--shadow-popover)] p-1.5 z-50 space-y-0.5"
            >
              <div className="px-2 py-1 text-[10px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                {t(locale, "topbar.widgetsAdd")}
              </div>
              {WIDGET_CATALOG.map((w) => {
                const label = locale === "en-US" ? w.titleEn : w.title;
                if (w.multiInstance) {
                  const count = layout.filter(
                    (x) => widgets[x.i]?.kind === w.kind
                  ).length;
                  return (
                    <button
                      key={w.kind}
                      type="button"
                      onClick={() => {
                        addWidgetInstance(w.kind);
                        setMenuOpen(false);
                      }}
                      className="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md hover:bg-[var(--bg-elevated)] text-xs cursor-pointer transition"
                    >
                      <span className="flex items-center gap-2 min-w-0">
                        <WidgetKindIcon kind={w.kind} />
                        <span className="truncate text-[var(--text-primary)]">{label}</span>
                        {count > 0 && (
                          <span className="px-1 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[10px] font-num text-[var(--text-muted)]">
                            {count}
                          </span>
                        )}
                      </span>
                      <Plus className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                    </button>
                  );
                }

                const existingItem = layout.find(
                  (x) => x.i === w.kind || widgets[x.i]?.kind === w.kind
                );
                const enabled = Boolean(existingItem);
                return (
                  <div
                    key={w.kind}
                    className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-md hover:bg-[var(--bg-elevated)] text-xs"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <WidgetKindIcon kind={w.kind} />
                      <span className="truncate text-[var(--text-primary)]">{label}</span>
                    </span>
                    <Switch
                      checked={enabled}
                      onChange={(checked) => {
                        if (checked) {
                          addWidgetInstance(w.kind);
                        } else if (existingItem) {
                          removeWidget(existingItem.i);
                        }
                      }}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={() => openSettings("agent")}
          title="External API / MCP"
          className="h-7 hidden xl:inline-flex items-center gap-1.5 px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[11px] font-num cursor-pointer transition"
        >
          <span
            className="w-1.5 h-1.5 rounded-full"
            style={{
              backgroundColor: agentBridgeStatus?.running
                ? agentBridgeConfig.txPolicy === "whitelist_auto"
                  ? "var(--warning)"
                  : "var(--success)"
                : "var(--text-muted)",
            }}
          />
          <span className="text-[var(--text-secondary)]">
            {agentBridgeStatus?.running
              ? agentBridgeConfig.txPolicy === "disabled"
                ? "API·RO"
                : agentBridgeConfig.txPolicy === "confirm"
                ? "API·CFM"
                : "API·AUTO"
              : "API·OFF"}
          </span>
        </button>

        <button
          type="button"
          onClick={toggleLocale}
          title={t(locale, "settings.language")}
          className="h-7 inline-flex items-center gap-1 px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[11px] font-num text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition"
        >
          <Languages className="w-3.5 h-3.5" />
          <span>{t(locale, "topbar.langToggle")}</span>
        </button>

        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          title={t(locale, "topbar.settings")}
          className="h-7 w-7 flex items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition"
        >
          <Settings className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          title={t(locale, "topbar.palette")}
          className="h-7 hidden xl:inline-flex items-center px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[11px] font-num text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition"
        >
          Ctrl+K
        </button>

        <button
          type="button"
          onClick={toggleTheme}
          title="Dark / Light"
          className="h-7 w-7 flex items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition"
        >
          {theme === "dark" ? (
            <Sun className="w-3.5 h-3.5" />
          ) : (
            <Moon className="w-3.5 h-3.5" />
          )}
        </button>

        <button
          type="button"
          onClick={() => void estop()}
          className="h-7 inline-flex items-center gap-1 px-2.5 rounded-md border text-xs font-semibold tracking-wide cursor-pointer transition"
          style={{
            borderColor: estopArmed ? "var(--danger)" : "rgba(239,68,68,0.45)",
            backgroundColor: estopArmed ? "var(--danger)" : "var(--danger-soft)",
            color: estopArmed ? "#ffffff" : "var(--danger)",
          }}
        >
          <OctagonAlert className="w-3.5 h-3.5" />
          <span>{t(locale, "topbar.estop")}</span>
        </button>
      </div>

      {windowFrame.showWindowControls && (
        <div className="flex items-stretch h-full shrink-0" data-no-drag>
          <div className="ml-1.5 h-4 w-px bg-[var(--border-subtle)] self-center shrink-0" />
          <button
            type="button"
            onClick={() => void windowFrame.minimize()}
            title={t(locale, "window.minimize")}
            aria-label={t(locale, "window.minimize")}
            className="w-11 h-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path d="M0 5h10" stroke="currentColor" strokeWidth="1" fill="none" />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => void windowFrame.toggleMaximize()}
            title={
              windowFrame.isMaximized
                ? t(locale, "window.restore")
                : t(locale, "window.maximize")
            }
            aria-label={
              windowFrame.isMaximized
                ? t(locale, "window.restore")
                : t(locale, "window.maximize")
            }
            className="w-11 h-full flex items-center justify-center text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
          >
            {windowFrame.isMaximized ? (
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                <path
                  d="M2.5 2.5V0.5h7v7h-2"
                  stroke="currentColor"
                  strokeWidth="1"
                  fill="none"
                />
                <rect
                  x="0.5"
                  y="2.5"
                  width="7"
                  height="7"
                  stroke="currentColor"
                  strokeWidth="1"
                  fill="none"
                />
              </svg>
            ) : (
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
                <rect
                  x="0.5"
                  y="0.5"
                  width="9"
                  height="9"
                  stroke="currentColor"
                  strokeWidth="1"
                  fill="none"
                />
              </svg>
            )}
          </button>
          <button
            type="button"
            onClick={() => void windowFrame.close()}
            title={t(locale, "window.close")}
            aria-label={t(locale, "window.close")}
            className="w-11 h-full flex items-center justify-center text-[var(--text-secondary)] hover:bg-[#e81123] hover:text-white transition-colors cursor-pointer"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
              <path
                d="M1 1l8 8M9 1l-8 8"
                stroke="currentColor"
                strokeWidth="1"
                strokeLinecap="square"
                fill="none"
              />
            </svg>
          </button>
        </div>
      )}
    </header>
  );
}
