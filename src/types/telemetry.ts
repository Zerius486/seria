import type { Layout } from "react-grid-layout";

export type SourceKind = "serial" | "udp" | "tcp_server" | "tcp_client" | "mock";
export type StreamProtocol =
  | "just_float"
  | "fire_water"
  | "regex_kv"
  | "custom_struct";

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

export interface ConnectConfig {
  sourceKind: SourceKind;
  endpoint: string;
  baudRate: number;
  protocol: StreamProtocol;
  timebaseMode: TimebaseMode;
  sampleRateHz: number;
  timestampChannel: number;
  autoReconnect: boolean;
  regexPattern?: string;
  structSchema?: StructSchema;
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

export type ScopeWidgetId = "scope_1" | "scope_2";
export type WidgetId =
  | ScopeWidgetId
  | "metrics"
  | "fft"
  | "attitude"
  | "controls"
  | "terminal";

export interface WidgetMeta {
  id: WidgetId;
  title: string;
  minW: number;
  minH: number;
  defaultW: number;
  defaultH: number;
}

export type PresetId = "standard" | "scope" | "analysis" | "blank";

export interface DerivedChannelDef {
  id: number; // 0..3 -> maps to global channel index 16..19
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

export interface QuickCommandDef {
  id: string;
  name: string;
  payload: string;
  mode: "text" | "hex";
  lineEnding: "lf" | "crlf" | "none";
  checksum: ChecksumKind;
  intervalMs: number;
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

export type GridLayoutArray = Layout;
