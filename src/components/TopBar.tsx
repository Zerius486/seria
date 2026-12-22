import { useEffect, useRef, useState } from "react";
import {
  Activity,
  AudioWaveform,
  Box,
  Check,
  Code2,
  Copy,
  Flag,
  Gauge,
  LayoutGrid,
  Moon,
  OctagonAlert,
  Pause,
  Play,
  Plug,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Sun,
  Terminal,
  Unplug,
} from "lucide-react";
import { CustomSelect, type SelectOption } from "./ui/CustomSelect";
import { Switch } from "./ui/Switch";
import { useAppStore, WIDGET_CATALOG } from "../stores/useAppStore";
import type {
  PresetId,
  SourceKind,
  StreamProtocol,
  WidgetId,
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
  { value: "custom", label: "自定义...", description: "手动输入任意波特率" },
];

const PRESET_BAUDS = new Set([
  115200, 230400, 460800, 500000, 921600, 1000000, 1500000, 2000000, 3000000,
]);

function formatElapsed(ms: number): string {
  const totalSec = Math.floor(ms / 1000);
  const m = String(Math.floor(totalSec / 60)).padStart(2, "0");
  const s = String(totalSec % 60).padStart(2, "0");
  return `${m}:${s}`;
}

const PRESET_TABS: { id: PresetId; label: string }[] = [
  { id: "standard", label: "工作台" },
  { id: "scope", label: "纯示波器" },
  { id: "analysis", label: "频谱姿态" },
  { id: "blank", label: "空白" },
];

function WidgetIcon({ id }: { id: WidgetId }) {
  switch (id) {
    case "scope_1":
    case "scope_2":
      return <Activity className="w-3.5 h-3.5 text-[var(--text-primary)] shrink-0" />;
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

function buildPythonSnippet(
  sourceKind: SourceKind,
  endpoint: string,
  protocol: StreamProtocol
): string {
  const [hostPart, portPart] = endpoint.split(":");
  const host = hostPart && hostPart !== "0.0.0.0" ? hostPart : "127.0.0.1";
  const port = Number(portPart) || 9000;

  if (sourceKind === "udp") {
    if (protocol !== "just_float") {
      return `import math, socket, time
sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
t = 0.0
while True:
    ch0, ch1 = math.sin(t), math.cos(t)
    sock.sendto(f"{ch0:.4f},{ch1:.4f}\\n".encode(), ("${host}", ${port}))
    t += 0.01
    time.sleep(0.001)`;
    }
    return `import math, socket, struct, time
sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
TAIL = b"\\x00\\x00\\x80\\x7f"
t = 0.0
while True:
    pkt = struct.pack("<2f", math.sin(t), math.cos(t)) + TAIL
    sock.sendto(pkt, ("${host}", ${port}))
    t += 0.01
    time.sleep(0.001)`;
  }

  if (protocol !== "just_float") {
    return `import math, socket, time
sock = socket.create_connection(("${host}", ${port}))
t = 0.0
while True:
    sock.sendall(f"{math.sin(t):.4f},{math.cos(t):.4f}\\n".encode())
    t += 0.01
    time.sleep(0.001)`;
  }
  return `import math, socket, struct, time
sock = socket.create_connection(("${host}", ${port}))
TAIL = b"\\x00\\x00\\x80\\x7f"
t = 0.0
while True:
    sock.sendall(struct.pack("<2f", math.sin(t), math.cos(t)) + TAIL)
    t += 0.01
    time.sleep(0.001)`;
}

export function TopBar() {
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
  const refreshPorts = useAppStore((s) => s.refreshPorts);
  const connected = useAppStore((s) => s.connected);
  const connecting = useAppStore((s) => s.connecting);
  const connect = useAppStore((s) => s.connect);
  const disconnect = useAppStore((s) => s.disconnect);
  const paused = useAppStore((s) => s.paused);
  const togglePause = useAppStore((s) => s.togglePause);
  const activePreset = useAppStore((s) => s.activePreset);
  const applyPreset = useAppStore((s) => s.applyPreset);
  const layout = useAppStore((s) => s.layout);
  const addWidget = useAppStore((s) => s.addWidget);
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

  const [customBaudMode, setCustomBaudMode] = useState(
    () => !PRESET_BAUDS.has(baudRate)
  );
  const [customBaudInput, setCustomBaudInput] = useState(() => String(baudRate));
  const [menuOpen, setMenuOpen] = useState(false);
  const [snippetOpen, setSnippetOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const snippetRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen && !snippetOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
      if (snippetRef.current && !snippetRef.current.contains(e.target as Node)) {
        setSnippetOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenuOpen(false);
        setSnippetOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen, snippetOpen]);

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
      : [{ value: "", label: "无可用串口", description: "可切换到 UDP / TCP 或内置仿真" }];

  const isNetwork =
    sourceKind === "udp" || sourceKind === "tcp_server" || sourceKind === "tcp_client";
  const isListener = sourceKind === "udp" || sourceKind === "tcp_server";
  const snippetCode = buildPythonSnippet(sourceKind, networkEndpoint, protocol);

  const copySnippet = async () => {
    try {
      await navigator.clipboard.writeText(snippetCode);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <header className="h-11 flex items-center justify-between gap-2 px-3 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] shrink-0 z-30">
      <div className="flex items-center gap-2 min-w-0">
        <div className="flex items-center gap-2 select-none shrink-0">
          <div className="w-6 h-6 rounded-md flex items-center justify-center border border-[var(--border-strong)] bg-[var(--bg-elevated)]">
            <Activity className="w-3.5 h-3.5 text-[var(--text-primary)]" />
          </div>
          <span className="font-semibold text-[13px] tracking-tight text-[var(--text-primary)]">
            seria
          </span>
        </div>

        <div className="h-4 w-px bg-[var(--border-subtle)] shrink-0" />

        <div className="flex items-center gap-1.5">
          <CustomSelect
            value={sourceKind}
            options={SOURCE_OPTIONS}
            onChange={(v) => setSourceKind(v as SourceKind)}
            disabled={connected}
            className="w-[96px]"
            menuWidthClass="w-72"
          />

          {isNetwork ? (
            <div className="flex items-center gap-1">
              <input
                type="text"
                disabled={connected}
                value={networkEndpoint}
                onChange={(e) => setNetworkEndpoint(e.target.value)}
                placeholder="127.0.0.1:9000"
                className="h-7 w-[136px] px-2.5 rounded-md border border-[var(--border-subtle)] focus:border-[var(--border-strong)] bg-[var(--bg-elevated)] text-xs font-num text-[var(--text-primary)] outline-none disabled:opacity-50"
              />

              <div ref={snippetRef} className="relative">
                <button
                  type="button"
                  onClick={() => setSnippetOpen((v) => !v)}
                  title="查看 Python 推流接入代码"
                  className="h-7 w-7 flex items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition"
                >
                  <Code2 className="w-3.5 h-3.5" />
                </button>

                {snippetOpen && (
                  <div className="absolute left-0 mt-1.5 w-[410px] rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-[var(--shadow-popover)] p-2.5 z-50 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-[var(--text-primary)]">
                        Python 推流示例 ({sourceKind.toUpperCase()} · {protocol})
                      </span>
                      <button
                        type="button"
                        onClick={() => void copySnippet()}
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[11px] cursor-pointer"
                      >
                        {copied ? (
                          <>
                            <Check className="w-3 h-3 text-[var(--success)]" />
                            <span>已复制</span>
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" />
                            <span>复制</span>
                          </>
                        )}
                      </button>
                    </div>
                    <pre className="p-2 rounded bg-[var(--bg-canvas)] border border-[var(--border-subtle)] font-terminal text-[11px] leading-4 text-[var(--text-secondary)] overflow-x-auto select-all">
                      {snippetCode}
                    </pre>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <>
              <CustomSelect
                value={selectedPort}
                options={portOptions}
                onChange={setSelectedPort}
                disabled={connected}
                className="w-[138px] 2xl:w-[172px]"
                menuWidthClass="w-80"
              />
              {sourceKind === "serial" && (
                <>
                  <button
                    type="button"
                    disabled={connected}
                    onClick={() => void refreshPorts()}
                    title="刷新串口列表"
                    className="h-7 w-7 flex items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-45 cursor-pointer transition"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                  </button>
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
                    className="w-[96px]"
                    menuWidthClass="w-56"
                  />
                  {customBaudMode && (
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
                      title="自定义波特率"
                      className="h-7 w-[82px] px-2 rounded-md border border-[var(--border-subtle)] focus:border-[var(--border-strong)] bg-[var(--bg-elevated)] text-xs font-num text-[var(--text-primary)] outline-none disabled:opacity-45"
                    />
                  )}
                </>
              )}
            </>
          )}

          <CustomSelect
            value={sourceKind === "mock" ? "just_float" : protocol}
            options={PROTOCOL_OPTIONS}
            onChange={(v) => setProtocol(v as StreamProtocol)}
            disabled={connected || sourceKind === "mock"}
            className="w-[98px]"
            menuWidthClass="w-64"
          />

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
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--success)] animate-pulse" />
                <Unplug className="w-3.5 h-3.5 text-[var(--danger)]" />
                <span>{isListener ? "停止" : "断开"}</span>
              </>
            ) : (
              <>
                <Plug className="w-3.5 h-3.5" />
                <span>
                  {connecting ? "启动中" : isListener ? "监听" : "连接"}
                </span>
              </>
            )}
          </button>
        </div>
      </div>

      {/* Center: Layout Presets */}
      <div className="hidden xl:flex items-center gap-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-xs shrink-0">
        {PRESET_TABS.map((p) => {
          const active = activePreset === p.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p.id)}
              className="px-1.5 2xl:px-2 py-1 rounded-[5px] font-medium cursor-pointer transition"
              style={{
                backgroundColor: active ? "var(--bg-elevated)" : "transparent",
                color: active ? "var(--text-primary)" : "var(--text-muted)",
                boxShadow: active ? "var(--specular-top)" : "none",
              }}
            >
              {p.label}
            </button>
          );
        })}
      </div>

      {/* Right Actions */}
      <div className="flex items-center gap-1.5 shrink-0">
        <button
          type="button"
          onClick={() => void toggleRecording()}
          disabled={!connected && !recording}
          title={
            recording
              ? "停止无损录制并保存 .mcap (Ctrl+R)"
              : "开始后台无损录制 .mcap (Ctrl+R)"
          }
          className="h-7 inline-flex items-center gap-1.5 px-2 rounded-md border text-xs font-num font-medium cursor-pointer transition disabled:opacity-40"
          style={{
            borderColor: recording ? "var(--danger)" : "var(--border-subtle)",
            backgroundColor: recording ? "var(--danger-soft)" : "var(--bg-elevated)",
            color: recording ? "var(--danger)" : "var(--text-secondary)",
          }}
        >
          <span
            className={`w-2 h-2 rounded-full ${recording ? "animate-pulse" : ""}`}
            style={{
              backgroundColor: recording ? "var(--danger)" : "var(--text-muted)",
            }}
          />
          <span>{recording ? formatElapsed(recordingElapsedMs) : "REC"}</span>
        </button>

        {recording && (
          <button
            type="button"
            onClick={() => void addMarker("marker", "")}
            title="添加事件标记 Tag (快捷键 M)"
            className="h-7 inline-flex items-center gap-1 px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-xs font-num text-[var(--text-primary)] cursor-pointer transition"
          >
            <Flag className="w-3 h-3 text-[var(--accent)]" />
            <span className="hidden sm:inline">Tag</span>
          </button>
        )}

        <button
          type="button"
          onClick={togglePause}
          title={paused ? "恢复波形刷新 (Space)" : "暂停波形刷新 (Space)"}
          className="h-7 inline-flex items-center gap-1 px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-xs font-medium cursor-pointer transition"
          style={{
            color: paused ? "var(--warning)" : "var(--text-secondary)",
          }}
        >
          {paused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
          <span className="hidden sm:inline">{paused ? "继续" : "暂停"}</span>
        </button>

        <div ref={menuRef} className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className="h-7 inline-flex items-center gap-1 px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-xs font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition"
          >
            <LayoutGrid className="w-3.5 h-3.5" />
            <span>控件</span>
          </button>

          {menuOpen && (
            <div className="absolute right-0 mt-1.5 w-64 rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-[var(--shadow-popover)] p-1.5 z-50 text-xs space-y-0.5">
              <div className="px-2 py-1 text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                画布可选控件 (24 列吸附)
              </div>
              {WIDGET_CATALOG.map((w) => {
                const exists = layout.some((item) => item.i === w.id);
                return (
                  <div
                    key={w.id}
                    onClick={() => {
                      if (exists) removeWidget(w.id);
                      else addWidget(w.id);
                    }}
                    className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-md hover:bg-[var(--bg-elevated)] cursor-pointer transition"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <WidgetIcon id={w.id} />
                      <span className="truncate text-[var(--text-primary)]">
                        {w.title}
                      </span>
                    </div>
                    <Switch
                      checked={exists}
                      onChange={(next) => {
                        if (next) addWidget(w.id);
                        else removeWidget(w.id);
                      }}
                      ariaLabel={w.title}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {agentBridgeConfig.enabled && (
          <button
            type="button"
            onClick={() => openSettings("agent")}
            title="Agent / MCP 桥接状态与安全策略"
            className="hidden md:inline-flex h-7 items-center gap-1 px-2 rounded-md border text-[10px] font-num font-medium cursor-pointer transition"
            style={{
              borderColor: agentBridgeStatus?.estopLocked
                ? "var(--danger)"
                : agentBridgeConfig.txPolicy === "whitelist_auto"
                ? "var(--warning)"
                : "var(--border-subtle)",
              backgroundColor: agentBridgeStatus?.estopLocked
                ? "var(--danger-soft)"
                : agentBridgeConfig.txPolicy === "whitelist_auto"
                ? "var(--warning-soft)"
                : "var(--bg-canvas)",
              color: agentBridgeStatus?.estopLocked
                ? "var(--danger)"
                : agentBridgeConfig.txPolicy === "whitelist_auto"
                ? "var(--warning)"
                : agentBridgeConfig.txPolicy === "confirm"
                ? "var(--accent)"
                : "var(--text-muted)",
            }}
          >
            <span>
              {agentBridgeStatus?.estopLocked
                ? "MCP · LOCKED"
                : agentBridgeConfig.txPolicy === "disabled"
                ? "MCP · RO"
                : agentBridgeConfig.txPolicy === "confirm"
                ? "MCP · ASK"
                : "MCP · TX"}
            </span>
          </button>
        )}

        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          title="工作区与协议设置"
          className="h-7 w-7 flex items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition"
        >
          <Settings className="w-3.5 h-3.5" />
        </button>

        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          title="全局命令面板 (Ctrl+K)"
          className="hidden lg:inline-flex h-7 items-center px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] text-[11px] font-num text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition"
        >
          Ctrl+K
        </button>

        <button
          type="button"
          onClick={toggleTheme}
          title="切换暗/亮主题"
          className="h-7 w-7 flex items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition"
        >
          {theme === "dark" ? (
            <Sun className="w-3.5 h-3.5" />
          ) : (
            <Moon className="w-3.5 h-3.5" />
          )}
        </button>

        <div className="h-4 w-px bg-[var(--border-subtle)] mx-0.5" />

        <button
          type="button"
          onClick={() => void estop()}
          className="h-7 inline-flex items-center gap-1.5 px-2.5 rounded-md text-xs font-semibold tracking-wide cursor-pointer active:scale-95 transition"
          style={{
            backgroundColor: estopArmed ? "var(--danger)" : "var(--danger-soft)",
            color: estopArmed ? "#ffffff" : "var(--danger)",
            border: "1px solid color-mix(in srgb, var(--danger) 40%, transparent)",
          }}
        >
          <OctagonAlert className="w-3.5 h-3.5" />
          <span>E-STOP</span>
        </button>
      </div>
    </header>
  );
}
