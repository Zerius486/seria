import type { Layout } from "react-grid-layout";

export type SourceKind = "serial" | "udp" | "tcp_server" | "tcp_client" | "mock";
export type StreamProtocol =
  | "just_float"
  | "fire_water"
  | "regex_kv"
  | "custom_struct"
  | "raw_data";

export type ChecksumKind =
  | "none"
  | "sum8"
  | "xor8"
  | "crc8"
  | "crc16_modbus"
  | "crc16_ccitt"
  | "crc32";

export type StructFieldType =
  | "u8"
  | "i8"
  | "u16"
  | "i16"
  | "u32"
  | "i32"
  | "f32";

export type Endianness = "le" | "be";

export interface StructField {
  name: string;
  dataType: StructFieldType;
  endian: Endianness;
  scale: number;
}

export interface StructSchema {
  headerHex: string;
  fields: StructField[];
  checksum: ChecksumKind;
}

export type TimebaseMode = "fixed_rate" | "host_time" | "channel";

export type SerialDataBits = 7 | 8;
export type SerialParity = "none" | "odd" | "even";
export type SerialStopBits = 1 | 2;
export type SerialFlowControl = "none" | "software" | "hardware";

export type AttitudeMode = "euler_deg" | "euler_rad" | "quat";

export interface AttitudeBinding {
  mode: AttitudeMode;
  ch0: number;
  ch1: number;
  ch2: number;
  ch3: number;
}

export interface ConnectConfig {
  sourceKind: SourceKind;
  endpoint: string;
  baudRate: number;
  dataBits: SerialDataBits;
  parity: SerialParity;
  stopBits: SerialStopBits;
  flowControl: SerialFlowControl;
  protocol: StreamProtocol;
  timebaseMode: TimebaseMode;
  sampleRateHz: number;
  timestampChannel: number;
  autoReconnect: boolean;
  regexPattern?: string;
  structSchema?: StructSchema;
  echoParsedLines?: boolean;
  derivedChannels?: DerivedChannelDef[];
  dtr?: boolean;
  rts?: boolean;
}

export interface PortInfo {
  name: string;
  portType: "usb" | "mock" | "pci" | "unknown";
  description: string;
  vid?: number | null;
  pid?: number | null;
  serialNumber?: string | null;
  manufacturer?: string | null;
  product?: string | null;
  interface?: number | null;
  location?: string | null;
}

export interface ControlMetrics {
  currentErr: number;
  rmse: number;
  mae: number;
  maxAbsErr: number;
  iae: number;
  itae: number;
  overshootPct: number | null;
  riseTimeMs: number | null;
  settlingTimeMs: number | null;
  steadyStateErr: number | null;
}

export interface FftFrame {
  channel: number;
  sampleRateHz: number;
  freqsHz: number[];
  magnitudesDb: number[];
  peakFreqHz: number;
  peakDb: number;
}

export type TelemetryEvent =
  | {
      kind: "batch";
      timestampsMs: number[];
      channelCount: number;
      channels: number[][];
      derivedChannels?: number[][];
      metrics: ControlMetrics;
      frameRateHz: number;
      droppedFrames: number;
      rxBytesPerSec: number;
    }
  | {
      kind: "fft";
      frame: FftFrame;
    }
  | {
      kind: "rawHex";
      bytes: number[];
    }
  | {
      kind: "channelNames";
      names: string[];
    }
  | {
      kind: "status";
      state: string;
      message: string;
    }
  | {
      kind: "log";
      level: string;
      message: string;
    }
  | {
      kind: "disconnected";
      reason: string;
    };

export type ScopeWidgetId = string;
export type WidgetKind =
  | "scope"
  | "xy_plot"
  | "stat_gauge"
  | "segments"
  | "metrics"
  | "fft"
  | "attitude"
  | "controls"
  | "terminal";

export type WidgetId = string;

export interface XyPlotConfig {
  xCh: number;
  yCh: number;
  trailPoints: number;
  equalAspect: boolean;
  showFade: boolean;
  lockRange: boolean;
  rangeMinX?: number;
  rangeMaxX?: number;
  rangeMinY?: number;
  rangeMaxY?: number;
}

export interface StatGaugeCardConfig {
  ch: number;
  warnHigh?: number | null;
  dangerHigh?: number | null;
  warnLow?: number | null;
  dangerLow?: number | null;
  digits?: number;
}

export interface StatGaugeConfig {
  cards: StatGaugeCardConfig[];
  bitfieldEnabled: boolean;
  bitfieldCh: number;
  bitLabels: string[];
}

export interface WidgetInstance {
  id: string;
  kind: WidgetKind;
  title?: string;
  scopeChannels?: number[];
  xyConfig?: XyPlotConfig;
  gaugeConfig?: StatGaugeConfig;
}

export interface WorkspaceTab {
  id: string;
  title: string;
  preset: PresetId;
  layout: Layout;
}

export interface WidgetMeta {
  kind: WidgetKind;
  title: string;
  titleEn: string;
  minW: number;
  minH: number;
  defaultW: number;
  defaultH: number;
  multiInstance?: boolean;
}

export type PresetId =
  | "standard"
  | "terminal_deck"
  | "scope"
  | "analysis"
  | "xy_gauge"
  | "blank";

export type SegmentMode = "continuous" | "gated";

export interface DataSegment {
  id: number;
  label: string;
  startMs: number;
  endMs: number | null;
  excluded: boolean;
  note: string;
  source: string; // "manual" | "button" | "api" | "replay"
  frameCount?: number;
}

export interface ReplayDataset {
  sourcePath: string;
  format: "mcap" | "csv";
  channelCount: number;
  channelNames: string[];
  channelUnits: string[];
  timestampsMs: number[];
  channels: number[][];
  markers: RecordMarker[];
  segments?: DataSegment[];
  totalFrames: number;
  downsampled: boolean;
  durationMs: number;
}

export interface ReplayState {
  active: boolean;
  dataset: ReplayDataset | null;
  playing: boolean;
  speed: number;
  cursorMs: number;
  durationMs: number;
}

export interface DerivedChannelDef {
  id: number; // 0..7 -> maps to global channel index 64..71
  enabled: boolean;
  label: string;
  op: "diff" | "deriv" | "norm3";
  chA: number;
  chB: number;
  chC: number;
}

export interface CustomSliderDef {
  id: string;
  name: string;
  val: number;
  min: number;
  max: number;
  step: number;
  digits: number;
  template: string; // e.g. "set {{name}}={{val}}"
  mode: "text" | "hex";
  lineEnding: "lf" | "crlf" | "none";
  checksum: ChecksumKind;
  sendOnRelease: boolean;
}

export type DebugButtonKind = "trigger" | "toggle" | "momentary" | "macro";
export type DebugButtonColor =
  | "default"
  | "primary"
  | "success"
  | "warning"
  | "danger";

export interface MacroStepDef {
  payload: string;
  mode: "text" | "hex";
  lineEnding?: "lf" | "crlf" | "none";
  checksum?: ChecksumKind;
  delayMs?: number;
}

export interface QuickCommandDef {
  id: string;
  name: string;
  payload: string;
  mode: "text" | "hex";
  lineEnding: "lf" | "crlf" | "none";
  checksum: ChecksumKind;
  intervalMs: number;
  // Optional upgraded Debug Deck fields
  group?: string;
  kind?: DebugButtonKind;
  color?: DebugButtonColor;
  hotkey?: string;
  confirm?: boolean;
  offPayload?: string;
  releasePayload?: string;
  steps?: MacroStepDef[];
  autoSplitSegment?: string;
}

export interface ParameterPresetDef {
  id: string;
  name: string;
  group?: string;
  color?: DebugButtonColor;
  hotkey?: string;
  autoSplitSegment?: string;
  values: Record<string, number>; // slider name or id -> target value
}

export type ExportFormat = "csv" | "mcap" | "npy";
export type ExportScope = "all" | "split_dir" | "segment";

export interface ExportRequest {
  source: "buffer" | "recording";
  mcapPath?: string;
  format: ExportFormat;
  scope: ExportScope;
  outputPath: string;
  channels?: number[];
  segmentIds?: number[];
  rangeStartMs?: number;
  rangeEndMs?: number;
  includeExcluded: boolean;
  zeroBasedTime: boolean;
  segments?: DataSegment[];
  channelMeta?: ChannelMetaInfo[];
}

export interface ExportArtifact {
  path: string;
  segmentId?: number;
  segmentLabel?: string;
  frames: number;
  startMs: number;
  endMs: number;
}

export interface ExportResult {
  format: ExportFormat;
  scope: ExportScope;
  outputPath: string;
  manifestPath?: string;
  totalFrames: number;
  totalFiles: number;
  artifacts: ExportArtifact[];
}

export interface LayoutIssue {
  severity: "error" | "warning";
  code: string;
  message: string;
  widgetId?: string;
}

export interface LayoutPreviewResult {
  tabId: string;
  tabTitle: string;
  availableTabs: string[];
  viewportWidth: number;
  viewportHeight: number;
  canvasWidthPx: number;
  canvasHeightPx: number;
  rowHeightPx: number;
  totalRows: number;
  contentHeightPx: number;
  fitsSingleScreen: boolean;
  overflowPx: number;
  canvasFillPct: number;
  widgets: {
    id: string;
    kind: string;
    title: string;
    x: number;
    y: number;
    w: number;
    h: number;
    bboxPx: { x: number; y: number; width: number; height: number };
    details: string[];
    hasIssue: boolean;
    overflowsFold: boolean;
  }[];
  issues: LayoutIssue[];
  asciiGrid: string;
  svg?: string;
}

export interface MetricSnapshot {
  id: string;
  label: string;
  overshoot: string;
  settling: string;
  rmse: string;
  iae: string;
}

export interface LogEntry {
  id: number;
  ts: string;
  level: string;
  message: string;
}

export interface ChannelMetaInfo {
  index: number;
  alias: string;
  unit: string;
}

export interface RecordStartConfig {
  outputDir?: string;
  label?: string;
  sourceKind: string;
  endpoint: string;
  protocol: string;
  timebaseMode: string;
  nominalRateHz: number;
  channels: ChannelMetaInfo[];
}

export interface GapSegment {
  startMs: number;
  endMs: number;
  durationMs: number;
}

export interface CaptureQuality {
  totalFrames: number;
  decoderDroppedFrames: number;
  recorderDroppedFrames: number;
  actualRateHz: number;
  dtMeanMs: number;
  dtMaxMs: number;
  dtJitterStdMs: number;
  gapSegments: GapSegment[];
}

export interface RecordMarker {
  tMs: number;
  label: string;
  note: string;
}

export interface RecordingStatus {
  active: boolean;
  sessionDir: string | null;
  mcapPath: string | null;
  frames: number;
  markers: number;
  dropped: number;
  elapsedMs: number;
}

export interface RecordingSummary {
  sessionDir: string;
  mcapPath: string;
  metaPath: string;
  frames: number;
  durationMs: number;
  markers: number;
  quality: CaptureQuality;
}

export type AgentTxPolicy = "disabled" | "confirm" | "whitelist_auto";
export type SettingsTab = "protocol" | "timebase" | "channels" | "agent" | "profile";

export interface AgentBridgeConfig {
  enabled: boolean;
  port: number;
  txPolicy: AgentTxPolicy;
  maxStepRatio: number;
  minCooldownMs: number;
}

export interface PendingAgentAction {
  id: string;
  kind: string;
  targetName: string;
  currentVal: number | null;
  requestedVal: number | null;
  previewPayload: string;
  reason: string;
}

export interface AgentBridgeStatus {
  running: boolean;
  port: number;
  txPolicy: AgentTxPolicy;
  estopLocked: boolean;
  pendingAction: PendingAgentAction | null;
  token?: string | null;
  discoveryPath?: string | null;
  portFallback?: boolean;
}

export type UdpMirrorMode = "raw" | "just_float";

export interface UdpMirrorConfig {
  enabled: boolean;
  targetPort: number;
  mode: UdpMirrorMode;
}

export interface UdpMirrorStatus {
  enabled: boolean;
  running: boolean;
  targetPort: number;
  mode: UdpMirrorMode;
  forwardedPackets: number;
  droppedPackets: number;
}

export interface PeriodicTxSpec {
  id: string;
  payload: string;
  mode: "text" | "hex";
  lineEnding: "lf" | "crlf" | "none";
  checksum: ChecksumKind;
  intervalMs: number;
}

export interface SessionStateSnapshot {
  connected: boolean;
  sourceKind: string;
  endpoint: string;
  protocol: string;
  estopLocked: boolean;
  activePeriodicIds: string[];
  recording: RecordingStatus;
}

export type GridLayoutArray = Layout;
