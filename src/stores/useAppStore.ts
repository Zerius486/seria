import { create } from "zustand";
import type { Layout, LayoutItem } from "react-grid-layout";
import {
  connectPort,
  disconnectPort,
  isTauriRuntime,
  listPorts,
  saveExportFile,
  sendPayload,
  setControlSignals,
  setFftConfig,
  setHexCapture,
  setMetricsChannels,
  triggerEstop,
} from "../lib/ipc";
import { MAX_RAW_CHANNELS, telemetryBus } from "../lib/telemetryBus";
import type {
  ChecksumKind,
  ControlMetrics,
  CustomSliderDef,
  DerivedChannelDef,
  LogEntry,
  MetricSnapshot,
  PortInfo,
  PresetId,
  QuickCommandDef,
  ScopeWidgetId,
  SourceKind,
  StreamProtocol,
  StructSchema,
  TimebaseMode,
  WidgetId,
  WidgetMeta,
} from "../types/telemetry";

const WORKSPACE_STORAGE_KEY = "seria.workspace.v1";

export const WIDGET_CATALOG: WidgetMeta[] = [
  { id: "scope_1", title: "示波器 #1", minW: 8, minH: 6, defaultW: 16, defaultH: 12 },
  { id: "scope_2", title: "示波器 #2", minW: 8, minH: 5, defaultW: 16, defaultH: 13 },
  { id: "metrics", title: "实时指标统计", minW: 6, minH: 7, defaultW: 8, defaultH: 16 },
  { id: "fft", title: "实时 FFT 频谱", minW: 8, minH: 6, defaultW: 12, defaultH: 10 },
  { id: "attitude", title: "3D 姿态指示", minW: 6, minH: 7, defaultW: 8, defaultH: 10 },
  { id: "controls", title: "指令与参数发送台", minW: 6, minH: 7, defaultW: 8, defaultH: 12 },
  { id: "terminal", title: "串口终端 / HEX", minW: 6, minH: 5, defaultW: 8, defaultH: 9 },
];

export const PRESET_LAYOUTS: Record<PresetId, LayoutItem[]> = {
  standard: [
    { i: "scope_1", x: 0, y: 0, w: 16, h: 12, minW: 8, minH: 6 },
    { i: "metrics", x: 16, y: 0, w: 8, h: 16, minW: 6, minH: 7 },
    { i: "scope_2", x: 0, y: 12, w: 16, h: 13, minW: 8, minH: 5 },
    { i: "terminal", x: 16, y: 16, w: 8, h: 9, minW: 6, minH: 5 },
  ],
  scope: [
    { i: "scope_1", x: 0, y: 0, w: 24, h: 13, minW: 8, minH: 6 },
    { i: "scope_2", x: 0, y: 13, w: 24, h: 12, minW: 8, minH: 5 },
  ],
  analysis: [
    { i: "scope_1", x: 0, y: 0, w: 16, h: 13, minW: 8, minH: 6 },
    { i: "attitude", x: 16, y: 0, w: 8, h: 13, minW: 6, minH: 7 },
    { i: "fft", x: 0, y: 13, w: 16, h: 12, minW: 8, minH: 6 },
    { i: "metrics", x: 16, y: 13, w: 8, h: 12, minW: 6, minH: 7 },
  ],
  blank: [],
};

const DEFAULT_STRUCT_SCHEMA: StructSchema = {
  headerHex: "AA 55",
  fields: [
    { name: "ch0", dataType: "i16", endian: "le", scale: 0.01 },
    { name: "ch1", dataType: "i16", endian: "le", scale: 0.01 },
  ],
  checksum: "crc16_modbus",
};

const EMPTY_METRICS: ControlMetrics = {
  currentErr: 0,
  rmse: 0,
  mae: 0,
  maxAbsErr: 0,
  iae: 0,
  itae: 0,
  overshootPct: null,
  riseTimeMs: null,
  settlingTimeMs: null,
  steadyStateErr: null,
};

interface PersistedWorkspace {
  theme: "dark" | "light";
  sourceKind: SourceKind;
  protocol: StreamProtocol;
  networkEndpoint: string;
  baudRate: number;
  timebaseMode: TimebaseMode;
  sampleRateHz: number;
  timestampChannel: number;
  autoReconnect: boolean;
  regexPattern: string;
  structSchema: StructSchema;
  channelAliases: Record<number, string>;
  derivedChannels: DerivedChannelDef[];
  scopeBindings: Record<ScopeWidgetId, number[]>;
  metricsRefChannel: number;
  metricsActualChannel: number;
  fftChannel: number;
  fftWindowSize: number;
  estopPayload: string;
  estopMode: "text" | "hex";
  activePreset: PresetId;
  layout: LayoutItem[];
  customSliders: CustomSliderDef[];
  quickCommands: QuickCommandDef[];
}

function loadWorkspace(): Partial<PersistedWorkspace> {
  try {
    const raw = localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Partial<PersistedWorkspace>;
  } catch {
    return {};
  }
}

function saveWorkspace(state: AppState) {
  try {
    const snapshot: PersistedWorkspace = {
      theme: state.theme,
      sourceKind: state.sourceKind,
      protocol: state.protocol,
      networkEndpoint: state.networkEndpoint,
      baudRate: state.baudRate,
      timebaseMode: state.timebaseMode,
      sampleRateHz: state.sampleRateHz,
      timestampChannel: state.timestampChannel,
      autoReconnect: state.autoReconnect,
      regexPattern: state.regexPattern,
      structSchema: state.structSchema,
      channelAliases: state.channelAliases,
      derivedChannels: state.derivedChannels,
      scopeBindings: state.scopeBindings,
      metricsRefChannel: state.metricsRefChannel,
      metricsActualChannel: state.metricsActualChannel,
      fftChannel: state.fftChannel,
      fftWindowSize: state.fftWindowSize,
      estopPayload: state.estopPayload,
      estopMode: state.estopMode,
      activePreset: state.activePreset,
      layout: state.layout,
      customSliders: state.customSliders,
      quickCommands: state.quickCommands,
    };
    localStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(snapshot));
  } catch {
    // ignore storage quota failures
  }
}

let logCounter = 1;
let lastUiStatsUpdate = 0;

function formatNow(): string {
  const d = new Date();
  return `${d.toTimeString().slice(0, 8)}.${String(d.getMilliseconds()).padStart(3, "0")}`;
}

interface AppState {
  theme: "dark" | "light";
  sourceKind: SourceKind;
  protocol: StreamProtocol;
  networkEndpoint: string;
  ports: PortInfo[];
  selectedPort: string;
  baudRate: number;
  connected: boolean;
  reconnecting: boolean;
  connecting: boolean;
  paused: boolean;
  estopArmed: boolean;
  errorMessage: string | null;

  timebaseMode: TimebaseMode;
  sampleRateHz: number;
  timestampChannel: number;
  autoReconnect: boolean;
  regexPattern: string;
  structSchema: StructSchema;
  dtr: boolean;
  rts: boolean;
  estopPayload: string;
  estopMode: "text" | "hex";

  channelCount: number;
  channelAliases: Record<number, string>;
  derivedChannels: DerivedChannelDef[];
  scopeBindings: Record<ScopeWidgetId, number[]>;
  metricsRefChannel: number;
  metricsActualChannel: number;

  fftChannel: number;
  fftWindowSize: number;
  hexCapture: boolean;

  customSliders: CustomSliderDef[];
  quickCommands: QuickCommandDef[];

  frameRateHz: number;
  renderFps: number;
  droppedFrames: number;
  rxBytesPerSec: number;
  metrics: ControlMetrics;

  activePreset: PresetId;
  layout: LayoutItem[];
  snapshots: MetricSnapshot[];
  logs: LogEntry[];

  settingsOpen: boolean;
  paletteOpen: boolean;

  setSettingsOpen: (open: boolean) => void;
  setPaletteOpen: (open: boolean) => void;
  setTheme: (theme: "dark" | "light") => void;
  toggleTheme: () => void;
  setSourceKind: (kind: SourceKind) => void;
  setProtocol: (protocol: StreamProtocol) => void;
  setNetworkEndpoint: (endpoint: string) => void;
  refreshPorts: () => Promise<void>;
  setSelectedPort: (port: string) => void;
  setBaudRate: (baud: number) => void;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  togglePause: () => void;
  clearError: () => void;

  setTimebaseConfig: (partial: {
    timebaseMode?: TimebaseMode;
    sampleRateHz?: number;
    timestampChannel?: number;
    autoReconnect?: boolean;
    regexPattern?: string;
    structSchema?: StructSchema;
    estopPayload?: string;
    estopMode?: "text" | "hex";
  }) => void;

  toggleDtr: () => Promise<void>;
  toggleRts: () => Promise<void>;
  setFftParams: (channel: number, windowSize: number, enabled?: boolean) => Promise<void>;
  setHexCaptureEnabled: (enabled: boolean) => Promise<void>;

  applyPreset: (preset: PresetId) => void;
  setLayout: (next: Layout) => void;
  addWidget: (id: WidgetId) => void;
  removeWidget: (id: WidgetId) => void;

  toggleScopeChannel: (scopeId: ScopeWidgetId, chIdx: number) => void;
  setMetricsBinding: (refCh: number, actualCh: number) => Promise<void>;
  setChannelAlias: (chIdx: number, alias: string) => void;
  upsertDerivedChannel: (def: DerivedChannelDef) => void;
  removeDerivedChannel: (id: number) => void;

  addCustomSlider: (slider: CustomSliderDef) => void;
  updateCustomSlider: (id: string, partial: Partial<CustomSliderDef>) => void;
  removeCustomSlider: (id: string) => void;

  addQuickCommand: (cmd: QuickCommandDef) => void;
  removeQuickCommand: (id: string) => void;

  estop: () => Promise<void>;
  dispatchPayload: (
    payload: string,
    mode: "text" | "hex",
    lineEnding: "lf" | "crlf" | "none",
    checksum: ChecksumKind
  ) => Promise<void>;

  recordSnapshot: () => void;
  clearSnapshots: () => void;
  pushLog: (level: string, message: string) => void;
  clearLogs: () => void;
  exportWorkspaceJson: () => string;
  importWorkspaceJson: (raw: string) => boolean;
  saveExport: (filename: string, content: string) => Promise<void>;
}

const persisted = loadWorkspace();
const initialDerived = persisted.derivedChannels ?? [];
telemetryBus.setDerivedDefs(initialDerived);

export const useAppStore = create<AppState>((set, get) => ({
  theme: persisted.theme ?? "dark",
  sourceKind: persisted.sourceKind ?? "mock",
  protocol: persisted.protocol ?? "just_float",
  networkEndpoint: persisted.networkEndpoint ?? "127.0.0.1:9000",
  ports: [
    {
      name: "MOCK://demo-6ch-1khz",
      portType: "mock",
      description: "内置 1kHz 6 通道测试流 (CH0~CH5 JustFloat)",
    },
    {
      name: "MOCK://imu-6ch-1khz",
      portType: "mock",
      description: "内置 1kHz 6 通道振动/陀螺仪测试流 (CH0~CH5)",
    },
  ],
  selectedPort: "MOCK://demo-6ch-1khz",
  baudRate: persisted.baudRate ?? 921600,
  connected: false,
  reconnecting: false,
  connecting: false,
  paused: false,
  estopArmed: false,
  errorMessage: null,

  timebaseMode: persisted.timebaseMode ?? "fixed_rate",
  sampleRateHz: persisted.sampleRateHz ?? 1000,
  timestampChannel: persisted.timestampChannel ?? 0,
  autoReconnect: persisted.autoReconnect ?? true,
  regexPattern: persisted.regexPattern ?? "",
  structSchema: persisted.structSchema ?? DEFAULT_STRUCT_SCHEMA,
  dtr: false,
  rts: false,
  estopPayload: persisted.estopPayload ?? "ESTOP",
  estopMode: persisted.estopMode ?? "text",

  channelCount: 6,
  channelAliases: persisted.channelAliases ?? {},
  derivedChannels: initialDerived,
  scopeBindings: persisted.scopeBindings ?? {
    scope_1: [0, 1, 2],
    scope_2: [3, 4, 5],
  },
  metricsRefChannel: persisted.metricsRefChannel ?? 0,
  metricsActualChannel: persisted.metricsActualChannel ?? 1,

  fftChannel: persisted.fftChannel ?? 0,
  fftWindowSize: persisted.fftWindowSize ?? 1024,
  hexCapture: false,

  customSliders: persisted.customSliders ?? [],
  quickCommands: persisted.quickCommands ?? [],

  frameRateHz: 0,
  renderFps: 0,
  droppedFrames: 0,
  rxBytesPerSec: 0,
  metrics: EMPTY_METRICS,

  activePreset: persisted.activePreset ?? "standard",
  layout:
    persisted.layout && Array.isArray(persisted.layout)
      ? persisted.layout
      : PRESET_LAYOUTS.standard.map((x) => ({ ...x })),
  snapshots: [],
  logs: [
    {
      id: logCounter++,
      ts: formatNow(),
      level: "INFO",
      message: "seria v1.0.0 ready · Ctrl+K for command palette",
    },
  ],

  settingsOpen: false,
  paletteOpen: false,

  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),

  setTheme: (theme) => {
    document.documentElement.dataset.theme = theme;
    set({ theme });
    saveWorkspace(get());
  },

  toggleTheme: () => {
    const next = get().theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    set({ theme: next });
    saveWorkspace(get());
  },

  setSourceKind: (sourceKind) => {
    const { ports, networkEndpoint } = get();
    if (sourceKind === "mock") {
      const firstMock =
        ports.find((p) => p.portType === "mock")?.name ?? "MOCK://demo-6ch-1khz";
      set({
        sourceKind,
        selectedPort: firstMock,
        protocol: "just_float",
      });
    } else if (sourceKind === "serial") {
      const firstHw = ports.find((p) => p.portType !== "mock")?.name ?? "";
      set({
        sourceKind,
        selectedPort: firstHw,
      });
    } else if (sourceKind === "udp") {
      set({
        sourceKind,
        networkEndpoint:
          networkEndpoint === "127.0.0.1:9001" || !networkEndpoint
            ? "127.0.0.1:9000"
            : networkEndpoint,
      });
    } else {
      set({
        sourceKind,
        networkEndpoint:
          networkEndpoint === "127.0.0.1:9000" || !networkEndpoint
            ? "127.0.0.1:9001"
            : networkEndpoint,
      });
    }
    saveWorkspace(get());
  },

  setProtocol: (protocol) => {
    set({ protocol });
    saveWorkspace(get());
  },

  setNetworkEndpoint: (networkEndpoint) => {
    set({ networkEndpoint });
    saveWorkspace(get());
  },

  refreshPorts: async () => {
    if (!isTauriRuntime()) return;
    try {
      const ports = await listPorts();
      const { sourceKind, selectedPort } = get();
      if (sourceKind === "serial") {
        const hw = ports.filter((p) => p.portType !== "mock");
        const exists = hw.some((p) => p.name === selectedPort);
        set({
          ports,
          selectedPort: exists ? selectedPort : hw[0]?.name ?? "",
        });
      } else {
        set({ ports });
      }
    } catch (err) {
      set({ errorMessage: String(err) });
    }
  },

  setSelectedPort: (selectedPort) => set({ selectedPort }),

  setBaudRate: (baudRate) => {
    set({ baudRate });
    saveWorkspace(get());
  },

  connect: async () => {
    const state = get();
    if (!isTauriRuntime()) {
      set({
        errorMessage:
          "当前在纯浏览器预览模式，请通过 `pnpm tauri:dev` 启动桌面端以连接数据流。",
      });
      return;
    }

    const endpoint =
      state.sourceKind === "udp" ||
      state.sourceKind === "tcp_server" ||
      state.sourceKind === "tcp_client"
        ? state.networkEndpoint.trim()
        : state.selectedPort;

    if (!endpoint) {
      set({
        errorMessage:
          state.sourceKind === "serial"
            ? "未检测到可用硬件串口，可先切换为 UDP 监听 / TCP 或内置仿真。"
            : "请先输入有效的地址和端口 (例如 127.0.0.1:9000)。",
      });
      return;
    }

    set({
      connecting: true,
      reconnecting: false,
      errorMessage: null,
      estopArmed: false,
    });
    telemetryBus.clear();

    try {
      await setMetricsChannels(state.metricsRefChannel, state.metricsActualChannel);
      const hasFftWidget = state.layout.some((item) => item.i === "fft");
      await setFftConfig(hasFftWidget, state.fftChannel, state.fftWindowSize);
      await setHexCapture(state.hexCapture);

      await connectPort(
        {
          sourceKind: state.sourceKind,
          endpoint,
          baudRate: state.baudRate,
          protocol: state.sourceKind === "mock" ? "just_float" : state.protocol,
          timebaseMode: state.timebaseMode,
          sampleRateHz: state.sampleRateHz,
          timestampChannel: state.timestampChannel,
          autoReconnect: state.autoReconnect,
          regexPattern: state.regexPattern || undefined,
          structSchema: state.structSchema,
        },
        (ev) => {
          if (ev.kind === "batch") {
            telemetryBus.pushBatch(ev.timestampsMs, ev.channels, ev.channelCount);
            const now = performance.now();
            if (now - lastUiStatsUpdate >= 100) {
              lastUiStatsUpdate = now;
              set({
                channelCount: Math.max(
                  1,
                  Math.min(MAX_RAW_CHANNELS, ev.channelCount)
                ),
                frameRateHz: ev.frameRateHz,
                renderFps: telemetryBus.currentFps,
                droppedFrames: ev.droppedFrames,
                rxBytesPerSec: ev.rxBytesPerSec,
                metrics: ev.metrics,
              });
            }
          } else if (ev.kind === "fft") {
            telemetryBus.pushFft(ev.frame);
          } else if (ev.kind === "rawHex") {
            telemetryBus.pushRawHex(ev.bytes);
          } else if (ev.kind === "status") {
            if (ev.state === "reconnecting") {
              set({ reconnecting: true });
            } else if (ev.state === "connected") {
              set({ reconnecting: false, selectedPort: ev.message });
            }
          } else if (ev.kind === "log") {
            get().pushLog(ev.level, ev.message);
          } else if (ev.kind === "disconnected") {
            get().pushLog("ERR", ev.reason);
            set({
              connected: false,
              reconnecting: false,
              frameRateHz: 0,
              renderFps: 0,
              rxBytesPerSec: 0,
              errorMessage: ev.reason,
            });
          }
        }
      );

      set({ connected: true, connecting: false });
    } catch (err) {
      const msg = String(err);
      get().pushLog("ERR", msg);
      set({
        connected: false,
        reconnecting: false,
        connecting: false,
        errorMessage: msg,
      });
    }
  },

  disconnect: async () => {
    if (!isTauriRuntime()) return;
    try {
      await disconnectPort();
      get().pushLog("INFO", "Stream closed");
    } finally {
      set({
        connected: false,
        reconnecting: false,
        frameRateHz: 0,
        renderFps: 0,
        rxBytesPerSec: 0,
      });
    }
  },

  togglePause: () => {
    const next = !get().paused;
    telemetryBus.paused = next;
    set({ paused: next });
  },

  clearError: () => set({ errorMessage: null }),

  setTimebaseConfig: (partial) => {
    set(partial);
    saveWorkspace(get());
  },

  toggleDtr: async () => {
    const next = !get().dtr;
    set({ dtr: next });
    if (get().connected && isTauriRuntime()) {
      try {
        await setControlSignals(next, undefined);
      } catch (err) {
        get().pushLog("ERR", String(err));
      }
    }
  },

  toggleRts: async () => {
    const next = !get().rts;
    set({ rts: next });
    if (get().connected && isTauriRuntime()) {
      try {
        await setControlSignals(undefined, next);
      } catch (err) {
        get().pushLog("ERR", String(err));
      }
    }
  },

  setFftParams: async (channel, windowSize, enabled = true) => {
    set({ fftChannel: channel, fftWindowSize: windowSize });
    saveWorkspace(get());
    if (isTauriRuntime()) {
      try {
        await setFftConfig(enabled, channel, windowSize);
      } catch (err) {
        get().pushLog("ERR", String(err));
      }
    }
  },

  setHexCaptureEnabled: async (enabled) => {
    set({ hexCapture: enabled });
    if (isTauriRuntime()) {
      try {
        await setHexCapture(enabled);
      } catch (err) {
        get().pushLog("ERR", String(err));
      }
    }
  },

  applyPreset: (preset) => {
    set({
      activePreset: preset,
      layout: PRESET_LAYOUTS[preset].map((x) => ({ ...x })),
    });
    saveWorkspace(get());
  },

  setLayout: (next) => {
    set({ layout: next.map((x) => ({ ...x })) });
    saveWorkspace(get());
  },

  addWidget: (id) => {
    const { layout } = get();
    if (layout.some((x) => x.i === id)) return;
    const meta = WIDGET_CATALOG.find((w) => w.id === id);
    if (!meta) return;
    const maxY = layout.reduce((acc, item) => Math.max(acc, item.y + item.h), 0);
    set({
      layout: [
        ...layout,
        {
          i: id,
          x: 0,
          y: maxY,
          w: meta.defaultW,
          h: meta.defaultH,
          minW: meta.minW,
          minH: meta.minH,
        },
      ],
    });
    saveWorkspace(get());
  },

  removeWidget: (id) => {
    set({ layout: get().layout.filter((item) => item.i !== id) });
    saveWorkspace(get());
  },

  toggleScopeChannel: (scopeId, chIdx) => {
    const current = get().scopeBindings[scopeId] ?? [];
    const exists = current.includes(chIdx);
    const next = exists
      ? current.filter((c) => c !== chIdx)
      : [...current, chIdx].sort((a, b) => a - b);
    set({
      scopeBindings: {
        ...get().scopeBindings,
        [scopeId]: next,
      },
    });
    saveWorkspace(get());
  },

  setMetricsBinding: async (refCh, actualCh) => {
    set({ metricsRefChannel: refCh, metricsActualChannel: actualCh });
    saveWorkspace(get());
    if (isTauriRuntime()) {
      try {
        await setMetricsChannels(refCh, actualCh);
      } catch (err) {
        get().pushLog("ERR", String(err));
      }
    }
  },

  setChannelAlias: (chIdx, alias) => {
    set({
      channelAliases: {
        ...get().channelAliases,
        [chIdx]: alias,
      },
    });
    saveWorkspace(get());
  },

  upsertDerivedChannel: (def) => {
    const others = get().derivedChannels.filter((d) => d.id !== def.id);
    const next = [...others, def].sort((a, b) => a.id - b.id);
    telemetryBus.setDerivedDefs(next);
    set({ derivedChannels: next });
    saveWorkspace(get());
  },

  removeDerivedChannel: (id) => {
    const next = get().derivedChannels.filter((d) => d.id !== id);
    telemetryBus.setDerivedDefs(next);
    set({ derivedChannels: next });
    saveWorkspace(get());
  },

  addCustomSlider: (slider) => {
    set({ customSliders: [...get().customSliders, slider] });
    saveWorkspace(get());
  },

  updateCustomSlider: (id, partial) => {
    set({
      customSliders: get().customSliders.map((s) =>
        s.id === id ? { ...s, ...partial } : s
      ),
    });
    saveWorkspace(get());
  },

  removeCustomSlider: (id) => {
    set({
      customSliders: get().customSliders.filter((s) => s.id !== id),
    });
    saveWorkspace(get());
  },

  addQuickCommand: (cmd) => {
    set({ quickCommands: [...get().quickCommands, cmd] });
    saveWorkspace(get());
  },

  removeQuickCommand: (id) => {
    set({
      quickCommands: get().quickCommands.filter((c) => c.id !== id),
    });
    saveWorkspace(get());
  },

  estop: async () => {
    const { estopPayload, estopMode, connected, pushLog } = get();
    set({ estopArmed: true });
    if (connected && isTauriRuntime()) {
      try {
        await triggerEstop(estopPayload, estopMode);
        pushLog("ERR", `TX E-STOP (${estopMode.toUpperCase()}): ${estopPayload}`);
      } catch (err) {
        pushLog("ERR", String(err));
      }
    } else {
      pushLog("ERR", "E-STOP triggered (not connected)");
    }
  },

  dispatchPayload: async (payload, mode, lineEnding, checksum) => {
    const trimmed = payload.trim();
    if (!trimmed) return;
    get().pushLog(
      "INFO",
      `TX [${mode.toUpperCase()}${checksum !== "none" ? `+${checksum}` : ""}] ${trimmed}`
    );
    if (get().connected && isTauriRuntime()) {
      try {
        await sendPayload(trimmed, mode, lineEnding, checksum);
      } catch (err) {
        get().pushLog("ERR", String(err));
      }
    }
  },

  recordSnapshot: () => {
    const {
      metricsRefChannel,
      metricsActualChannel,
      channelAliases,
      derivedChannels,
      metrics,
      snapshots,
    } = get();
    const refLbl =
      channelAliases[metricsRefChannel]?.trim() || `CH${metricsRefChannel}`;
    const actLbl =
      derivedChannels.find((d) => 16 + d.id === metricsActualChannel)?.label ||
      channelAliases[metricsActualChannel]?.trim() ||
      `CH${metricsActualChannel}`;
    const snap: MetricSnapshot = {
      id: `${Date.now()}`,
      label: `${refLbl} → ${actLbl} @ ${formatNow().slice(0, 8)}`,
      overshoot:
        metrics.overshootPct !== null
          ? `${metrics.overshootPct.toFixed(1)}%`
          : "--",
      settling:
        metrics.settlingTimeMs !== null
          ? `${Math.round(metrics.settlingTimeMs)}ms`
          : "--",
      rmse: `${metrics.rmse.toFixed(2)}`,
      iae: `${metrics.iae.toFixed(2)}`,
    };
    set({ snapshots: [snap, ...snapshots].slice(0, 12) });
  },

  clearSnapshots: () => set({ snapshots: [] }),

  pushLog: (level, message) => {
    set({
      logs: [
        { id: logCounter++, ts: formatNow(), level, message },
        ...get().logs,
      ].slice(0, 120),
    });
  },

  clearLogs: () => set({ logs: [] }),

  exportWorkspaceJson: () => {
    const s = get();
    return JSON.stringify(
      {
        version: "1.0.0",
        theme: s.theme,
        sourceKind: s.sourceKind,
        protocol: s.protocol,
        networkEndpoint: s.networkEndpoint,
        baudRate: s.baudRate,
        timebaseMode: s.timebaseMode,
        sampleRateHz: s.sampleRateHz,
        timestampChannel: s.timestampChannel,
        autoReconnect: s.autoReconnect,
        regexPattern: s.regexPattern,
        structSchema: s.structSchema,
        channelAliases: s.channelAliases,
        derivedChannels: s.derivedChannels,
        scopeBindings: s.scopeBindings,
        metricsRefChannel: s.metricsRefChannel,
        metricsActualChannel: s.metricsActualChannel,
        fftChannel: s.fftChannel,
        fftWindowSize: s.fftWindowSize,
        estopPayload: s.estopPayload,
        estopMode: s.estopMode,
        activePreset: s.activePreset,
        layout: s.layout,
        customSliders: s.customSliders,
        quickCommands: s.quickCommands,
      },
      null,
      2
    );
  },

  importWorkspaceJson: (raw) => {
    try {
      const parsed = JSON.parse(raw) as Partial<PersistedWorkspace>;
      const derived = parsed.derivedChannels ?? get().derivedChannels;
      telemetryBus.setDerivedDefs(derived);
      set({
        theme: parsed.theme ?? get().theme,
        sourceKind: parsed.sourceKind ?? get().sourceKind,
        protocol: parsed.protocol ?? get().protocol,
        networkEndpoint: parsed.networkEndpoint ?? get().networkEndpoint,
        baudRate: parsed.baudRate ?? get().baudRate,
        timebaseMode: parsed.timebaseMode ?? get().timebaseMode,
        sampleRateHz: parsed.sampleRateHz ?? get().sampleRateHz,
        timestampChannel: parsed.timestampChannel ?? get().timestampChannel,
        autoReconnect: parsed.autoReconnect ?? get().autoReconnect,
        regexPattern: parsed.regexPattern ?? get().regexPattern,
        structSchema: parsed.structSchema ?? get().structSchema,
        channelAliases: parsed.channelAliases ?? get().channelAliases,
        derivedChannels: derived,
        scopeBindings: parsed.scopeBindings ?? get().scopeBindings,
        metricsRefChannel: parsed.metricsRefChannel ?? get().metricsRefChannel,
        metricsActualChannel:
          parsed.metricsActualChannel ?? get().metricsActualChannel,
        fftChannel: parsed.fftChannel ?? get().fftChannel,
        fftWindowSize: parsed.fftWindowSize ?? get().fftWindowSize,
        estopPayload: parsed.estopPayload ?? get().estopPayload,
        estopMode: parsed.estopMode ?? get().estopMode,
        activePreset: parsed.activePreset ?? get().activePreset,
        layout: Array.isArray(parsed.layout) ? parsed.layout : get().layout,
        customSliders: parsed.customSliders ?? get().customSliders,
        quickCommands: parsed.quickCommands ?? get().quickCommands,
      });
      saveWorkspace(get());
      get().pushLog("OK", "Workspace profile imported");
      return true;
    } catch {
      return false;
    }
  },

  saveExport: async (filename, content) => {
    if (!isTauriRuntime()) {
      const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      get().pushLog("OK", `Exported ${filename}`);
      return;
    }
    try {
      const savedPath = await saveExportFile(filename, content);
      get().pushLog("OK", `Exported -> ${savedPath}`);
    } catch (err) {
      get().pushLog("ERR", String(err));
    }
  },
}));
