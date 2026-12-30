import { create } from "zustand";
import type { Layout, LayoutItem } from "react-grid-layout";
import {
  addRecordMarker,
  configureAgentBridge,
  configureUdpMirror,
  connectPort,
  disconnectPort,
  exportMcapToCsv,
  getAgentBridgeStatus,
  getRecordingStatus,
  getSessionState,
  getUdpMirrorStatus,
  isTauriRuntime,
  listPorts,
  loadReplayFile,
  pickSaveFilePath,
  readTextFile,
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
  setTimebaseConfigBackend,
  startPeriodicTx,
  startRecording,
  stopPeriodicTx,
  stopRecording,
  syncAgentWorkspace,
  syncSegments,
  triggerEstop,
} from "../lib/ipc";
import { parseCsvReplayText } from "../lib/replayParser";
import type { Locale } from "../lib/i18n";
import { MAX_RAW_CHANNELS, telemetryBus } from "../lib/telemetryBus";
import type {
  AgentBridgeConfig,
  AgentBridgeStatus,
  AttitudeBinding,
  ChecksumKind,
  ControlMetrics,
  CustomSliderDef,
  DataSegment,
  DerivedChannelDef,
  ExportScope,
  LogEntry,
  MetricSnapshot,
  ParameterPresetDef,
  PendingAgentAction,
  PortInfo,
  PresetId,
  QuickCommandDef,
  RecordingSummary,
  ReplayDataset,
  ReplayState,
  ScopeWidgetId,
  SegmentMode,
  SerialDataBits,
  SerialFlowControl,
  SerialParity,
  SerialStopBits,
  SettingsTab,
  SourceKind,
  StreamProtocol,
  StructSchema,
  TimebaseMode,
  UdpMirrorConfig,
  UdpMirrorStatus,
  WidgetId,
  WidgetInstance,
  WidgetKind,
  WidgetMeta,
  WorkspaceTab,
} from "../types/telemetry";

const WORKSPACE_STORAGE_KEY = "seria.workspace.v2";
const LEGACY_WORKSPACE_STORAGE_KEY = "seria.workspace.v1";

export const WIDGET_CATALOG: WidgetMeta[] = [
  { kind: "scope", title: "示波器", titleEn: "Oscilloscope", minW: 8, minH: 6, defaultW: 16, defaultH: 10, multiInstance: true },
  { kind: "xy_plot", title: "XY 相平面", titleEn: "XY Phase Plot", minW: 6, minH: 7, defaultW: 10, defaultH: 10, multiInstance: true },
  { kind: "stat_gauge", title: "数值仪表盘", titleEn: "Stat Gauge", minW: 6, minH: 6, defaultW: 12, defaultH: 10, multiInstance: true },
  { kind: "segments", title: "数据分段", titleEn: "Data Segments", minW: 6, minH: 6, defaultW: 8, defaultH: 8 },
  { kind: "metrics", title: "实时指标统计", titleEn: "Control Metrics", minW: 6, minH: 7, defaultW: 8, defaultH: 10 },
  { kind: "fft", title: "实时 FFT 频谱", titleEn: "FFT Spectrum", minW: 8, minH: 6, defaultW: 12, defaultH: 10 },
  { kind: "attitude", title: "3D 姿态指示", titleEn: "3D Attitude", minW: 6, minH: 7, defaultW: 8, defaultH: 10 },
  { kind: "controls", title: "指令与参数发送台", titleEn: "Controls & Sliders", minW: 6, minH: 7, defaultW: 8, defaultH: 12 },
  { kind: "terminal", title: "串口终端 / HEX", titleEn: "Terminal / HEX", minW: 6, minH: 5, defaultW: 8, defaultH: 9 },
];

export const PRESET_LAYOUTS: Record<PresetId, LayoutItem[]> = {
  standard: [
    { i: "scope_1", x: 0, y: 0, w: 16, h: 20, minW: 8, minH: 6 },
    { i: "controls", x: 16, y: 0, w: 8, h: 12, minW: 6, minH: 7 },
    { i: "segments", x: 16, y: 12, w: 8, h: 8, minW: 6, minH: 6 },
  ],
  terminal_deck: [
    { i: "scope_1", x: 0, y: 0, w: 16, h: 20, minW: 8, minH: 6 },
    { i: "controls", x: 16, y: 0, w: 8, h: 11, minW: 6, minH: 7 },
    { i: "terminal", x: 16, y: 11, w: 8, h: 9, minW: 6, minH: 5 },
  ],
  scope: [
    { i: "scope_1", x: 0, y: 0, w: 24, h: 10, minW: 8, minH: 6 },
    { i: "scope_2", x: 0, y: 10, w: 24, h: 10, minW: 8, minH: 5 },
  ],
  analysis: [
    { i: "scope_1", x: 0, y: 0, w: 16, h: 10, minW: 8, minH: 6 },
    { i: "attitude", x: 16, y: 0, w: 8, h: 10, minW: 6, minH: 7 },
    { i: "fft", x: 0, y: 10, w: 16, h: 10, minW: 8, minH: 6 },
    { i: "metrics", x: 16, y: 10, w: 8, h: 10, minW: 6, minH: 7 },
  ],
  xy_gauge: [
    { i: "scope_1", x: 0, y: 0, w: 14, h: 10, minW: 8, minH: 6 },
    { i: "xy_1", x: 14, y: 0, w: 10, h: 10, minW: 6, minH: 7 },
    { i: "gauge_1", x: 0, y: 10, w: 16, h: 10, minW: 6, minH: 6 },
    { i: "controls", x: 16, y: 10, w: 8, h: 10, minW: 6, minH: 7 },
  ],
  blank: [],
};

function createDefaultWidgets(
  scopeBindings?: Record<string, number[]>
): Record<string, WidgetInstance> {
  return {
    scope_1: {
      id: "scope_1",
      kind: "scope",
      title: "示波器 #1",
      scopeChannels: scopeBindings?.scope_1 ?? [0, 1, 2],
    },
    scope_2: {
      id: "scope_2",
      kind: "scope",
      title: "示波器 #2",
      scopeChannels: scopeBindings?.scope_2 ?? [3, 4, 5],
    },
    xy_1: {
      id: "xy_1",
      kind: "xy_plot",
      title: "XY 相平面 #1",
      xyConfig: {
        xCh: 0,
        yCh: 1,
        trailPoints: 1500,
        equalAspect: true,
        showFade: true,
        lockRange: false,
      },
    },
    gauge_1: {
      id: "gauge_1",
      kind: "stat_gauge",
      title: "数值仪表盘 #1",
      gaugeConfig: {
        cards: [
          { ch: 0, digits: 2 },
          { ch: 1, digits: 2 },
          { ch: 2, digits: 2 },
          { ch: 3, digits: 2 },
        ],
        bitfieldEnabled: false,
        bitfieldCh: 0,
        bitLabels: Array.from({ length: 16 }, (_, i) => `B${i}`),
      },
    },
    segments: { id: "segments", kind: "segments", title: "数据分段" },
    metrics: { id: "metrics", kind: "metrics" },
    fft: { id: "fft", kind: "fft" },
    attitude: { id: "attitude", kind: "attitude" },
    controls: { id: "controls", kind: "controls" },
    terminal: { id: "terminal", kind: "terminal" },
  };
}

function createDefaultTabs(
  preset: PresetId = "standard",
  layout?: LayoutItem[]
): WorkspaceTab[] {
  return [
    {
      id: "tab_main",
      title: "主工作台",
      preset,
      layout: (layout ?? PRESET_LAYOUTS[preset]).map((x) => ({ ...x })),
    },
  ];
}

function syncScopeBindingsFromWidgets(
  widgets: Record<string, WidgetInstance>
): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const w of Object.values(widgets)) {
    if (w.kind === "scope") {
      out[w.id] = w.scopeChannels ?? [0, 1, 2];
    }
  }
  return out;
}

function migrateLegacyChannelIndex(idx: number, fromV1: boolean): number {
  if (fromV1 && idx >= 16 && idx < 20) {
    return MAX_RAW_CHANNELS + (idx - 16);
  }
  return idx;
}

function findReplayIndex(timestampsMs: number[], targetMs: number): number {
  if (timestampsMs.length === 0) return 0;
  let lo = 0;
  let hi = timestampsMs.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (timestampsMs[mid] <= targetMs) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
}

const EMPTY_REPLAY: ReplayState = {
  active: false,
  dataset: null,
  playing: false,
  speed: 1,
  cursorMs: 0,
  durationMs: 0,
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
  version?: string;
  locale: Locale;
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
  udpMirrorConfig?: UdpMirrorConfig;
  activePreset: PresetId;
  layout: LayoutItem[];
  tabs?: WorkspaceTab[];
  activeTabId?: string;
  widgets?: Record<string, WidgetInstance>;
  customSliders: CustomSliderDef[];
  quickCommands: QuickCommandDef[];
  debugButtons?: QuickCommandDef[];
  parameterPresets?: ParameterPresetDef[];
  profileName?: string;
  channels?: { index: number; alias?: string; unit?: string }[];
  loadedConfigPath?: string | null;
}

const DEFAULT_AGENT_BRIDGE_CONFIG: AgentBridgeConfig = {
  enabled: true,
  port: 17420,
  txPolicy: "disabled",
  maxStepRatio: 0.25,
  minCooldownMs: 300,
};

const DEFAULT_UDP_MIRROR_CONFIG: UdpMirrorConfig = {
  enabled: false,
  targetPort: 19000,
  mode: "just_float",
};

function migrateWorkspaceObject(
  parsed: Partial<PersistedWorkspace>,
  fromV1: boolean
): Partial<PersistedWorkspace> {
  const migrateArr = (arr?: number[]) =>
    Array.isArray(arr) ? arr.map((x) => migrateLegacyChannelIndex(x, fromV1)) : [];

  const rawBindings: Record<string, number[]> = {};
  if (parsed.scopeBindings) {
    for (const [k, v] of Object.entries(parsed.scopeBindings)) {
      rawBindings[k] = migrateArr(v);
    }
  }

  const widgets: Record<string, WidgetInstance> = {
    ...createDefaultWidgets(rawBindings),
    ...(parsed.widgets ?? {}),
  };
  if (parsed.widgets) {
    for (const [id, w] of Object.entries(parsed.widgets)) {
      if (w.kind === "scope" && w.scopeChannels) {
        widgets[id] = { ...w, scopeChannels: migrateArr(w.scopeChannels) };
      }
    }
  } else {
    for (const [k, v] of Object.entries(rawBindings)) {
      widgets[k] = {
        id: k,
        kind: "scope",
        title: k === "scope_1" ? "示波器 #1" : k === "scope_2" ? "示波器 #2" : k,
        scopeChannels: v,
      };
    }
  }

  const tabs: WorkspaceTab[] =
    Array.isArray(parsed.tabs) && parsed.tabs.length > 0
      ? parsed.tabs.map((t) => ({
          ...t,
          layout: Array.isArray(t.layout) ? [...t.layout] : [],
        }))
      : createDefaultTabs(
          parsed.activePreset ?? "standard",
          Array.isArray(parsed.layout) ? parsed.layout : undefined
        );

  const activeTabId =
    parsed.activeTabId && tabs.some((t) => t.id === parsed.activeTabId)
      ? parsed.activeTabId
      : tabs[0].id;
  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[0];

  return {
    ...parsed,
    locale: parsed.locale === "en-US" ? "en-US" : "zh-CN",
    metricsRefChannel:
      parsed.metricsRefChannel !== undefined
        ? migrateLegacyChannelIndex(parsed.metricsRefChannel, fromV1)
        : 0,
    metricsActualChannel:
      parsed.metricsActualChannel !== undefined
        ? migrateLegacyChannelIndex(parsed.metricsActualChannel, fromV1)
        : 1,
    fftChannel:
      parsed.fftChannel !== undefined
        ? migrateLegacyChannelIndex(parsed.fftChannel, fromV1)
        : 0,
    tabs,
    activeTabId,
    widgets,
    activePreset: activeTab.preset,
    layout: [...activeTab.layout],
    scopeBindings: syncScopeBindingsFromWidgets(widgets),
  };
}

function loadWorkspace(): Partial<PersistedWorkspace> {
  try {
    const v2 = localStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (v2) {
      return migrateWorkspaceObject(JSON.parse(v2) as Partial<PersistedWorkspace>, false);
    }
    const v1 = localStorage.getItem(LEGACY_WORKSPACE_STORAGE_KEY);
    if (v1) {
      return migrateWorkspaceObject(JSON.parse(v1) as Partial<PersistedWorkspace>, true);
    }
    return {};
  } catch {
    return {};
  }
}

function saveWorkspace(state: AppState) {
  try {
    const snapshot: PersistedWorkspace = {
      version: __APP_VERSION__,
      locale: state.locale,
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
      udpMirrorConfig: state.udpMirrorConfig,
      activePreset: state.activePreset,
      layout: state.layout,
      tabs: state.tabs,
      activeTabId: state.activeTabId,
      widgets: state.widgets,
      customSliders: state.customSliders,
      quickCommands: state.quickCommands,
      parameterPresets: state.parameterPresets,
      loadedConfigPath: state.loadedConfigPath ?? undefined,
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
  locale: Locale;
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
  parameterPresets: ParameterPresetDef[];
  segments: DataSegment[];
  segmentMode: SegmentMode;
  segmentFocusRequest: { id: number; startSec: number; endSec: number; seq: number } | null;
  loadedConfigPath: string | null;

  frameRateHz: number;
  renderFps: number;
  droppedFrames: number;
  rxBytesPerSec: number;
  metrics: ControlMetrics;

  activePreset: PresetId;
  layout: LayoutItem[];
  tabs: WorkspaceTab[];
  activeTabId: string;
  widgets: Record<string, WidgetInstance>;
  replay: ReplayState;
  snapshots: MetricSnapshot[];
  logs: LogEntry[];

  settingsOpen: boolean;
  settingsTab: SettingsTab;
  paletteOpen: boolean;
  exportModalOpen: boolean;
  exportPreset: { scope?: ExportScope; segmentId?: number; rangeStartMs?: number; rangeEndMs?: number } | null;
  configPreview: { rawJson: string; path?: string | null } | null;
  toasts: ToastItem[];

  agentBridgeConfig: AgentBridgeConfig;
  agentBridgeStatus: AgentBridgeStatus | null;
  udpMirrorConfig: UdpMirrorConfig;
  udpMirrorStatus: UdpMirrorStatus | null;
  pendingAgentAction: PendingAgentAction | null;

  setSettingsOpen: (open: boolean) => void;
  openSettings: (tab?: SettingsTab) => void;
  setSettingsTab: (tab: SettingsTab) => void;
  setPaletteOpen: (open: boolean) => void;
  openExportModal: (preset?: { scope?: ExportScope; segmentId?: number; rangeStartMs?: number; rangeEndMs?: number } | null) => void;
  closeExportModal: () => void;
  openConfigPreview: (rawJson: string, path?: string | null) => void;
  closeConfigPreview: () => void;
  loadConfigFileWithPreview: (path: string) => Promise<void>;
  reloadLastConfig: () => Promise<void>;

  setSegmentMode: (mode: SegmentMode) => void;
  replaceSegmentsFromBackend: (segments: DataSegment[]) => void;
  splitSegmentNow: (label?: string, note?: string, source?: string) => void;
  startGatedSegment: (label?: string) => void;
  endActiveSegment: () => void;
  createRangeSegment: (startMs: number, endMs: number, label?: string) => void;
  updateSegment: (id: number, patch: Partial<DataSegment>) => void;
  deleteSegment: (id: number) => void;
  mergeWithNextSegment: (id: number) => void;
  clearSegments: () => void;
  focusSegment: (id: number) => void;

  applyParameterPreset: (preset: ParameterPresetDef) => void;

  initAgentBridge: () => Promise<void>;
  updateAgentBridgeConfig: (partial: Partial<AgentBridgeConfig>) => Promise<void>;
  updateUdpMirrorConfig: (partial: Partial<UdpMirrorConfig>) => Promise<void>;
  refreshUdpMirrorStatus: () => Promise<void>;
  setPendingAgentAction: (action: PendingAgentAction | null) => void;
  resolvePendingAgentAction: (approved: boolean) => Promise<void>;
  applyAgentSliderVal: (id: string, val: number) => void;
  handleAgentPolicyLocked: () => void;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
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
  addWidget: (kindOrId: WidgetKind | WidgetId) => void;
  addWidgetInstance: (kind: WidgetKind) => string | null;
  removeWidget: (id: WidgetId) => void;
  updateWidgetConfig: (id: WidgetId, partial: Partial<WidgetInstance>) => void;

  setActiveTab: (id: string) => void;
  addTab: (preset?: PresetId, title?: string) => string;
  renameTab: (id: string, title: string) => void;
  duplicateTab: (id: string) => void;
  closeTab: (id: string) => void;

  openReplayPath: (path: string) => Promise<void>;
  openReplayCsvText: (text: string, sourcePath: string) => Promise<void>;
  enterReplay: (dataset: ReplayDataset) => Promise<void>;
  setReplayPlaying: (playing: boolean) => void;
  setReplaySpeed: (speed: number) => void;
  seekReplay: (cursorMs: number) => void;
  exitReplay: () => void;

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
  importWorkspaceJson: (raw: string, sourcePath?: string | null) => boolean;
  saveExport: (filename: string, content: string) => Promise<void>;
}

const persisted = loadWorkspace();
const initialDerived = persisted.derivedChannels ?? [];
const initialWidgets = persisted.widgets ?? createDefaultWidgets(persisted.scopeBindings);
const initialTabs =
  persisted.tabs && persisted.tabs.length > 0
    ? persisted.tabs
    : createDefaultTabs(persisted.activePreset ?? "standard", persisted.layout);
const initialActiveTabId =
  persisted.activeTabId && initialTabs.some((t) => t.id === persisted.activeTabId)
    ? persisted.activeTabId
    : initialTabs[0].id;
const initialActiveTab =
  initialTabs.find((t) => t.id === initialActiveTabId) ?? initialTabs[0];
telemetryBus.setDerivedDefs(initialDerived);

export const useAppStore = create<AppState>((set, get) => ({
  locale: persisted.locale ?? "zh-CN",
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
  scopeBindings: syncScopeBindingsFromWidgets(initialWidgets),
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
  quickCommands: persisted.quickCommands ?? persisted.debugButtons ?? [],
  parameterPresets: persisted.parameterPresets ?? [],
  segments: [],
  segmentMode: "continuous",
  segmentFocusRequest: null,
  loadedConfigPath: persisted.loadedConfigPath ?? null,

  frameRateHz: 0,
  renderFps: 0,
  droppedFrames: 0,
  rxBytesPerSec: 0,
  metrics: EMPTY_METRICS,

  activePreset: initialActiveTab.preset,
  layout: initialActiveTab.layout.map((x) => ({ ...x })),
  tabs: initialTabs,
  activeTabId: initialActiveTabId,
  widgets: initialWidgets,
  replay: EMPTY_REPLAY,
  snapshots: [],
  logs: [
    {
      id: logCounter++,
      ts: formatNow(),
      level: "INFO",
      message: `seria v${__APP_VERSION__} ready · Ctrl+K for command palette`,
    },
  ],

  settingsOpen: false,
  settingsTab: "protocol",
  paletteOpen: false,
  exportModalOpen: false,
  exportPreset: null,
  configPreview: null,
  toasts: [],

  agentBridgeConfig: {
    ...DEFAULT_AGENT_BRIDGE_CONFIG,
    ...(persisted.agentBridgeConfig ?? {}),
  },
  agentBridgeStatus: null,
  udpMirrorConfig: {
    ...DEFAULT_UDP_MIRROR_CONFIG,
    ...(persisted.udpMirrorConfig ?? {}),
  },
  udpMirrorStatus: null,
  pendingAgentAction: null,

  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  openSettings: (tab) =>
    set((s) => ({ settingsOpen: true, settingsTab: tab ?? s.settingsTab })),
  setSettingsTab: (settingsTab) => set({ settingsTab }),
  setPaletteOpen: (paletteOpen) => set({ paletteOpen }),
  openExportModal: (preset = null) =>
    set({ exportModalOpen: true, exportPreset: preset }),
  closeExportModal: () => set({ exportModalOpen: false, exportPreset: null }),
  openConfigPreview: (rawJson, path = null) =>
    set({ configPreview: { rawJson, path } }),
  closeConfigPreview: () => set({ configPreview: null }),
  loadConfigFileWithPreview: async (path) => {
    try {
      const raw = await readTextFile(path);
      JSON.parse(raw);
      set({ configPreview: { rawJson: raw, path } });
    } catch (err) {
      get().pushLog("ERR", String(err));
      get().pushToast("error", "配置读取失败", String(err));
    }
  },
  reloadLastConfig: async () => {
    const p = get().loadedConfigPath;
    if (!p || !isTauriRuntime()) {
      get().pushToast("info", "当前未关联外部 JSON 配置文件");
      return;
    }
    try {
      const raw = await readTextFile(p);
      const ok = get().importWorkspaceJson(raw, p);
      if (ok) get().pushToast("success", "已重载配置文件", p);
    } catch (err) {
      get().pushToast("error", "重载配置失败", String(err));
    }
  },

  setSegmentMode: (segmentMode) => set({ segmentMode }),
  replaceSegmentsFromBackend: (segments) => set({ segments }),
  splitSegmentNow: (label, note = "", source = "manual") => {
    const segs = get().segments;
    const nowSec = telemetryBus.hasData() ? telemetryBus.getLatestTimestampSec() : 0;
    const nowMs = nowSec * 1000;
    const nextId = segs.reduce((m, s) => Math.max(m, s.id), 0) + 1;
    const closed = segs.map((s) =>
      s.endMs === null ? { ...s, endMs: Math.max(s.startMs, nowMs) } : s
    );
    const created: DataSegment = {
      id: nextId,
      label: label?.trim() || `Seg ${nextId}`,
      startMs: nowMs,
      endMs: null,
      excluded: false,
      note,
      source,
    };
    const next = [...closed, created];
    set({ segments: next });
    if (isTauriRuntime()) void syncSegments(next).catch(() => {});
    get().pushLog("INFO", `[SEG #${created.id}] ${created.label} @ ${(nowMs / 1000).toFixed(2)}s`);
  },
  startGatedSegment: (label) => {
    const segs = get().segments;
    const nowMs = (telemetryBus.hasData() ? telemetryBus.getLatestTimestampSec() : 0) * 1000;
    const nextId = segs.reduce((m, s) => Math.max(m, s.id), 0) + 1;
    const closed = segs.map((s) =>
      s.endMs === null ? { ...s, endMs: Math.max(s.startMs, nowMs) } : s
    );
    const created: DataSegment = {
      id: nextId,
      label: label?.trim() || `Seg ${nextId}`,
      startMs: nowMs,
      endMs: null,
      excluded: false,
      note: "",
      source: "manual",
    };
    const next = [...closed, created];
    set({ segments: next });
    if (isTauriRuntime()) void syncSegments(next).catch(() => {});
  },
  endActiveSegment: () => {
    const nowMs = (telemetryBus.hasData() ? telemetryBus.getLatestTimestampSec() : 0) * 1000;
    const next = get().segments.map((s) =>
      s.endMs === null ? { ...s, endMs: Math.max(s.startMs, nowMs) } : s
    );
    set({ segments: next });
    if (isTauriRuntime()) void syncSegments(next).catch(() => {});
  },
  createRangeSegment: (startMs, endMs, label) => {
    const lo = Math.min(startMs, endMs);
    const hi = Math.max(startMs, endMs);
    if (hi - lo < 1) return;
    const segs = get().segments;
    const nextId = segs.reduce((m, s) => Math.max(m, s.id), 0) + 1;
    const created: DataSegment = {
      id: nextId,
      label: label?.trim() || `Range ${nextId}`,
      startMs: lo,
      endMs: hi,
      excluded: false,
      note: "",
      source: "manual",
    };
    const next = [...segs, created].sort((a, b) => a.startMs - b.startMs);
    set({ segments: next });
    if (isTauriRuntime()) void syncSegments(next).catch(() => {});
    get().pushToast("success", `已保存片段 #${created.id}`, created.label);
  },
  updateSegment: (id, patch) => {
    const next = get().segments.map((s) => (s.id === id ? { ...s, ...patch } : s));
    set({ segments: next });
    if (isTauriRuntime()) void syncSegments(next).catch(() => {});
  },
  deleteSegment: (id) => {
    const next = get().segments.filter((s) => s.id !== id);
    set({ segments: next });
    if (isTauriRuntime()) void syncSegments(next).catch(() => {});
  },
  mergeWithNextSegment: (id) => {
    const sorted = [...get().segments].sort((a, b) => a.startMs - b.startMs);
    const idx = sorted.findIndex((s) => s.id === id);
    if (idx < 0 || idx >= sorted.length - 1) return;
    const cur = sorted[idx];
    const nxt = sorted[idx + 1];
    const merged: DataSegment = {
      ...cur,
      endMs: nxt.endMs,
      label: cur.label,
      note: [cur.note, nxt.note].filter(Boolean).join(" / "),
    };
    const next = [...sorted.slice(0, idx), merged, ...sorted.slice(idx + 2)];
    set({ segments: next });
    if (isTauriRuntime()) void syncSegments(next).catch(() => {});
  },
  clearSegments: () => {
    set({ segments: [] });
    if (isTauriRuntime()) void syncSegments([]).catch(() => {});
  },
  focusSegment: (id) => {
    const seg = get().segments.find((s) => s.id === id);
    if (!seg) return;
    const endSec =
      seg.endMs !== null
        ? seg.endMs / 1000
        : telemetryBus.hasData()
        ? telemetryBus.getLatestTimestampSec()
        : seg.startMs / 1000 + 1;
    set({
      segmentFocusRequest: {
        id: seg.id,
        startSec: seg.startMs / 1000,
        endSec: Math.max(seg.startMs / 1000 + 0.05, endSec),
        seq: Date.now(),
      },
    });
  },
  applyParameterPreset: (preset) => {
    if (preset.autoSplitSegment) {
      get().splitSegmentNow(preset.autoSplitSegment, `preset: ${preset.name}`, "button");
    }
    const nextSliders = get().customSliders.map((s) => {
      const target = preset.values[s.name] ?? preset.values[s.id];
      if (typeof target !== "number" || !Number.isFinite(target)) return s;
      const clamped = Number(Math.max(s.min, Math.min(s.max, target)).toFixed(s.digits));
      return { ...s, val: clamped };
    });
    set({ customSliders: nextSliders });
    saveWorkspace(get());
    syncAgentWorkspaceNow(get());
    get().pushLog("INFO", `Applied preset: ${preset.name}`);
  },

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
    try {
      const mStatus = await configureUdpMirror(state.udpMirrorConfig);
      set({ udpMirrorStatus: mStatus });
    } catch (err) {
      get().pushLog("ERR", String(err));
    }
  },

  updateUdpMirrorConfig: async (partial) => {
    const next: UdpMirrorConfig = {
      ...get().udpMirrorConfig,
      ...partial,
    };
    set({ udpMirrorConfig: next });
    saveWorkspace(get());
    if (!isTauriRuntime()) return;
    try {
      const status = await configureUdpMirror(next);
      set({ udpMirrorStatus: status });
    } catch (err) {
      get().pushLog("ERR", String(err));
      set({ errorMessage: String(err) });
    }
  },

  refreshUdpMirrorStatus: async () => {
    if (!isTauriRuntime()) return;
    try {
      const status = await getUdpMirrorStatus();
      set({ udpMirrorStatus: status });
    } catch {
      // ignore transient error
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

  setLocale: (locale) => {
    set({ locale });
    saveWorkspace(get());
  },

  toggleLocale: () => {
    const next: Locale = get().locale === "zh-CN" ? "en-US" : "zh-CN";
    set({ locale: next });
    saveWorkspace(get());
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
          } else if (ev.kind === "channelNames") {
            const curAliases = { ...get().channelAliases };
            let updated = 0;
            ev.names.forEach((rawName, idx) => {
              const name = rawName.trim();
              if (idx < MAX_RAW_CHANNELS && name && !curAliases[idx]?.trim()) {
                curAliases[idx] = name;
                updated += 1;
              }
            });
            if (updated > 0) {
              set({ channelAliases: curAliases });
              saveWorkspace(get());
              syncAgentWorkspaceNow(get());
              get().pushToast(
                "info",
                get().locale === "en-US"
                  ? `Auto-detected ${updated} channel names`
                  : `已自动识别 ${updated} 个通道名称`
              );
            }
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
    if (
      isTauriRuntime() &&
      (partial.timebaseMode !== undefined ||
        partial.sampleRateHz !== undefined ||
        partial.timestampChannel !== undefined)
    ) {
      void setTimebaseConfigBackend({
        timebaseMode: partial.timebaseMode,
        sampleRateHz: partial.sampleRateHz,
        timestampChannel: partial.timestampChannel,
      }).catch((err) => get().pushLog("ERR", String(err)));
      if (get().connected) {
        set({ metrics: EMPTY_METRICS });
      }
    }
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
    const nextLayout = PRESET_LAYOUTS[preset].map((x) => ({ ...x }));
    const { tabs, activeTabId } = get();
    const nextTabs = tabs.map((tab) =>
      tab.id === activeTabId ? { ...tab, preset, layout: nextLayout } : tab
    );
    set({
      activePreset: preset,
      layout: nextLayout,
      tabs: nextTabs,
    });
    saveWorkspace(get());
  },

  setLayout: (next) => {
    const copied = next.map((x) => ({ ...x }));
    const { tabs, activeTabId } = get();
    const nextTabs = tabs.map((tab) =>
      tab.id === activeTabId ? { ...tab, layout: copied } : tab
    );
    set({ layout: copied, tabs: nextTabs });
    saveWorkspace(get());
  },

  addWidgetInstance: (kind) => {
    const meta = WIDGET_CATALOG.find((w) => w.kind === kind);
    if (!meta) return null;
    const { layout, tabs, activeTabId, widgets } = get();

    let id: string;
    const nextWidgets = { ...widgets };
    if (!meta.multiInstance) {
      if (layout.some((item) => item.i === kind || widgets[item.i]?.kind === kind)) {
        return null;
      }
      id = kind;
      if (!nextWidgets[id]) {
        nextWidgets[id] = { id, kind };
      }
    } else {
      const prefix = kind === "xy_plot" ? "xy" : kind === "stat_gauge" ? "gauge" : "scope";
      const existingCount = Object.values(widgets).filter((w) => w.kind === kind).length;
      const uid = `${prefix}_${Date.now().toString(36).slice(-4)}${Math.floor(Math.random() * 100)}`;
      id = uid;
      const num = existingCount + 1;
      if (kind === "scope") {
        nextWidgets[id] = {
          id,
          kind,
          title: `示波器 #${num}`,
          scopeChannels: [0, 1, 2],
        };
      } else if (kind === "xy_plot") {
        nextWidgets[id] = {
          id,
          kind,
          title: `XY 相平面 #${num}`,
          xyConfig: {
            xCh: 0,
            yCh: 1,
            trailPoints: 1500,
            equalAspect: true,
            showFade: true,
            lockRange: false,
          },
        };
      } else {
        nextWidgets[id] = {
          id,
          kind,
          title: `数值仪表盘 #${num}`,
          gaugeConfig: {
            cards: [
              { ch: 0, digits: 2 },
              { ch: 1, digits: 2 },
            ],
            bitfieldEnabled: false,
            bitfieldCh: 0,
            bitLabels: Array.from({ length: 16 }, (_, i) => `B${i}`),
          },
        };
      }
    }

    const maxY = layout.reduce((acc, item) => Math.max(acc, item.y + item.h), 0);
    const nextLayout: LayoutItem[] = [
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
    ];
    const nextTabs = tabs.map((tab) =>
      tab.id === activeTabId ? { ...tab, layout: nextLayout } : tab
    );
    set({
      widgets: nextWidgets,
      scopeBindings: syncScopeBindingsFromWidgets(nextWidgets),
      layout: nextLayout,
      tabs: nextTabs,
    });
    saveWorkspace(get());
    return id;
  },

  addWidget: (kindOrId) => {
    const asKind = WIDGET_CATALOG.find((w) => w.kind === kindOrId)?.kind;
    if (asKind) {
      get().addWidgetInstance(asKind);
      return;
    }
    const existing = get().widgets[kindOrId];
    if (existing) {
      const { layout, tabs, activeTabId } = get();
      if (layout.some((x) => x.i === kindOrId)) return;
      const meta = WIDGET_CATALOG.find((w) => w.kind === existing.kind);
      if (!meta) return;
      const maxY = layout.reduce((acc, item) => Math.max(acc, item.y + item.h), 0);
      const nextLayout: LayoutItem[] = [
        ...layout,
        {
          i: kindOrId,
          x: 0,
          y: maxY,
          w: meta.defaultW,
          h: meta.defaultH,
          minW: meta.minW,
          minH: meta.minH,
        },
      ];
      set({
        layout: nextLayout,
        tabs: tabs.map((tab) =>
          tab.id === activeTabId ? { ...tab, layout: nextLayout } : tab
        ),
      });
      saveWorkspace(get());
    }
  },

  removeWidget: (id) => {
    const { layout, tabs, activeTabId } = get();
    const nextLayout = layout.filter((item) => item.i !== id);
    const nextTabs = tabs.map((tab) =>
      tab.id === activeTabId ? { ...tab, layout: nextLayout } : tab
    );
    set({ layout: nextLayout, tabs: nextTabs });
    saveWorkspace(get());
  },

  updateWidgetConfig: (id, partial) => {
    const cur = get().widgets[id];
    if (!cur) return;
    const nextWidgets: Record<string, WidgetInstance> = {
      ...get().widgets,
      [id]: {
        ...cur,
        ...partial,
      },
    };
    set({
      widgets: nextWidgets,
      scopeBindings: syncScopeBindingsFromWidgets(nextWidgets),
    });
    saveWorkspace(get());
  },

  setActiveTab: (id) => {
    const target = get().tabs.find((t) => t.id === id);
    if (!target) return;
    set({
      activeTabId: target.id,
      activePreset: target.preset,
      layout: target.layout.map((x) => ({ ...x })),
    });
    saveWorkspace(get());
  },

  addTab: (preset = "standard", title) => {
    const id = `tab_${Date.now().toString(36)}_${Math.floor(Math.random() * 100)}`;
    const nextLayout = PRESET_LAYOUTS[preset].map((x) => ({ ...x }));
    const locale = get().locale;
    const idx = get().tabs.length + 1;
    const tabTitle = title?.trim() || (locale === "en-US" ? `Workspace ${idx}` : `工作区 ${idx}`);
    const newTab: WorkspaceTab = {
      id,
      title: tabTitle,
      preset,
      layout: nextLayout,
    };
    set({
      tabs: [...get().tabs, newTab],
      activeTabId: id,
      activePreset: preset,
      layout: nextLayout,
    });
    saveWorkspace(get());
    return id;
  },

  renameTab: (id, title) => {
    const clean = title.trim();
    if (!clean) return;
    set({
      tabs: get().tabs.map((t) => (t.id === id ? { ...t, title: clean } : t)),
    });
    saveWorkspace(get());
  },

  duplicateTab: (id) => {
    const src = get().tabs.find((t) => t.id === id);
    if (!src) return;
    const newId = `tab_${Date.now().toString(36)}_${Math.floor(Math.random() * 100)}`;
    const copy: WorkspaceTab = {
      id: newId,
      title: `${src.title} (2)`,
      preset: src.preset,
      layout: src.layout.map((x) => ({ ...x })),
    };
    set({
      tabs: [...get().tabs, copy],
      activeTabId: newId,
      activePreset: copy.preset,
      layout: copy.layout.map((x) => ({ ...x })),
    });
    saveWorkspace(get());
  },

  closeTab: (id) => {
    const { tabs, activeTabId } = get();
    if (tabs.length <= 1) return;
    const idx = tabs.findIndex((t) => t.id === id);
    if (idx < 0) return;
    const nextTabs = tabs.filter((t) => t.id !== id);
    if (activeTabId === id) {
      const nextActive = nextTabs[Math.min(idx, nextTabs.length - 1)];
      set({
        tabs: nextTabs,
        activeTabId: nextActive.id,
        activePreset: nextActive.preset,
        layout: nextActive.layout.map((x) => ({ ...x })),
      });
    } else {
      set({ tabs: nextTabs });
    }
    saveWorkspace(get());
  },

  openReplayPath: async (path) => {
    try {
      const ds = await loadReplayFile(path);
      await get().enterReplay(ds);
    } catch (err) {
      get().pushLog("ERR", String(err));
      get().pushToast("error", "回放加载失败", String(err));
    }
  },

  openReplayCsvText: async (text, sourcePath) => {
    try {
      const ds = parseCsvReplayText(text, sourcePath);
      await get().enterReplay(ds);
    } catch (err) {
      get().pushLog("ERR", String(err));
      get().pushToast("error", "CSV 回放解析失败", String(err));
    }
  },

  enterReplay: async (dataset) => {
    if (get().connected) {
      await get().disconnect();
      get().pushToast("info", "已断开实时连接并切换至离线回放");
    }
    telemetryBus.setPaused(false);
    telemetryBus.clear();

    const aliases = { ...get().channelAliases };
    const units = { ...get().channelUnits };
    dataset.channelNames.forEach((name, idx) => {
      if (name && !aliases[idx]?.trim()) aliases[idx] = name;
    });
    dataset.channelUnits.forEach((u, idx) => {
      if (u && !units[idx]?.trim()) units[idx] = u;
    });

    const initialCursor = Math.min(5000, dataset.durationMs);
    const endIdx = findReplayIndex(dataset.timestampsMs, initialCursor);
    telemetryBus.loadReplaySlice(
      dataset.timestampsMs,
      dataset.channels,
      dataset.channelCount,
      endIdx + 1
    );

    set({
      paused: false,
      channelCount: Math.max(1, Math.min(MAX_RAW_CHANNELS, dataset.channelCount)),
      channelAliases: aliases,
      channelUnits: units,
      segments: dataset.segments ?? [],
      replay: {
        active: true,
        dataset,
        playing: false,
        speed: 1,
        cursorMs: initialCursor,
        durationMs: dataset.durationMs,
      },
    });
    const fileName = dataset.sourcePath.split(/[/\\]/).pop() ?? dataset.sourcePath;
    get().pushLog("INFO", `Replay opened: ${fileName} (${dataset.totalFrames} frames)`);
    get().pushToast(
      "success",
      `已打开离线回放 (${dataset.format.toUpperCase()})`,
      `${fileName} · ${dataset.totalFrames} 帧${dataset.downsampled ? "（已抽样）" : ""}`
    );
  },

  setReplayPlaying: (playing) => {
    const r = get().replay;
    if (!r.active || !r.dataset) return;
    if (playing && r.cursorMs >= r.durationMs) {
      get().seekReplay(0);
    }
    set({ replay: { ...get().replay, playing } });
  },

  setReplaySpeed: (speed) => {
    set({ replay: { ...get().replay, speed } });
  },

  seekReplay: (cursorMs) => {
    const r = get().replay;
    if (!r.active || !r.dataset) return;
    const clamped = Math.max(0, Math.min(r.durationMs, cursorMs));
    const idx = findReplayIndex(r.dataset.timestampsMs, clamped);
    telemetryBus.loadReplaySlice(
      r.dataset.timestampsMs,
      r.dataset.channels,
      r.dataset.channelCount,
      idx + 1
    );
    set({ replay: { ...r, cursorMs: clamped } });
  },

  exitReplay: () => {
    telemetryBus.clear();
    set({ replay: EMPTY_REPLAY });
    get().pushLog("INFO", "Exited offline replay");
  },

  toggleScopeChannel: (scopeId, chIdx) => {
    const w = get().widgets[scopeId];
    const current = w?.scopeChannels ?? get().scopeBindings[scopeId] ?? [];
    const exists = current.includes(chIdx);
    const next = exists
      ? current.filter((c) => c !== chIdx)
      : [...current, chIdx].sort((a, b) => a - b);
    const nextWidgets: Record<string, WidgetInstance> = {
      ...get().widgets,
      [scopeId]: {
        ...(w ?? { id: scopeId, kind: "scope" as const }),
        scopeChannels: next,
      },
    };
    set({
      widgets: nextWidgets,
      scopeBindings: syncScopeBindingsFromWidgets(nextWidgets),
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
      derivedChannels.find((d) => MAX_RAW_CHANNELS + d.id === metricsActualChannel)?.label ||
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
    const safeBridgeConfig: AgentBridgeConfig = {
      ...s.agentBridgeConfig,
      txPolicy:
        s.agentBridgeConfig.txPolicy === "whitelist_auto"
          ? "confirm"
          : s.agentBridgeConfig.txPolicy,
    };
    return JSON.stringify(
      {
        version: __APP_VERSION__,
        locale: s.locale,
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
        // Intentionally strip local sessionsDir for portable sharing
        agentBridgeConfig: safeBridgeConfig,
        udpMirrorConfig: s.udpMirrorConfig,
        activePreset: s.activePreset,
        layout: s.layout,
        tabs: s.tabs,
        activeTabId: s.activeTabId,
        widgets: s.widgets,
        customSliders: s.customSliders,
        quickCommands: s.quickCommands,
        debugButtons: s.quickCommands,
        parameterPresets: s.parameterPresets,
      },
      null,
      2
    );
  },

  importWorkspaceJson: (raw, sourcePath?: string | null) => {
    try {
      const rawParsed = JSON.parse(raw) as Partial<PersistedWorkspace>;
      const fromV1 = !rawParsed.version || rawParsed.version.startsWith("1.2");
      const parsed = migrateWorkspaceObject(rawParsed, fromV1);
      const derived = parsed.derivedChannels ?? get().derivedChannels;
      telemetryBus.setDerivedDefs(derived);

      const mergedAliases = { ...(parsed.channelAliases ?? get().channelAliases) };
      const mergedUnits = { ...(parsed.channelUnits ?? get().channelUnits) };
      if (Array.isArray(rawParsed.channels)) {
        for (const ch of rawParsed.channels) {
          if (typeof ch.index === "number" && ch.index >= 0 && ch.index < MAX_RAW_CHANNELS) {
            if (ch.alias?.trim()) mergedAliases[ch.index] = ch.alias.trim();
            if (ch.unit !== undefined) mergedUnits[ch.index] = ch.unit.trim();
          }
        }
      }

      const incomingButtons = rawParsed.debugButtons ?? parsed.quickCommands;
      const incomingPresets = rawParsed.parameterPresets ?? get().parameterPresets;
      const hasExplicitLayout =
        (Array.isArray(rawParsed.tabs) && rawParsed.tabs.length > 0) ||
        Array.isArray(rawParsed.layout);

      let policyDowngraded = false;
      const mergedBridge: AgentBridgeConfig = parsed.agentBridgeConfig
        ? { ...DEFAULT_AGENT_BRIDGE_CONFIG, ...parsed.agentBridgeConfig }
        : get().agentBridgeConfig;
      if (mergedBridge.txPolicy === "whitelist_auto") {
        mergedBridge.txPolicy = "confirm";
        policyDowngraded = true;
      }

      let nextTabs = parsed.tabs && parsed.tabs.length > 0 ? parsed.tabs : get().tabs;
      let nextActiveTabId =
        parsed.activeTabId && nextTabs.some((t) => t.id === parsed.activeTabId)
          ? parsed.activeTabId
          : nextTabs[0].id;
      const nextWidgets: Record<string, WidgetInstance> = {
        ...createDefaultWidgets(get().scopeBindings),
        ...(parsed.widgets ?? get().widgets),
      };

      if (!hasExplicitLayout && (incomingButtons?.length || parsed.customSliders?.length || incomingPresets.length)) {
        const cleanLayout = PRESET_LAYOUTS.standard.map((x) => ({ ...x }));
        const tabTitle = rawParsed.profileName?.trim() || "调试工作台";
        nextTabs = [{ id: "tab_main", title: tabTitle, preset: "standard", layout: cleanLayout }];
        nextActiveTabId = "tab_main";
      } else if (Array.isArray(rawParsed.layout) && !Array.isArray(rawParsed.tabs)) {
        const tabTitle = rawParsed.profileName?.trim() || "主工作台";
        nextTabs = [
          {
            id: "tab_main",
            title: tabTitle,
            preset: rawParsed.activePreset ?? "standard",
            layout: rawParsed.layout.map((x) => ({ ...x })),
          },
        ];
        nextActiveTabId = "tab_main";
      }
      const activeTab = nextTabs.find((t) => t.id === nextActiveTabId) ?? nextTabs[0];
      const prev = get();
      const prevStructJson = JSON.stringify(prev.structSchema);

      set({
        locale: parsed.locale ?? prev.locale,
        theme: parsed.theme ?? prev.theme,
        sourceKind: parsed.sourceKind ?? prev.sourceKind,
        protocol: parsed.protocol ?? prev.protocol,
        networkEndpoint: parsed.networkEndpoint ?? prev.networkEndpoint,
        baudRate: parsed.baudRate ?? prev.baudRate,
        dataBits: parsed.dataBits ?? prev.dataBits,
        parity: parsed.parity ?? prev.parity,
        stopBits: parsed.stopBits ?? prev.stopBits,
        flowControl: parsed.flowControl ?? prev.flowControl,
        timebaseMode: parsed.timebaseMode ?? prev.timebaseMode,
        sampleRateHz: parsed.sampleRateHz ?? prev.sampleRateHz,
        timestampChannel: parsed.timestampChannel ?? prev.timestampChannel,
        autoReconnect: parsed.autoReconnect ?? prev.autoReconnect,
        regexPattern: parsed.regexPattern ?? prev.regexPattern,
        structSchema: parsed.structSchema ?? prev.structSchema,
        echoParsedLines: parsed.echoParsedLines ?? prev.echoParsedLines,
        channelAliases: mergedAliases,
        channelUnits: mergedUnits,
        derivedChannels: derived,
        scopeBindings: syncScopeBindingsFromWidgets(nextWidgets),
        metricsRefChannel: parsed.metricsRefChannel ?? prev.metricsRefChannel,
        metricsActualChannel:
          parsed.metricsActualChannel ?? prev.metricsActualChannel,
        fftChannel: parsed.fftChannel ?? prev.fftChannel,
        fftWindowSize: parsed.fftWindowSize ?? prev.fftWindowSize,
        attitudeBinding: parsed.attitudeBinding ?? prev.attitudeBinding,
        estopPayload: parsed.estopPayload ?? prev.estopPayload,
        estopMode: parsed.estopMode ?? prev.estopMode,
        agentBridgeConfig: mergedBridge,
        udpMirrorConfig: parsed.udpMirrorConfig
          ? { ...DEFAULT_UDP_MIRROR_CONFIG, ...parsed.udpMirrorConfig }
          : prev.udpMirrorConfig,
        tabs: nextTabs,
        activeTabId: nextActiveTabId,
        widgets: nextWidgets,
        activePreset: activeTab.preset,
        layout: activeTab.layout.map((x) => ({ ...x })),
        customSliders: parsed.customSliders ?? prev.customSliders,
        quickCommands: incomingButtons ?? prev.quickCommands,
        parameterPresets: incomingPresets,
        loadedConfigPath: sourcePath !== undefined ? sourcePath : prev.loadedConfigPath,
      });
      const next = get();
      saveWorkspace(next);
      void next.initAgentBridge();

      const metricsChanged =
        prev.metricsRefChannel !== next.metricsRefChannel ||
        prev.metricsActualChannel !== next.metricsActualChannel;
      const timebaseChanged =
        prev.timebaseMode !== next.timebaseMode ||
        prev.sampleRateHz !== next.sampleRateHz ||
        prev.timestampChannel !== next.timestampChannel;
      const transportChanged =
        prev.sourceKind !== next.sourceKind ||
        prev.protocol !== next.protocol ||
        prev.baudRate !== next.baudRate ||
        prev.dataBits !== next.dataBits ||
        prev.parity !== next.parity ||
        prev.stopBits !== next.stopBits ||
        prev.flowControl !== next.flowControl ||
        prev.networkEndpoint !== next.networkEndpoint ||
        prev.regexPattern !== next.regexPattern ||
        prevStructJson !== JSON.stringify(next.structSchema);

      if (isTauriRuntime()) {
        void setMetricsChannels(next.metricsRefChannel, next.metricsActualChannel).catch(
          (err) => get().pushLog("ERR", String(err))
        );
        void setDerivedChannels(next.derivedChannels).catch((err) =>
          get().pushLog("ERR", String(err))
        );
        void setFftConfig(
          next.layout.some((item) => item.i === "fft"),
          next.fftChannel,
          next.fftWindowSize
        ).catch((err) => get().pushLog("ERR", String(err)));
        void setTimebaseConfigBackend({
          timebaseMode: next.timebaseMode,
          sampleRateHz: next.sampleRateHz,
          timestampChannel: next.timestampChannel,
        }).catch((err) => get().pushLog("ERR", String(err)));
      }

      if (prev.connected && (metricsChanged || timebaseChanged)) {
        set({ metrics: EMPTY_METRICS });
        get().pushLog(
          "INFO",
          `已热同步指标与时基至后端 (CH${next.metricsRefChannel} -> CH${next.metricsActualChannel}, ${next.sampleRateHz} Hz)`
        );
      }

      get().pushLog("OK", "Workspace profile imported");
      const reconnectHint =
        prev.connected && transportChanged
          ? "连接或协议参数已变更，需断开重连后生效"
          : undefined;
      if (reconnectHint) {
        get().pushLog("INFO", reconnectHint);
      }
      if (policyDowngraded) {
        get().pushToast(
          "info",
          "工程配置已导入（安全降级）",
          [
            "已将导入配置中的自动下发策略降级为确认模式，并保留本机录包目录",
            reconnectHint,
          ]
            .filter(Boolean)
            .join("；")
        );
      } else if (reconnectHint) {
        get().pushToast("info", "工程配置已导入", reconnectHint);
      } else {
        get().pushToast("success", "工程配置已导入");
      }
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
      const ext = filename.includes(".") ? filename.split(".").pop() ?? "" : "";
      const targetPath = await pickSaveFilePath(
        filename,
        ext ? [{ name: ext.toUpperCase(), extensions: [ext] }] : undefined
      );
      if (!targetPath) return;
      const savedPath = await saveExportFile(filename, content, targetPath);
      get().pushLog("OK", `Exported -> ${savedPath}`);
      get().pushToast("success", "文件已保存", savedPath);
    } catch (err) {
      get().pushLog("ERR", String(err));
      get().pushToast("error", "文件导出失败", String(err));
    }
  },
}));
