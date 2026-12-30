import { Channel, invoke } from "@tauri-apps/api/core";
import { open as dialogOpen, save as dialogSave } from "@tauri-apps/plugin-dialog";
import type {
  AgentBridgeConfig,
  AgentBridgeStatus,
  ChecksumKind,
  ConnectConfig,
  DataSegment,
  DerivedChannelDef,
  ExportRequest,
  ExportResult,
  PeriodicTxSpec,
  PortInfo,
  RecordMarker,
  RecordStartConfig,
  RecordingStatus,
  RecordingSummary,
  ReplayDataset,
  SessionStateSnapshot,
  TelemetryEvent,
  UdpMirrorConfig,
  UdpMirrorStatus,
} from "../types/telemetry";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function listPorts(): Promise<PortInfo[]> {
  return invoke<PortInfo[]>("list_ports");
}

export async function connectPort(
  config: ConnectConfig,
  onEvent: (event: TelemetryEvent) => void
): Promise<void> {
  const channel = new Channel<TelemetryEvent>();
  channel.onmessage = onEvent;
  await invoke("connect_port", {
    config,
    onEvent: channel,
  });
}

export async function disconnectPort(): Promise<void> {
  await invoke("disconnect_port");
}

export async function setMetricsChannels(
  refChannel: number,
  actualChannel: number
): Promise<void> {
  await invoke("set_metrics_channels", {
    refChannel,
    actualChannel,
  });
}

export async function setTimebaseConfigBackend(params: {
  timebaseMode?: string;
  sampleRateHz?: number;
  timestampChannel?: number;
}): Promise<void> {
  await invoke("set_timebase_config", {
    timebaseMode: params.timebaseMode ?? null,
    sampleRateHz: params.sampleRateHz ?? null,
    timestampChannel: params.timestampChannel ?? null,
  });
}

export async function setFftConfig(
  enabled: boolean,
  channel: number,
  windowSize: number
): Promise<void> {
  await invoke("set_fft_config", {
    enabled,
    channel,
    windowSize,
  });
}

export async function setDerivedChannels(
  defs: DerivedChannelDef[]
): Promise<void> {
  await invoke("set_derived_channels", { defs });
}

export async function setHexCapture(enabled: boolean): Promise<void> {
  await invoke("set_hex_capture", { enabled });
}

export async function setControlSignals(
  dtr?: boolean,
  rts?: boolean
): Promise<void> {
  await invoke("set_control_signals", { dtr, rts });
}

export async function sendPayload(
  payload: string,
  mode: "text" | "hex",
  lineEnding: "lf" | "crlf" | "none",
  checksum: ChecksumKind
): Promise<void> {
  await invoke("send_payload", {
    payload,
    mode,
    lineEnding,
    checksum,
  });
}

export async function sendTemplatePayload(params: {
  template: string;
  name: string;
  value: number;
  digits: number;
  mode: "text" | "hex";
  lineEnding: "lf" | "crlf" | "none";
  checksum: ChecksumKind;
}): Promise<void> {
  await invoke("send_template_payload", params);
}

export async function triggerEstop(
  payload?: string,
  mode?: "text" | "hex",
  checksum?: ChecksumKind
): Promise<void> {
  await invoke("trigger_estop", { payload, mode, checksum });
}

export async function resetEstop(): Promise<void> {
  await invoke("reset_estop");
}

export async function startPeriodicTx(spec: PeriodicTxSpec): Promise<void> {
  await invoke("start_periodic_tx", { spec });
}

export async function stopPeriodicTx(id: string): Promise<void> {
  await invoke("stop_periodic_tx", { id });
}

export async function stopAllPeriodicTx(): Promise<void> {
  await invoke("stop_all_periodic_tx");
}

export async function getSessionState(): Promise<SessionStateSnapshot> {
  return invoke<SessionStateSnapshot>("get_session_state");
}

export async function sendCommand(payload: string): Promise<void> {
  await invoke("send_command", { payload });
}

export async function saveExportFile(
  filename: string,
  content: string,
  targetPath?: string | null
): Promise<string> {
  return invoke<string>("save_export_file", {
    filename,
    content,
    targetPath: targetPath ?? null,
  });
}

export async function loadReplayFile(
  path: string,
  maxFrames?: number
): Promise<ReplayDataset> {
  return invoke<ReplayDataset>("load_replay_file", {
    path,
    maxFrames: maxFrames ?? null,
  });
}

export async function pickSaveFilePath(
  defaultPath: string,
  filters?: { name: string; extensions: string[] }[]
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const picked = await dialogSave({
    defaultPath,
    filters,
  });
  return typeof picked === "string" && picked.trim() ? picked : null;
}

export async function pickOpenFilePath(
  filters?: { name: string; extensions: string[] }[]
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const picked = await dialogOpen({
    multiple: false,
    directory: false,
    filters,
  });
  return typeof picked === "string" && picked.trim() ? picked : null;
}

export async function pickDirectoryPath(
  defaultPath?: string
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const picked = await dialogOpen({
    multiple: false,
    directory: true,
    defaultPath: defaultPath?.trim() || undefined,
  });
  return typeof picked === "string" && picked.trim() ? picked : null;
}

export async function resetMetrics(): Promise<void> {
  await invoke("reset_metrics");
}

export async function startRecording(
  config: RecordStartConfig
): Promise<RecordingStatus> {
  return invoke<RecordingStatus>("start_recording", { config });
}

export async function stopRecording(): Promise<RecordingSummary> {
  return invoke<RecordingSummary>("stop_recording");
}

export async function addRecordMarker(
  label: string,
  note: string
): Promise<RecordMarker> {
  return invoke<RecordMarker>("add_record_marker", { label, note });
}

export async function getRecordingStatus(): Promise<RecordingStatus> {
  return invoke<RecordingStatus>("get_recording_status");
}

export async function exportMcapToCsv(mcapPath: string): Promise<string> {
  return invoke<string>("export_mcap_to_csv", { mcapPath });
}

export async function configureAgentBridge(
  config: AgentBridgeConfig
): Promise<AgentBridgeStatus> {
  return invoke<AgentBridgeStatus>("configure_agent_bridge", { config });
}

export async function getAgentBridgeStatus(): Promise<AgentBridgeStatus> {
  return invoke<AgentBridgeStatus>("get_agent_bridge_status");
}

export async function syncAgentWorkspace(payload: {
  sliders: {
    id: string;
    name: string;
    val: number;
    min: number;
    max: number;
    step: number;
    digits: number;
    template: string;
    mode: string;
    lineEnding: string;
    checksum: ChecksumKind;
  }[];
  commands: {
    id: string;
    name: string;
    payload: string;
    mode: string;
    lineEnding: string;
    checksum: ChecksumKind;
  }[];
  channelAliases: Record<number, string>;
  channelUnits: Record<number, string>;
  sessionsDir: string;
}): Promise<void> {
  await invoke("sync_agent_workspace", { payload });
}

export async function resolveAgentAction(
  id: string,
  approved: boolean
): Promise<void> {
  await invoke("resolve_agent_action", { id, approved });
}

export async function configureUdpMirror(
  config: UdpMirrorConfig
): Promise<UdpMirrorStatus> {
  return invoke<UdpMirrorStatus>("configure_udp_mirror", { config });
}

export async function getUdpMirrorStatus(): Promise<UdpMirrorStatus> {
  return invoke<UdpMirrorStatus>("get_udp_mirror_status");
}

export async function pickOpenDirectoryPath(): Promise<string | null> {
  const picked = await dialogOpen({
    directory: true,
    multiple: false,
  });
  return typeof picked === "string" ? picked : null;
}

export async function syncSegments(segments: DataSegment[]): Promise<void> {
  await invoke("sync_segments", { segments });
}

export async function splitRecordSegment(
  label?: string,
  note?: string,
  source?: string
): Promise<{ segment: DataSegment; segments: DataSegment[]; startSeq: number }> {
  return invoke("split_record_segment", { label, note, source });
}

export async function exportDataPackage(
  request: ExportRequest
): Promise<ExportResult> {
  return invoke<ExportResult>("export_data_package", { request });
}

export async function readTextFile(path: string): Promise<string> {
  return invoke<string>("read_text_file", { path });
}

export async function getLaunchConfigPath(): Promise<string | null> {
  return invoke<string | null>("get_launch_config_path");
}
