import { create } from "zustand";
import type { Layout, LayoutItem } from "react-grid-layout";
import {
  addRecordMarker,
  configureAgentBridge,
  connectPort,
  disconnectPort,
  exportMcapToCsv,
  getAgentBridgeStatus,
  getRecordingStatus,
  getSessionState,
  isTauriRuntime,
  listPorts,
  resetEstop,
  resetMetrics,
  resolveAgentAction,
  saveExportFile,
  sendPayload,
  setControlSignals,
  setDerivedChannels,
  setFftConfig,
  setHexCapture,
  setMetricsChannels,
  startPeriodicTx,
  startRecording,
  stopPeriodicTx,
  stopRecording,
  syncAgentWorkspace,
  triggerEstop,
} from "../lib/ipc";
import { MAX_RAW_CHANNELS, telemetryBus } from "../lib/telemetryBus";
import type {
  AgentBridgeConfig,
  AgentBridgeStatus,
  AttitudeBinding,
  ChecksumKind,
  ControlMetrics,
  CustomSliderDef,
  DerivedChannelDef,
  LogEntry,
  MetricSnapshot,
  PendingAgentAction,
  PortInfo,
  PresetId,
  QuickCommandDef,
  RecordingSummary,
  ScopeWidgetId,
  SerialDataBits,
  SerialFlowControl,
  SerialParity,
  SerialStopBits,
  SettingsTab,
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
  dataBits: SerialDataBits;
  parity: SerialParity;
  stopBits: SerialStopBits;
  flowControl: SerialFlowControl;
  timebaseMode: TimebaseMode;
  sampleRateHz: number;
  timestampChannel: number;
  autoReconnect: boolean;
  regexPattern: string;
  structSchema: StructSchema;
  echoParsedLines: boolean;
  channelAliases: Record<number, string>;
  channelUnits: Record<number, string>;
  derivedChannels: DerivedChannelDef[];
  scopeBindings: Record<ScopeWidgetId, number[]>;
  metricsRefChannel: number;
  metricsActualChannel: number;
  fftChannel: number;
  fftWindowSize: number;
  attitudeBinding: AttitudeBinding;
  estopPayload: string;
  estopMode: "text" | "hex";
  portSignalPresets?: Record<string, { dtr: boolean; rts: boolean }>;
  sessionsDir: string;
  agentBridgeConfig: AgentBridgeConfig;
  activePreset: PresetId;
  layout: LayoutItem[];
  customSliders: CustomSliderDef[];
  quickCommands: QuickCommandDef[];
}

const DEFAULT_AGENT_BRIDGE_CONFIG: AgentBridgeConfig = {
  enabled: true,
  port: 17420,
  txPolicy: "disabled",
  maxStepRatio: 0.25,
  minCooldownMs: 300,
};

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
      dataBits: state.dataBits,
      parity: state.parity,
      stopBits: state.stopBits,
      flowControl: state.flowControl,
      timebaseMode: state.timebaseMode,
      sampleRateHz: state.sampleRateHz,
      timestampChannel: state.timestampChannel,
      autoReconnect: state.autoReconnect,
      regexPattern: state.regexPattern,
      structSchema: state.structSchema,
      echoParsedLines: state.echoParsedLines,
      channelAliases: state.channelAliases,
      channelUnits: state.channelUnits,
      derivedChannels: state.derivedChannels,
      scopeBindings: state.scopeBindings,
      metricsRefChannel: state.metricsRefChannel,
      metricsActualChannel: state.metricsActualChannel,
      fftChannel: state.fftChannel,
      fftWindowSize: state.fftWindowSize,
      attitudeBinding: state.attitudeBinding,
      estopPayload: state.estopPayload,
      estopMode: state.estopMode,
      portSignalPresets: state.portSignalPresets,
      sessionsDir: state.sessionsDir,
      agentBridgeConfig: state.agentBridgeConfig,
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

function syncAgentWorkspaceNow(state: AppState) {
  if (!isTauriRuntime()) return;
  void syncAgentWorkspace({
    sliders: state.customSliders.map((s) => ({
      id: s.id,
      name: s.name,
      val: s.val,
      min: s.min,
      max: s.max,
      step: s.step,
      digits: s.digits,
      template: s.template,
      mode: s.mode,
      lineEnding: s.lineEnding,
      checksum: s.checksum,
    })),
    commands: state.quickCommands.map((c) => ({
      id: c.id,
      name: c.name,
      payload: c.payload,
      mode: c.mode,
      lineEnding: c.lineEnding,
      checksum: c.checksum,
    })),
    channelAliases: state.channelAliases,
    channelUnits: state.channelUnits,
    sessionsDir: state.sessionsDir,
  }).catch(() => {});
}

export interface ToastItem {
  id: number;
  level: "success" | "info" | "error";
  title: string;
  detail?: string;
}

let logCounter = 1;
let toastCounter = 1;
let lastUiStatsUpdate = 0;
let recordPollTimer: number | null = null;

function stopRecordPoller() {
  if (recordPollTimer !== null) {
    window.clearInterval(recordPollTimer);
    recordPollTimer = null;
  }
}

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
  dataBits: SerialDataBits;
  parity: SerialParity;
  stopBits: SerialStopBits;
  flowControl: SerialFlowControl;
  connected: boolean;
  reconnecting: boolean;
  connecting: boolean;
  paused: boolean;
  estopArmed: boolean;
  estopSeq: number;
  errorMessage: string | null;

  recording: boolean;
  recordingFrames: number;
  recordingMarkers: number;
  recordingElapsedMs: number;
  lastRecording: RecordingSummary | null;
  sessionsDir: string;

  timebaseMode: TimebaseMode;
  sampleRateHz: number;
  timestampChannel: number;
  autoReconnect: boolean;
  regexPattern: string;
  structSchema: StructSchema;
  echoParsedLines: boolean;
  dtr: boolean;
  rts: boolean;
  portSignalPresets: Record<string, { dtr: boolean; rts: boolean }>;
  activePeriodicLoops: Record<string, boolean>;
  estopPayload: string;
  estopMode: "text" | "hex";

  channelCount: number;
  channelAliases: Record<number, string>;
  channelUnits: Record<number, string>;
  derivedChannels: DerivedChannelDef[];
  scopeBindings: Record<ScopeWidgetId, number[]>;
  metricsRefChannel: number;
  metricsActualChannel: number;

  fftChannel: number;
  fftWindowSize: number;
  hexCapture: boolean;
  attitudeBinding: AttitudeBinding;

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
  settingsTab: SettingsTab;
  paletteOpen: boolean;
  toasts: ToastItem[];

  agentBridgeConfig: AgentBridgeConfig;
  agentBridgeStatus: AgentBridgeStatus | null;
  pendingAgentAction: PendingAgentAction | null;

  setSettingsOpen: (open: boolean) => void;
  openSettings: (tab?: SettingsTab) => void;
  setSettingsTab: (tab: SettingsTab) => void;
  setPaletteOpen: (open: boolean) => void;

  initAgentBridge: () => Promise<void>;
  updateAgentBridgeConfig: (partial: Partial<AgentBridgeConfig>) => Promise<void>;
  setPendingAgentAction: (action: PendingAgentAction | null) => void;
  resolvePendingAgentAction: (approved: boolean) => Promise<void>;
  applyAgentSliderVal: (id: string, val: number) => void;
  handleAgentPolicyLocked: () => void;
  setTheme: (theme: "dark" | "light") => void;
  toggleTheme: () => void;
  setSourceKind: (kind: SourceKind) => void;
  setProtocol: (protocol: StreamProtocol) => void;
  setNetworkEndpoint: (endpoint: string) => void;
  refreshPorts: () => Promise<void>;
  setSelectedPort: (port: string) => void;
  setBaudRate: (baud: number) => void;
  setSerialFraming: (partial: {
    dataBits?: SerialDataBits;
    parity?: SerialParity;
    stopBits?: SerialStopBits;
    flowControl?: SerialFlowControl;
  }) => void;
  connect: () => Promise<void>;
  disconnect: () => Promise<void>;
  togglePause: () => void;
  clearWaveform: () => void;
  clearError: () => void;

  setTimebaseConfig: (partial: {
    timebaseMode?: TimebaseMode;
    sampleRateHz?: number;
    timestampChannel?: number;
    autoReconnect?: boolean;
    regexPattern?: string;
    structSchema?: StructSchema;
    echoParsedLines?: boolean;
    estopPayload?: string;
    estopMode?: "text" | "hex";
    sessionsDir?: string;
  }) => void;

  toggleDtr: () => Promise<void>;
  toggleRts: () => Promise<void>;
  setFftEnabled: (enabled: boolean) => Promise<void>;
  setFftParams: (channel: number, windowSize: number) => Promise<void>;
  setHexCaptureEnabled: (enabled: boolean) => Promise<void>;
  resetMetricsStats: () => Promise<void>;
  setAttitudeBinding: (partial: Partial<AttitudeBinding>) => void;

  toggleRecording: () => Promise<void>;
  addMarker: (label?: string, note?: string) => Promise<void>;
  exportLastRecordingCsv: () => Promise<void>;
  dismissLastRecording: () => void;

  applyPreset: (preset: PresetId) => void;
  setLayout: (next: Layout) => void;
  addWidget: (id: WidgetId) => void;
  removeWidget: (id: WidgetId) => void;

  toggleScopeChannel: (scopeId: ScopeWidgetId, chIdx: number) => void;
  setMetricsBinding: (refCh: number, actualCh: number) => Promise<void>;
  setChannelAlias: (chIdx: number, alias: string) => void;
  setChannelUnit: (chIdx: number, unit: string) => void;
  upsertDerivedChannel: (def: DerivedChannelDef) => void;
  removeDerivedChannel: (id: number) => void;

  addCustomSlider: (slider: CustomSliderDef) => void;
  updateCustomSlider: (id: string, partial: Partial<CustomSliderDef>) => void;
  removeCustomSlider: (id: string) => void;

  addQuickCommand: (cmd: QuickCommandDef) => void;
  removeQuickCommand: (id: string) => void;
  togglePeriodicCommand: (cmd: QuickCommandDef) => Promise<void>;

  estop: () => Promise<void>;
  clearEstop: () => Promise<void>;
  syncBackendSessionState: () => Promise<void>;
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
  pushToast: (level: ToastItem["level"], title: string, detail?: string) => void;
  dismissToast: (id: number) => void;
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
  dataBits: persisted.dataBits ?? 8,
  parity: persisted.parity ?? "none",
  stopBits: persisted.stopBits ?? 1,
  flowControl: persisted.flowControl ?? "none",
  connected: false,
  reconnecting: false,
  connecting: false,
  paused: false,
  estopArmed: false,
  estopSeq: 0,
  errorMessage: null,

  recording: false,
  recordingFrames: 0,
  recordingMarkers: 0,
  recordingElapsedMs: 0,
  lastRecording: null,
  sessionsDir: persisted.sessionsDir ?? "",

  timebaseMode: persisted.timebaseMode ?? "fixed_rate",
  sampleRateHz: persisted.sampleRateHz ?? 1000,
  timestampChannel: persisted.timestampChannel ?? 0,
  autoReconnect: persisted.autoReconnect ?? true,
  regexPattern: persisted.regexPattern ?? "",
  structSchema: persisted.structSchema ?? DEFAULT_STRUCT_SCHEMA,
  echoParsedLines: persisted.echoParsedLines ?? false,
  dtr: false,
  rts: false,
  portSignalPresets: persisted.portSignalPresets ?? {},
  activePeriodicLoops: {},
  estopPayload: persisted.estopPayload ?? "ESTOP",
  estopMode: persisted.estopMode ?? "text",

  channelCount: 6,
  channelAliases: persisted.channelAliases ?? {},
  channelUnits: persisted.channelUnits ?? {},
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
  attitudeBinding: persisted.attitudeBinding ?? {
    mode: "euler_deg",
    ch0: 0,
    ch1: 1,
    ch2: 2,
    ch3: 3,
  },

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
      message: "seria v1.2.0 ready · Ctrl+K for command palette",
    },
  ],

  settingsOpen: false,
  settingsTab: "protocol",
  paletteOpen: false,
  toasts: [],

  agentBridgeConfig: {
    ...DEFAULT_AGENT_BRIDGE_CONFIG,
    ...(persisted.agentBridgeConfig ?? {}),
  },
  agentBridgeStatus: null,
  pendingAgentAction: null,

  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  openSettings: (tab) =>
    set((s) => ({ settingsOpen: true, settingsTab: tab ?? s.settingsTab })),
  setSettingsTab: (settingsTab) => set({ settingsTab }),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),

  initAgentBridge: async () => {
    if (!isTauriRuntime()) return;
    const state = get();
    syncAgentWorkspaceNow(state);
    try {
      const status = await configureAgentBridge(state.agentBridgeConfig);
      set({ agentBridgeStatus: status });
    } catch (err) {
      get().pushLog("ERR", String(err));
    }
  },

  updateAgentBridgeConfig: async (partial) => {
    const next: AgentBridgeConfig = {
      ...get().agentBridgeConfig,
      ...partial,
    };
    set({ agentBridgeConfig: next });
    saveWorkspace(get());
    if (!isTauriRuntime()) return;
    try {
      const status = await configureAgentBridge(next);
      set({ agentBridgeStatus: status });
    } catch (err) {
      get().pushLog("ERR", String(err));
      set({ errorMessage: String(err) });
    }
  },

  setPendingAgentAction: (pendingAgentAction) => set({ pendingAgentAction }),

  resolvePendingAgentAction: async (approved) => {
    const pending = get().pendingAgentAction;
    if (!pending) return;
    set({ pendingAgentAction: null });
    if (!isTauriRuntime()) return;
    try {
      await resolveAgentAction(pending.id, approved);
    } catch (err) {
      get().pushLog("ERR", String(err));
    }
  },

  applyAgentSliderVal: (id, val) => {
    set({
      customSliders: get().customSliders.map((s) =>
        s.id === id ? { ...s, val } : s
      ),
    });
    saveWorkspace(get());
  },

  handleAgentPolicyLocked: () => {
    const nextCfg: AgentBridgeConfig = {
      ...get().agentBridgeConfig,
      txPolicy: "disabled",
    };
    set({ agentBridgeConfig: nextCfg, pendingAgentAction: null });
    saveWorkspace(get());
    if (isTauriRuntime()) {
      void getAgentBridgeStatus()
        .then((status) => set({ agentBridgeStatus: status }))
        .catch(() => {});
    }
  },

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
        const nextPort = exists ? selectedPort : hw[0]?.name ?? "";
        const preset = nextPort ? get().portSignalPresets[nextPort] : undefined;
        set({
          ports,
          selectedPort: nextPort,
          ...(preset ? { dtr: preset.dtr, rts: preset.rts } : {}),
        });
      } else {
        set({ ports });
      }
    } catch (err) {
      set({ errorMessage: String(err) });
    }
  },

  setSelectedPort: (selectedPort) => {
    const preset = get().portSignalPresets[selectedPort];
    if (preset) {
      set({ selectedPort, dtr: preset.dtr, rts: preset.rts });
    } else {
      set({ selectedPort });
    }
  },

  setBaudRate: (baudRate) => {
    set({ baudRate });
    saveWorkspace(get());
  },

  setSerialFraming: (partial) => {
    set(partial);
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
      await setDerivedChannels(state.derivedChannels);
      const hasFftWidget = state.layout.some((item) => item.i === "fft");
      await setFftConfig(hasFftWidget, state.fftChannel, state.fftWindowSize);
      await setHexCapture(state.hexCapture);

      await connectPort(
        {
          sourceKind: state.sourceKind,
          endpoint,
          baudRate: state.baudRate,
          dataBits: state.dataBits,
          parity: state.parity,
          stopBits: state.stopBits,
          flowControl: state.flowControl,
          protocol: state.sourceKind === "mock" ? "just_float" : state.protocol,
          timebaseMode: state.timebaseMode,
          sampleRateHz: state.sampleRateHz,
          timestampChannel: state.timestampChannel,
          autoReconnect: state.autoReconnect,
          regexPattern: state.regexPattern || undefined,
          structSchema: state.structSchema,
          echoParsedLines: state.echoParsedLines,
          derivedChannels: state.derivedChannels,
          dtr: state.sourceKind === "serial" ? state.dtr : undefined,
          rts:
            state.sourceKind === "serial" && state.flowControl !== "hardware"
              ? state.rts
              : undefined,
        },
        (ev) => {
          if (ev.kind === "batch") {
            telemetryBus.pushBatch(
              ev.timestampsMs,
              ev.channels,
              ev.channelCount,
              ev.derivedChannels
            );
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
            stopRecordPoller();
            get().pushLog("ERR", ev.reason);
            set({
              connected: false,
              reconnecting: false,
              recording: false,
              activePeriodicLoops: {},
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
    stopRecordPoller();
    try {
      await disconnectPort();
      get().pushLog("INFO", "Stream closed");
    } finally {
      set({
        connected: false,
        reconnecting: false,
        recording: false,
        recordingFrames: 0,
        recordingMarkers: 0,
        recordingElapsedMs: 0,
        activePeriodicLoops: {},
        estopArmed: false,
        frameRateHz: 0,
        renderFps: 0,
        rxBytesPerSec: 0,
      });
    }
  },

  togglePause: () => {
    const next = !get().paused;
    telemetryBus.setPaused(next);
    set({ paused: next });
  },

  clearWaveform: () => {
    telemetryBus.clear();
    get().pushLog("INFO", "Waveform buffer cleared");
  },

  clearError: () => set({ errorMessage: null }),

  setTimebaseConfig: (partial) => {
    set(partial);
    saveWorkspace(get());
    syncAgentWorkspaceNow(get());
  },

  toggleDtr: async () => {
    const next = !get().dtr;
    const port = get().selectedPort;
    const presets = { ...get().portSignalPresets };
    if (port && get().sourceKind === "serial") {
      presets[port] = { dtr: next, rts: get().rts };
    }
    set({ dtr: next, portSignalPresets: presets });
    saveWorkspace(get());
    if (get().connected && isTauriRuntime()) {
      try {
        await setControlSignals(next, undefined);
      } catch (err) {
        get().pushLog("ERR", String(err));
      }
    }
  },

  toggleRts: async () => {
    if (get().flowControl === "hardware") return;
    const next = !get().rts;
    const port = get().selectedPort;
    const presets = { ...get().portSignalPresets };
    if (port && get().sourceKind === "serial") {
      presets[port] = { dtr: get().dtr, rts: next };
    }
    set({ rts: next, portSignalPresets: presets });
    saveWorkspace(get());
    if (get().connected && isTauriRuntime()) {
      try {
        await setControlSignals(undefined, next);
      } catch (err) {
        get().pushLog("ERR", String(err));
      }
    }
  },

  setFftEnabled: async (enabled) => {
    if (!isTauriRuntime()) return;
    const { fftChannel, fftWindowSize } = get();
    try {
      await setFftConfig(enabled, fftChannel, fftWindowSize);
    } catch (err) {
      get().pushLog("ERR", String(err));
    }
  },

  setFftParams: async (channel, windowSize) => {
    set({ fftChannel: channel, fftWindowSize: windowSize });
    saveWorkspace(get());
    if (isTauriRuntime()) {
      const hasFftWidget = get().layout.some((item) => item.i === "fft");
      try {
        await setFftConfig(hasFftWidget, channel, windowSize);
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

  resetMetricsStats: async () => {
    set({ metrics: EMPTY_METRICS });
    if (isTauriRuntime()) {
      try {
        await resetMetrics();
        get().pushLog("INFO", "Control metrics window reset");
      } catch (err) {
        get().pushLog("ERR", String(err));
      }
    }
  },

  setAttitudeBinding: (partial) => {
    set({
      attitudeBinding: {
        ...get().attitudeBinding,
        ...partial,
      },
    });
    saveWorkspace(get());
  },

  toggleRecording: async () => {
    if (!isTauriRuntime()) {
      set({
        errorMessage: "仅桌面端支持后台无损录包 (.mcap)，请通过 `pnpm tauri:dev` 运行。",
      });
      return;
    }
    const state = get();
    if (!state.recording) {
      if (!state.connected) {
        set({ errorMessage: "请先连接数据源再开始录制。" });
        return;
      }
      const endpoint =
        state.sourceKind === "udp" ||
        state.sourceKind === "tcp_server" ||
        state.sourceKind === "tcp_client"
          ? state.networkEndpoint.trim()
          : state.selectedPort;
      const channels = Array.from({ length: state.channelCount }, (_, i) => ({
        index: i,
        alias: state.channelAliases[i]?.trim() || "",
        unit: state.channelUnits[i]?.trim() || "",
      }));
      try {
        await startRecording({
          outputDir: state.sessionsDir.trim() || undefined,
          sourceKind: state.sourceKind,
          endpoint,
          protocol: state.sourceKind === "mock" ? "just_float" : state.protocol,
          timebaseMode: state.timebaseMode,
          nominalRateHz: state.sampleRateHz,
          channels,
        });
        set({
          recording: true,
          recordingFrames: 0,
          recordingMarkers: 0,
          recordingElapsedMs: 0,
        });
        get().pushLog("OK", "REC started (.mcap lossless capture)");
        stopRecordPoller();
        recordPollTimer = window.setInterval(async () => {
          try {
            const st = await getRecordingStatus();
            if (st.active) {
              set({
                recordingFrames: st.frames,
                recordingMarkers: st.markers,
                recordingElapsedMs: st.elapsedMs,
              });
            }
          } catch {
            // ignore transient poll error
          }
        }, 500);
      } catch (err) {
        get().pushLog("ERR", String(err));
        set({ errorMessage: String(err) });
      }
    } else {
      stopRecordPoller();
      try {
        const summary = await stopRecording();
        set({
          recording: false,
          recordingFrames: summary.frames,
          recordingMarkers: summary.markers,
          recordingElapsedMs: Math.round(summary.durationMs),
          lastRecording: summary,
        });
        const gapCount = summary.quality.gapSegments.length;
        const dropCount =
          summary.quality.decoderDroppedFrames +
          summary.quality.recorderDroppedFrames;
        get().pushLog(
          "OK",
          `REC saved (${summary.frames} frames, ${summary.markers} tags, drop=${dropCount}, gaps=${gapCount}) -> ${summary.mcapPath}`
        );
        get().pushToast(
          "success",
          `录包已保存 (${summary.frames} 帧)`,
          summary.mcapPath
        );
      } catch (err) {
        set({ recording: false });
        get().pushLog("ERR", String(err));
      }
    }
  },

  addMarker: async (label = "marker", note = "") => {
    if (!isTauriRuntime() || !get().recording) return;
    try {
      const m = await addRecordMarker(label, note);
      set({ recordingMarkers: get().recordingMarkers + 1 });
      get().pushLog("OK", `Tag [${m.label}] @ ${(m.tMs / 1000).toFixed(3)}s`);
    } catch (err) {
      get().pushLog("ERR", String(err));
    }
  },

  exportLastRecordingCsv: async () => {
    const last = get().lastRecording;
    if (!last || !isTauriRuntime()) return;
    try {
      const csvPath = await exportMcapToCsv(last.mcapPath);
      get().pushLog("OK", `Exported full CSV -> ${csvPath}`);
      get().pushToast("success", "CSV 导出完成", csvPath);
    } catch (err) {
      get().pushLog("ERR", String(err));
      set({ errorMessage: String(err) });
      get().pushToast("error", "CSV 导出失败", String(err));
    }
  },

  dismissLastRecording: () => set({ lastRecording: null }),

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
    syncAgentWorkspaceNow(get());
  },

  setChannelUnit: (chIdx, unit) => {
    set({
      channelUnits: {
        ...get().channelUnits,
        [chIdx]: unit,
      },
    });
    saveWorkspace(get());
    syncAgentWorkspaceNow(get());
  },

  upsertDerivedChannel: (def) => {
    const others = get().derivedChannels.filter((d) => d.id !== def.id);
    const next = [...others, def].sort((a, b) => a.id - b.id);
    telemetryBus.setDerivedDefs(next);
    set({ derivedChannels: next });
    saveWorkspace(get());
    if (isTauriRuntime()) {
      void setDerivedChannels(next).catch((err) => get().pushLog("ERR", String(err)));
    }
  },

  removeDerivedChannel: (id) => {
    const next = get().derivedChannels.filter((d) => d.id !== id);
    telemetryBus.setDerivedDefs(next);
    set({ derivedChannels: next });
    saveWorkspace(get());
    if (isTauriRuntime()) {
      void setDerivedChannels(next).catch((err) => get().pushLog("ERR", String(err)));
    }
  },

  addCustomSlider: (slider) => {
    set({ customSliders: [...get().customSliders, slider] });
    saveWorkspace(get());
    syncAgentWorkspaceNow(get());
  },

  updateCustomSlider: (id, partial) => {
    set({
      customSliders: get().customSliders.map((s) =>
        s.id === id ? { ...s, ...partial } : s
      ),
    });
    saveWorkspace(get());
    syncAgentWorkspaceNow(get());
  },

  removeCustomSlider: (id) => {
    set({
      customSliders: get().customSliders.filter((s) => s.id !== id),
    });
    saveWorkspace(get());
    syncAgentWorkspaceNow(get());
  },

  addQuickCommand: (cmd) => {
    set({ quickCommands: [...get().quickCommands, cmd] });
    saveWorkspace(get());
    syncAgentWorkspaceNow(get());
  },

  removeQuickCommand: (id) => {
    if (get().activePeriodicLoops[id] && isTauriRuntime()) {
      void stopPeriodicTx(id).catch(() => {});
    }
    const nextLoops = { ...get().activePeriodicLoops };
    delete nextLoops[id];
    set({
      quickCommands: get().quickCommands.filter((c) => c.id !== id),
      activePeriodicLoops: nextLoops,
    });
    saveWorkspace(get());
    syncAgentWorkspaceNow(get());
  },

  togglePeriodicCommand: async (cmd) => {
    const running = !!get().activePeriodicLoops[cmd.id];
    if (running) {
      if (isTauriRuntime()) {
        try {
          await stopPeriodicTx(cmd.id);
        } catch (err) {
          get().pushLog("ERR", String(err));
        }
      }
      set({
        activePeriodicLoops: { ...get().activePeriodicLoops, [cmd.id]: false },
      });
      return;
    }

    if (!get().connected || !isTauriRuntime()) {
      get().pushLog("ERR", "请先连接数据源再启动定时循环发包");
      return;
    }

    const intervalMs = Math.max(20, Math.round(cmd.intervalMs || 200));
    try {
      await startPeriodicTx({
        id: cmd.id,
        payload: cmd.payload,
        mode: cmd.mode,
        lineEnding: cmd.lineEnding,
        checksum: cmd.checksum,
        intervalMs,
      });
      set({
        activePeriodicLoops: { ...get().activePeriodicLoops, [cmd.id]: true },
      });
      get().pushLog("OK", `Periodic TX started: ${cmd.name} (${intervalMs}ms)`);
    } catch (err) {
      get().pushLog("ERR", String(err));
    }
  },

  estop: async () => {
    const { estopPayload, estopMode, connected, pushLog, estopSeq } = get();
    set({ estopArmed: true, estopSeq: estopSeq + 1, activePeriodicLoops: {} });
    if (connected && isTauriRuntime()) {
      try {
        await triggerEstop(estopPayload, estopMode);
        pushLog("ERR", `TX E-STOP (${estopMode.toUpperCase()}): ${estopPayload}`);
        get().pushToast("error", "E-STOP 已触发", `已下发 ${estopPayload} 并停止全部周期发包`);
      } catch (err) {
        pushLog("ERR", String(err));
        get().pushToast("error", "E-STOP 下发失败", String(err));
      }
    } else {
      pushLog("ERR", "E-STOP triggered (not connected)");
      get().pushToast("error", "E-STOP 已触发", "当前未连接设备，已锁定安全策略");
    }
  },

  clearEstop: async () => {
    set({ estopArmed: false });
    if (isTauriRuntime()) {
      try {
        await resetEstop();
        const status = await getAgentBridgeStatus();
        set({ agentBridgeStatus: status });
      } catch (err) {
        get().pushLog("ERR", String(err));
      }
    }
    get().pushLog("INFO", "E-STOP cleared");
    get().pushToast("info", "E-STOP 已复位", "定时发包不会自动恢复");
  },

  syncBackendSessionState: async () => {
    if (!isTauriRuntime()) return;
    try {
      const snap = await getSessionState();
      if (snap.connected && !get().connected) {
        await disconnectPort();
        get().pushLog(
          "INFO",
          `检测到页面重载前的残留会话 (${snap.endpoint || snap.sourceKind})，已自动安全断开`
        );
      }
      const nextLoops: Record<string, boolean> = {};
      for (const id of snap.activePeriodicIds) {
        if (!snap.connected) continue;
        nextLoops[id] = true;
      }
      set({
        estopArmed: snap.estopLocked,
        activePeriodicLoops: snap.connected && get().connected ? nextLoops : {},
      });
    } catch {
      // ignore startup sync failure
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
        ...get().logs,
        { id: logCounter++, ts: formatNow(), level, message },
      ].slice(-1000),
    });
  },

  clearLogs: () => set({ logs: [] }),

  pushToast: (level, title, detail) => {
    const id = toastCounter++;
    set({
      toasts: [...get().toasts, { id, level, title, detail }].slice(-4),
    });
    window.setTimeout(() => {
      set({ toasts: get().toasts.filter((t) => t.id !== id) });
    }, 3500);
  },

  dismissToast: (id) => {
    set({ toasts: get().toasts.filter((t) => t.id !== id) });
  },

  exportWorkspaceJson: () => {
    const s = get();
    return JSON.stringify(
      {
        version: "1.2.0",
        theme: s.theme,
        sourceKind: s.sourceKind,
        protocol: s.protocol,
        networkEndpoint: s.networkEndpoint,
        baudRate: s.baudRate,
        dataBits: s.dataBits,
        parity: s.parity,
        stopBits: s.stopBits,
        flowControl: s.flowControl,
        timebaseMode: s.timebaseMode,
        sampleRateHz: s.sampleRateHz,
        timestampChannel: s.timestampChannel,
        autoReconnect: s.autoReconnect,
        regexPattern: s.regexPattern,
        structSchema: s.structSchema,
        echoParsedLines: s.echoParsedLines,
        channelAliases: s.channelAliases,
        channelUnits: s.channelUnits,
        derivedChannels: s.derivedChannels,
        scopeBindings: s.scopeBindings,
        metricsRefChannel: s.metricsRefChannel,
        metricsActualChannel: s.metricsActualChannel,
        fftChannel: s.fftChannel,
        fftWindowSize: s.fftWindowSize,
        attitudeBinding: s.attitudeBinding,
        estopPayload: s.estopPayload,
        estopMode: s.estopMode,
        sessionsDir: s.sessionsDir,
        agentBridgeConfig: s.agentBridgeConfig,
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
      const nextBridgeCfg = parsed.agentBridgeConfig
        ? { ...DEFAULT_AGENT_BRIDGE_CONFIG, ...parsed.agentBridgeConfig }
        : get().agentBridgeConfig;
      set({
        theme: parsed.theme ?? get().theme,
        sourceKind: parsed.sourceKind ?? get().sourceKind,
        protocol: parsed.protocol ?? get().protocol,
        networkEndpoint: parsed.networkEndpoint ?? get().networkEndpoint,
        baudRate: parsed.baudRate ?? get().baudRate,
        dataBits: parsed.dataBits ?? get().dataBits,
        parity: parsed.parity ?? get().parity,
        stopBits: parsed.stopBits ?? get().stopBits,
        flowControl: parsed.flowControl ?? get().flowControl,
        timebaseMode: parsed.timebaseMode ?? get().timebaseMode,
        sampleRateHz: parsed.sampleRateHz ?? get().sampleRateHz,
        timestampChannel: parsed.timestampChannel ?? get().timestampChannel,
        autoReconnect: parsed.autoReconnect ?? get().autoReconnect,
        regexPattern: parsed.regexPattern ?? get().regexPattern,
        structSchema: parsed.structSchema ?? get().structSchema,
        echoParsedLines: parsed.echoParsedLines ?? get().echoParsedLines,
        channelAliases: parsed.channelAliases ?? get().channelAliases,
        channelUnits: parsed.channelUnits ?? get().channelUnits,
        derivedChannels: derived,
        scopeBindings: parsed.scopeBindings ?? get().scopeBindings,
        metricsRefChannel: parsed.metricsRefChannel ?? get().metricsRefChannel,
        metricsActualChannel:
          parsed.metricsActualChannel ?? get().metricsActualChannel,
        fftChannel: parsed.fftChannel ?? get().fftChannel,
        fftWindowSize: parsed.fftWindowSize ?? get().fftWindowSize,
        attitudeBinding: parsed.attitudeBinding ?? get().attitudeBinding,
        estopPayload: parsed.estopPayload ?? get().estopPayload,
        estopMode: parsed.estopMode ?? get().estopMode,
        sessionsDir: parsed.sessionsDir ?? get().sessionsDir,
        agentBridgeConfig: nextBridgeCfg,
        activePreset: parsed.activePreset ?? get().activePreset,
        layout: Array.isArray(parsed.layout) ? parsed.layout : get().layout,
        customSliders: parsed.customSliders ?? get().customSliders,
        quickCommands: parsed.quickCommands ?? get().quickCommands,
      });
      saveWorkspace(get());
      void get().initAgentBridge();
      get().pushLog("OK", "Workspace profile imported");
      get().pushToast("success", "工程配置已导入");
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
      get().pushToast("success", "文件已导出", filename);
      return;
    }
    try {
      const savedPath = await saveExportFile(filename, content);
      get().pushLog("OK", `Exported -> ${savedPath}`);
      get().pushToast("success", "文件已保存", savedPath);
    } catch (err) {
      get().pushLog("ERR", String(err));
      get().pushToast("error", "文件导出失败", String(err));
    }
  },
}));
