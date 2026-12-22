import { useState } from "react";
import { Check, Copy, Download, Eye, EyeOff, FolderOpen, Plus, ShieldAlert, Trash2, Upload, X } from "lucide-react";
import { CustomSelect, type SelectOption } from "./ui/CustomSelect";
import { Switch } from "./ui/Switch";
import { buildAnalysisSnippet, type AnalysisSnippetLang } from "../lib/codeSnippets";
import { t } from "../lib/i18n";
import { isTauriRuntime, pickDirectoryPath } from "../lib/ipc";
import { MAX_DERIVED_CHANNELS, MAX_RAW_CHANNELS } from "../lib/telemetryBus";
import { useAppStore } from "../stores/useAppStore";
import type {
  AgentTxPolicy,
  ChecksumKind,
  Endianness,
  SerialDataBits,
  SerialFlowControl,
  SerialParity,
  SerialStopBits,
  StructFieldType,
  TimebaseMode,
  UdpMirrorMode,
} from "../types/telemetry";

const MIRROR_MODE_OPTIONS: SelectOption[] = [
  { value: "just_float", label: "JustFloat f32", description: "解码后小端 f32 + 尾帧 00 00 80 7F" },
  { value: "raw", label: "Raw Bytes", description: "零解析转发原始 RX 字节流" },
];

const ANALYSIS_SNIPPET_TABS: { id: AnalysisSnippetLang; label: string }[] = [
  { id: "py_ndjson", label: "Python Stream" },
  { id: "py_f32", label: "NumPy f32" },
  { id: "py_udp", label: "UDP Mirror" },
  { id: "matlab", label: "MATLAB" },
  { id: "mcp", label: "MCP stdio" },
];

const AGENT_POLICY_OPTIONS: SelectOption[] = [
  { value: "disabled", label: "仅只读观测 (默认安全)", description: "允许读取原始数据与录包，禁止串口下发" },
  { value: "confirm", label: "白名单 + 人工确认", description: "调节白名单滑块/指令前在顶栏弹窗确认" },
  { value: "whitelist_auto", label: "白名单自动下发", description: "受上下限、单步与冷却护栏限制自动发送" },
];

const FIELD_TYPES: SelectOption[] = [
  { value: "u8", label: "u8" },
  { value: "i8", label: "i8" },
  { value: "u16", label: "u16" },
  { value: "i16", label: "i16" },
  { value: "u32", label: "u32" },
  { value: "i32", label: "i32" },
  { value: "f32", label: "f32" },
];

const ENDIAN_OPTIONS: SelectOption[] = [
  { value: "le", label: "LE" },
  { value: "be", label: "BE" },
];

const CHECKSUM_OPTIONS: SelectOption[] = [
  { value: "none", label: "无校验" },
  { value: "sum8", label: "SUM8" },
  { value: "xor8", label: "XOR8" },
  { value: "crc8", label: "CRC8" },
  { value: "crc16_modbus", label: "CRC16-Modbus" },
  { value: "crc16_ccitt", label: "CRC16-CCITT" },
  { value: "crc32", label: "CRC32" },
];

const TIMEBASE_OPTIONS: SelectOption[] = [
  { value: "fixed_rate", label: "固定采样率 (推荐控制环)", description: "按采样率均分步进，消除 USB 分包阶梯抖动" },
  { value: "host_time", label: "主机到达时间", description: "适合非周期事件或不定频日志" },
  { value: "channel", label: "指定通道时间戳 (ms)", description: "直接使用 MCU 上传的时间戳通道" },
];

const DATA_BITS_OPTIONS: SelectOption[] = [
  { value: "8", label: "8 位" },
  { value: "7", label: "7 位" },
];

const PARITY_OPTIONS: SelectOption[] = [
  { value: "none", label: "无校验 (N)" },
  { value: "even", label: "偶校验 (E)" },
  { value: "odd", label: "奇校验 (O)" },
];

const STOP_BITS_OPTIONS: SelectOption[] = [
  { value: "1", label: "1 位" },
  { value: "2", label: "2 位" },
];

const FLOW_CONTROL_OPTIONS: SelectOption[] = [
  { value: "none", label: "无流控" },
  { value: "hardware", label: "硬件 RTS/CTS" },
  { value: "software", label: "软件 XON/XOFF" },
];

const DERIVED_OP_OPTIONS: SelectOption[] = [
  { value: "diff", label: "A - B (差值)" },
  { value: "deriv", label: "d/dt(A) (微分)" },
  { value: "norm3", label: "√(A²+B²+C²) (模长)" },
];

export function SettingsModal() {
  const open = useAppStore((s) => s.settingsOpen);
  const setOpen = useAppStore((s) => s.setSettingsOpen);
  const locale = useAppStore((s) => s.locale);
  const setLocale = useAppStore((s) => s.setLocale);

  const timebaseMode = useAppStore((s) => s.timebaseMode);
  const sampleRateHz = useAppStore((s) => s.sampleRateHz);
  const timestampChannel = useAppStore((s) => s.timestampChannel);
  const autoReconnect = useAppStore((s) => s.autoReconnect);
  const regexPattern = useAppStore((s) => s.regexPattern);
  const structSchema = useAppStore((s) => s.structSchema);
  const echoParsedLines = useAppStore((s) => s.echoParsedLines);
  const estopPayload = useAppStore((s) => s.estopPayload);
  const estopMode = useAppStore((s) => s.estopMode);
  const sessionsDir = useAppStore((s) => s.sessionsDir);
  const setTimebaseConfig = useAppStore((s) => s.setTimebaseConfig);

  const dataBits = useAppStore((s) => s.dataBits);
  const parity = useAppStore((s) => s.parity);
  const stopBits = useAppStore((s) => s.stopBits);
  const flowControl = useAppStore((s) => s.flowControl);
  const setSerialFraming = useAppStore((s) => s.setSerialFraming);

  const channelCount = useAppStore((s) => s.channelCount);
  const channelAliases = useAppStore((s) => s.channelAliases);
  const channelUnits = useAppStore((s) => s.channelUnits);
  const setChannelAlias = useAppStore((s) => s.setChannelAlias);
  const setChannelUnit = useAppStore((s) => s.setChannelUnit);
  const derivedChannels = useAppStore((s) => s.derivedChannels);
  const upsertDerivedChannel = useAppStore((s) => s.upsertDerivedChannel);
  const removeDerivedChannel = useAppStore((s) => s.removeDerivedChannel);

  const exportWorkspaceJson = useAppStore((s) => s.exportWorkspaceJson);
  const importWorkspaceJson = useAppStore((s) => s.importWorkspaceJson);
  const saveExport = useAppStore((s) => s.saveExport);

  const tab = useAppStore((s) => s.settingsTab);
  const setTab = useAppStore((s) => s.setSettingsTab);
  const agentBridgeConfig = useAppStore((s) => s.agentBridgeConfig);
  const agentBridgeStatus = useAppStore((s) => s.agentBridgeStatus);
  const updateAgentBridgeConfig = useAppStore((s) => s.updateAgentBridgeConfig);
  const udpMirrorConfig = useAppStore((s) => s.udpMirrorConfig);
  const udpMirrorStatus = useAppStore((s) => s.udpMirrorStatus);
  const updateUdpMirrorConfig = useAppStore((s) => s.updateUdpMirrorConfig);
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const [mcpCopied, setMcpCopied] = useState(false);
  const [tokenVisible, setTokenVisible] = useState(false);
  const [tokenCopied, setTokenCopied] = useState(false);
  const [analysisLang, setAnalysisLang] = useState<AnalysisSnippetLang>("py_ndjson");
  const [showAll64, setShowAll64] = useState(false);

  if (!open) return null;

  let regexError: string | null = null;
  if (regexPattern.trim()) {
    try {
      new RegExp(regexPattern.trim());
    } catch (err) {
      regexError = err instanceof Error ? err.message : String(err);
    }
  }

  const activeApiPort = agentBridgeStatus?.running
    ? agentBridgeStatus.port
    : agentBridgeConfig.port;
  const activeApiToken = agentBridgeStatus?.token ?? "";
  const analysisSnippet = buildAnalysisSnippet(
    analysisLang,
    activeApiPort,
    activeApiToken,
    udpMirrorConfig.targetPort
  );

  const copyMcpSnippet = async () => {
    try {
      await navigator.clipboard.writeText(analysisSnippet);
      setMcpCopied(true);
      setTimeout(() => setMcpCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setTokenCopied(true);
      setTimeout(() => setTokenCopied(false), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  const updateField = (idx: number, patch: Partial<typeof structSchema.fields[number]>) => {
    const next = structSchema.fields.map((f, i) => (i === idx ? { ...f, ...patch } : f));
    setTimebaseConfig({ structSchema: { ...structSchema, fields: next } });
  };

  const addStructField = () => {
    setTimebaseConfig({
      structSchema: {
        ...structSchema,
        fields: [
          ...structSchema.fields,
          {
            name: `ch${structSchema.fields.length}`,
            dataType: "i16",
            endian: "le",
            scale: 1.0,
          },
        ],
      },
    });
  };

  const removeStructField = (idx: number) => {
    setTimebaseConfig({
      structSchema: {
        ...structSchema,
        fields: structSchema.fields.filter((_, i) => i !== idx),
      },
    });
  };

  const addDerived = () => {
    for (let id = 0; id < MAX_DERIVED_CHANNELS; id++) {
      if (!derivedChannels.some((d) => d.id === id)) {
        upsertDerivedChannel({
          id,
          enabled: true,
          label: `V${id}`,
          op: "diff",
          chA: 0,
          chB: 1,
          chC: 2,
        });
        return;
      }
    }
  };

  const handleExportProfile = async () => {
    const json = exportWorkspaceJson();
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    await saveExport(`seria_profile_${ts}.seria.json`, json);
  };

  const handleImportFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const ok = importWorkspaceJson(String(reader.result || ""));
      setImportMsg(ok ? "工程配置已导入并应用" : "配置文件格式无效");
    };
    reader.readAsText(file);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-[2px] p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) setOpen(false);
      }}
    >
      <div className="w-full max-w-2xl max-h-[84vh] flex flex-col rounded-xl border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-[var(--shadow-popover)] overflow-hidden text-xs">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)]">
          <div className="flex items-center gap-3">
            <span className="text-sm font-semibold text-[var(--text-primary)]">
              {t(locale, "settings.title")}
            </span>
            <div className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[11px]">
              {(
                [
                  { id: "protocol", label: t(locale, "settings.tabProtocol") },
                  { id: "timebase", label: t(locale, "settings.tabTimebase") },
                  { id: "channels", label: t(locale, "settings.tabChannels") },
                  { id: "agent", label: t(locale, "settings.tabAgent") },
                  { id: "profile", label: t(locale, "settings.tabProfile") },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className="px-2.5 py-1 rounded-[4px] cursor-pointer transition"
                  style={{
                    backgroundColor: tab === item.id ? "var(--bg-elevated)" : "transparent",
                    color: tab === item.id ? "var(--text-primary)" : "var(--text-muted)",
                  }}
                >
                  {item.label}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setOpen(false)}
            className="p-1 rounded hover:bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-4">
          {tab === "protocol" && (
            <div className="space-y-4">
              <div className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                <div className="font-medium text-[var(--text-primary)]">
                  Regex KV 正则提取模板
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  留空则按严格键值模式提取（如 <code className="font-terminal">v0: 1.5, v1: -2.0</code> → <code className="font-terminal">[1.5, -2.0]</code>，不会把键名里的数字当通道）；自定义正则可填如{" "}
                  <code className="font-terminal">[a-zA-Z_]+=(-?\d+(?:\.\d+)?)</code>
                </div>
                <input
                  type="text"
                  value={regexPattern}
                  onChange={(e) => setTimebaseConfig({ regexPattern: e.target.value })}
                  placeholder="可选自定义正则表达式 (语法错误将阻止连接)"
                  className="w-full px-2.5 py-1.5 rounded border bg-[var(--bg-card)] font-terminal text-xs outline-none focus:border-[var(--border-strong)]"
                  style={{
                    borderColor: regexError ? "var(--danger)" : "var(--border-subtle)",
                  }}
                />
                {regexError && (
                  <div className="text-[11px] text-[var(--danger)] font-terminal">
                    正则语法错误：{regexError}（连接前必须修正，不再静默回退）
                  </div>
                )}
              </div>

              <div className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex items-center justify-between gap-3">
                <div>
                  <div className="font-medium text-[var(--text-primary)]">
                    终端同步显示已解析文本行 (FireWater / Regex KV)
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    开启后，成功提取出波形数值的原始文本行仍会同步输出到终端便于排查日志
                  </div>
                </div>
                <Switch
                  checked={echoParsedLines}
                  onChange={(v) => setTimebaseConfig({ echoParsedLines: v })}
                  ariaLabel="终端同步显示已解析文本行"
                />
              </div>

              <div className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-medium text-[var(--text-primary)]">
                      Custom Struct 自定义二进制帧结构
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      按顺序定义帧头 + 字段类型 + 缩放系数 + 末尾校验 (重连生效)
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={addStructField}
                    className="h-7 inline-flex items-center gap-1 px-2.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>添加字段</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-muted)]">
                      帧头 HEX (空格分隔)
                    </label>
                    <input
                      type="text"
                      value={structSchema.headerHex}
                      onChange={(e) =>
                        setTimebaseConfig({
                          structSchema: { ...structSchema, headerHex: e.target.value },
                        })
                      }
                      className="w-full px-2.5 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] font-terminal text-xs outline-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-muted)]">
                      帧尾校验方式
                    </label>
                    <CustomSelect
                      value={structSchema.checksum}
                      options={CHECKSUM_OPTIONS}
                      onChange={(v) =>
                        setTimebaseConfig({
                          structSchema: { ...structSchema, checksum: v as ChecksumKind },
                        })
                      }
                      className="w-full"
                      menuWidthClass="w-48"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  {structSchema.fields.map((f, idx) => (
                    <div key={idx} className="flex items-center gap-1.5">
                      <span className="w-9 font-num text-[11px] text-[var(--text-muted)]">
                        CH{idx}
                      </span>
                      <input
                        type="text"
                        value={f.name}
                        onChange={(e) => updateField(idx, { name: e.target.value })}
                        className="flex-1 min-w-0 px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs outline-none"
                      />
                      <CustomSelect
                        value={f.dataType}
                        options={FIELD_TYPES}
                        onChange={(v) => updateField(idx, { dataType: v as StructFieldType })}
                        className="w-20"
                        menuWidthClass="w-24"
                      />
                      <CustomSelect
                        value={f.endian}
                        options={ENDIAN_OPTIONS}
                        onChange={(v) => updateField(idx, { endian: v as Endianness })}
                        className="w-16"
                        menuWidthClass="w-20"
                      />
                      <input
                        type="number"
                        step="any"
                        value={f.scale}
                        onChange={(e) =>
                          updateField(idx, { scale: Number(e.target.value) || 1 })
                        }
                        title="缩放系数"
                        className="w-20 px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] font-num text-xs outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => removeStructField(idx)}
                        className="p-1 text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {tab === "timebase" && (
            <div className="space-y-3">
              <div className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-3">
                <div className="font-medium text-[var(--text-primary)]">
                  X 轴时间基准模式
                </div>
                <CustomSelect
                  value={timebaseMode}
                  options={TIMEBASE_OPTIONS}
                  onChange={(v) => setTimebaseConfig({ timebaseMode: v as TimebaseMode })}
                  className="w-full"
                  menuWidthClass="w-80"
                />

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[var(--text-secondary)]">
                    {timebaseMode === "fixed_rate"
                      ? "标称采样率 (Hz)"
                      : "初始参考采样率 (Hz，运行后自动实测)"}
                  </span>
                  <input
                    type="number"
                    min={1}
                    max={20000}
                    value={sampleRateHz}
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      if (Number.isFinite(n) && n >= 1) {
                        setTimebaseConfig({ sampleRateHz: n });
                      }
                    }}
                    className="w-28 px-2.5 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] font-num text-xs outline-none"
                  />
                </div>

                {timebaseMode === "channel" && (
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[var(--text-secondary)]">
                      时间戳来源通道索引 (CH)
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={15}
                      value={timestampChannel}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        const n = raw === "" ? 0 : Number(raw);
                        if (Number.isFinite(n)) {
                          setTimebaseConfig({
                            timestampChannel: Math.max(0, Math.min(15, Math.floor(n))),
                          });
                        }
                      }}
                      className="w-28 px-2.5 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] font-num text-xs outline-none"
                    />
                  </div>
                )}
              </div>

              <div className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5">
                <div className="font-medium text-[var(--text-primary)]">
                  硬件串口帧格式与流控 (重连生效)
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-muted)]">数据位</label>
                    <CustomSelect
                      value={String(dataBits)}
                      options={DATA_BITS_OPTIONS}
                      onChange={(v) => setSerialFraming({ dataBits: Number(v) as SerialDataBits })}
                      className="w-full"
                      menuWidthClass="w-28"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-muted)]">校验位</label>
                    <CustomSelect
                      value={parity}
                      options={PARITY_OPTIONS}
                      onChange={(v) => setSerialFraming({ parity: v as SerialParity })}
                      className="w-full"
                      menuWidthClass="w-32"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-muted)]">停止位</label>
                    <CustomSelect
                      value={String(stopBits)}
                      options={STOP_BITS_OPTIONS}
                      onChange={(v) => setSerialFraming({ stopBits: Number(v) as SerialStopBits })}
                      className="w-full"
                      menuWidthClass="w-28"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-muted)]">流控</label>
                    <CustomSelect
                      value={flowControl}
                      options={FLOW_CONTROL_OPTIONS}
                      onChange={(v) => setSerialFraming({ flowControl: v as SerialFlowControl })}
                      className="w-full"
                      menuWidthClass="w-36"
                      align="right"
                    />
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                <div className="font-medium text-[var(--text-primary)]">
                  无损录包 (.mcap) 存储根目录
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  留空默认写入 <code className="font-terminal">~/SeriaSessions</code>，按日期与时间戳自动建目录并生成 meta.json。
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    value={sessionsDir}
                    onChange={(e) => setTimebaseConfig({ sessionsDir: e.target.value })}
                    placeholder="~/SeriaSessions"
                    className="flex-1 min-w-0 px-2.5 py-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] font-terminal text-xs outline-none focus:border-[var(--border-strong)]"
                  />
                  {isTauriRuntime() && (
                    <button
                      type="button"
                      onClick={() => {
                        void pickDirectoryPath(sessionsDir).then((dir) => {
                          if (dir) setTimebaseConfig({ sessionsDir: dir });
                        });
                      }}
                      className="h-[30px] inline-flex items-center gap-1 px-2.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[11px] font-medium text-[var(--text-primary)] cursor-pointer shrink-0"
                    >
                      <FolderOpen className="w-3.5 h-3.5" />
                      <span>{t(locale, "common.browse")}</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex items-center justify-between">
                <div>
                  <div className="font-medium text-[var(--text-primary)]">
                    USB 硬件指纹热插拔自动重连
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    烧录重启导致 ttyACM0 → ttyACM1 跳变时自动按 VID/PID/SN 恢复连接
                  </div>
                </div>
                <Switch
                  checked={autoReconnect}
                  onChange={(v) => setTimebaseConfig({ autoReconnect: v })}
                />
              </div>

              <div className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                <div className="font-medium text-[var(--text-primary)]">
                  自定义 E-STOP 急停下发指令
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setTimebaseConfig({
                        estopMode: estopMode === "text" ? "hex" : "text",
                      })
                    }
                    className="px-2.5 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] font-num uppercase cursor-pointer"
                  >
                    {estopMode}
                  </button>
                  <input
                    type="text"
                    value={estopPayload}
                    onChange={(e) => setTimebaseConfig({ estopPayload: e.target.value })}
                    className="flex-1 px-2.5 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] font-terminal text-xs outline-none"
                  />
                </div>
              </div>
            </div>
          )}

          {tab === "channels" && (
            <div className="space-y-4">
              <div className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="font-medium text-[var(--text-primary)]">
                    物理通道别名与物理单位 (可选，随录包与 CSV 导出，最多 {MAX_RAW_CHANNELS} 通道)
                  </div>
                  <button
                    type="button"
                    onClick={() => setShowAll64((v) => !v)}
                    className="px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
                  >
                    {showAll64
                      ? t(locale, "settings.collapse16")
                      : t(locale, "settings.expand64")}
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-64 overflow-y-auto pr-0.5">
                  {Array.from(
                    { length: showAll64 ? MAX_RAW_CHANNELS : Math.min(MAX_RAW_CHANNELS, Math.max(channelCount, 16)) },
                    (_, i) => (
                      <div key={i} className="flex items-center gap-1.5">
                        <span className="w-9 font-num text-[11px] text-[var(--text-muted)] shrink-0">
                          CH{i}
                        </span>
                        <input
                          type="text"
                          value={channelAliases[i] ?? ""}
                          onChange={(e) => setChannelAlias(i, e.target.value)}
                          placeholder={`CH${i} 别名`}
                          className="flex-1 min-w-0 px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs outline-none"
                        />
                        <input
                          type="text"
                          value={channelUnits[i] ?? ""}
                          onChange={(e) => setChannelUnit(i, e.target.value)}
                          placeholder="单位"
                          className="w-20 px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] font-num text-xs outline-none"
                        />
                      </div>
                    )
                  )}
                </div>
              </div>

              <div className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-medium text-[var(--text-primary)]">
                      虚拟派生通道 (V0 ~ V{MAX_DERIVED_CHANNELS - 1})
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      免改下位机固件，实时计算差值 A-B、数值微分 dA/dt 或三轴矢量模长
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={addDerived}
                    disabled={derivedChannels.length >= MAX_DERIVED_CHANNELS}
                    className="h-7 inline-flex items-center gap-1 px-2.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] disabled:opacity-40 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>新增派生</span>
                  </button>
                </div>

                {derivedChannels.map((d) => (
                  <div
                    key={d.id}
                    className="flex flex-wrap items-center gap-1.5 p-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)]"
                  >
                    <Switch
                      checked={d.enabled}
                      onChange={(en) => upsertDerivedChannel({ ...d, enabled: en })}
                    />
                    <input
                      type="text"
                      value={d.label}
                      onChange={(e) => upsertDerivedChannel({ ...d, label: e.target.value })}
                      className="w-20 px-2 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-xs outline-none"
                    />
                    <CustomSelect
                      value={d.op}
                      options={DERIVED_OP_OPTIONS}
                      onChange={(v) =>
                        upsertDerivedChannel({
                          ...d,
                          op: v as typeof d.op,
                        })
                      }
                      className="w-40"
                      menuWidthClass="w-44"
                    />
                    <input
                      type="number"
                      min={0}
                      max={MAX_RAW_CHANNELS - 1}
                      value={d.chA}
                      onChange={(e) => upsertDerivedChannel({ ...d, chA: Number(e.target.value) || 0 })}
                      className="w-12 px-1.5 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] font-num text-xs"
                      title="通道 A"
                    />
                    {d.op !== "deriv" && (
                      <input
                        type="number"
                        min={0}
                        max={MAX_RAW_CHANNELS - 1}
                        value={d.chB}
                        onChange={(e) => upsertDerivedChannel({ ...d, chB: Number(e.target.value) || 0 })}
                        className="w-12 px-1.5 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] font-num text-xs"
                        title="通道 B"
                      />
                    )}
                    {d.op === "norm3" && (
                      <input
                        type="number"
                        min={0}
                        max={MAX_RAW_CHANNELS - 1}
                        value={d.chC}
                        onChange={(e) => upsertDerivedChannel({ ...d, chC: Number(e.target.value) || 0 })}
                        className="w-12 px-1.5 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] font-num text-xs"
                        title="通道 C"
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => removeDerivedChannel(d.id)}
                      className="ml-auto p-1 text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === "agent" && (
            <div className="space-y-3">
              {/* Local UDP Mirror */}
              <div className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2.5">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium text-[var(--text-primary)]">
                      Local UDP Mirror (127.0.0.1)
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                      零 SDK 无背压旁路转发，任意 Python / MATLAB / PlotJuggler / 自定义分析端可直接收包。
                    </div>
                  </div>
                  <Switch
                    checked={udpMirrorConfig.enabled}
                    onChange={(v) => void updateUdpMirrorConfig({ enabled: v })}
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-end">
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-muted)]">目标本机端口</label>
                    <input
                      type="number"
                      min={1024}
                      max={65535}
                      value={udpMirrorConfig.targetPort}
                      onChange={(e) => {
                        const p = Math.max(1024, Math.min(65535, Number(e.target.value) || 19000));
                        void updateUdpMirrorConfig({ targetPort: p });
                      }}
                      className="w-full px-2.5 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] font-num text-xs outline-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-muted)]">转发格式</label>
                    <CustomSelect
                      value={udpMirrorConfig.mode}
                      options={MIRROR_MODE_OPTIONS}
                      onChange={(v) => void updateUdpMirrorConfig({ mode: v as UdpMirrorMode })}
                      className="w-full"
                      menuWidthClass="w-60"
                    />
                  </div>
                  <div className="text-[11px] font-num text-[var(--text-muted)] pb-1">
                    {udpMirrorStatus?.running ? (
                      <span>
                        <span className="text-[var(--success)]">● 转发中</span>
                        {" · "}
                        {udpMirrorStatus.forwardedPackets} pkt / {udpMirrorStatus.droppedPackets} drop
                      </span>
                    ) : (
                      <span>未启用</span>
                    )}
                  </div>
                </div>
              </div>

              {/* Local External API & Stream */}
              <div className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex items-center justify-between gap-3">
                <div>
                  <div className="font-medium text-[var(--text-primary)]">
                    Local External API &amp; Stream (127.0.0.1)
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)]">
                    提供 JSON-RPC、/api/v1/status、/api/v1/stream（NDJSON / 二进制 f32）及 MCP stdio 入口，未订阅时热路径零锁开销。
                  </div>
                </div>
                <Switch
                  checked={agentBridgeConfig.enabled}
                  onChange={(v) => void updateAgentBridgeConfig({ enabled: v })}
                />
              </div>

              {agentBridgeStatus?.estopLocked && (
                <div className="p-2.5 rounded-lg border border-[var(--danger)]/45 bg-[var(--danger-soft)] flex items-center gap-2 text-[11px] text-[var(--danger)]">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  <span>
                    已由 E-STOP 触发硬件安全熔断并锁死外部下发；请在下方重新选择策略或复位后解锁。
                  </span>
                </div>
              )}

              <div className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                  <div className="sm:col-span-2 space-y-1">
                    <label className="text-[11px] text-[var(--text-muted)]">
                      硬件下发安全策略
                    </label>
                    <CustomSelect
                      value={agentBridgeConfig.txPolicy}
                      options={AGENT_POLICY_OPTIONS}
                      onChange={(v) =>
                        void updateAgentBridgeConfig({ txPolicy: v as AgentTxPolicy })
                      }
                      className="w-full"
                      menuWidthClass="w-80"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-muted)]">
                      首选端口 (实际:{" "}
                      <span
                        style={{
                          color: agentBridgeStatus?.running
                            ? "var(--success)"
                            : "var(--text-muted)",
                        }}
                      >
                        {agentBridgeStatus?.running ? activeApiPort : "已停止"}
                      </span>
                      {agentBridgeStatus?.portFallback ? " · 已回退" : ""}
                      )
                    </label>
                    <input
                      type="number"
                      min={1024}
                      max={65535}
                      value={agentBridgeConfig.port}
                      onChange={(e) => {
                        const p = Math.max(1024, Math.min(65535, Number(e.target.value) || 17420));
                        void updateAgentBridgeConfig({ port: p });
                      }}
                      className="w-full px-2.5 py-1.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] font-num text-xs outline-none"
                    />
                  </div>
                </div>

                {agentBridgeStatus?.running && activeApiToken && (
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border-subtle)] text-[11px]">
                    <span className="text-[var(--text-muted)] shrink-0">Bearer Token</span>
                    <code className="px-2 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] font-terminal text-[10.5px] text-[var(--text-primary)]">
                      {tokenVisible ? activeApiToken : `${activeApiToken.slice(0, 6)}••••••••••••`}
                    </code>
                    <button
                      type="button"
                      onClick={() => setTokenVisible((v) => !v)}
                      className="p-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-secondary)] cursor-pointer"
                    >
                      {tokenVisible ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => void copyText(activeApiToken)}
                      className="h-6 inline-flex items-center gap-1 px-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[10.5px] cursor-pointer"
                    >
                      {tokenCopied ? <Check className="w-3 h-3 text-[var(--success)]" /> : <Copy className="w-3 h-3" />}
                      <span>{tokenCopied ? "已复制" : "复制 Token"}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void copyText(String(activeApiPort))}
                      className="h-6 inline-flex items-center gap-1 px-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[10.5px] cursor-pointer"
                    >
                      <span>复制端口</span>
                    </button>
                    {agentBridgeStatus.discoveryPath && (
                      <span
                        title={agentBridgeStatus.discoveryPath}
                        className="text-[10px] font-terminal text-[var(--text-muted)] truncate max-w-[260px]"
                      >
                        {agentBridgeStatus.discoveryPath}
                      </span>
                    )}
                  </div>
                )}

                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-muted)]">
                      单步最大变动比例 (% 量程)
                    </label>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      value={Math.round(agentBridgeConfig.maxStepRatio * 100)}
                      onChange={(e) => {
                        const pct = Math.max(1, Math.min(100, Number(e.target.value) || 25));
                        void updateAgentBridgeConfig({ maxStepRatio: pct / 100 });
                      }}
                      className="w-full px-2.5 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] font-num text-xs outline-none"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-[var(--text-muted)]">
                      最小发送冷却 (ms)
                    </label>
                    <input
                      type="number"
                      min={50}
                      max={10000}
                      value={agentBridgeConfig.minCooldownMs}
                      onChange={(e) => {
                        const ms = Math.max(50, Math.min(10000, Number(e.target.value) || 300));
                        void updateAgentBridgeConfig({ minCooldownMs: ms });
                      }}
                      className="w-full px-2.5 py-1 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] font-num text-xs outline-none"
                    />
                  </div>
                </div>
              </div>

              <div className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] p-0.5 text-[10.5px]">
                    {ANALYSIS_SNIPPET_TABS.map((st) => (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => setAnalysisLang(st.id)}
                        className="px-2 py-0.5 rounded font-medium cursor-pointer"
                        style={{
                          backgroundColor:
                            analysisLang === st.id ? "var(--bg-elevated)" : "transparent",
                          color:
                            analysisLang === st.id
                              ? "var(--text-primary)"
                              : "var(--text-muted)",
                        }}
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => void copyMcpSnippet()}
                    className="h-6 inline-flex items-center gap-1 px-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[11px] cursor-pointer"
                  >
                    {mcpCopied ? (
                      <>
                        <Check className="w-3 h-3 text-[var(--success)]" />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" />
                        <span>复制代码</span>
                      </>
                    )}
                  </button>
                </div>
                <pre className="p-2.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] font-terminal text-[10.5px] leading-4 text-[var(--text-secondary)] overflow-x-auto select-all max-h-48">
                  {analysisSnippet}
                </pre>
                <div className="text-[10.5px] text-[var(--text-muted)]">
                  可配合任意支持 HTTP Stream、UDP 或 MCP stdio 的外部数据分析工作站、脚本或调试客户端使用。
                </div>
              </div>
            </div>
          )}

          {tab === "profile" && (
            <div className="space-y-3">
              <div className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] flex items-center justify-between">
                <div className="font-medium text-[var(--text-primary)]">
                  {t(locale, "settings.language")}
                </div>
                <div className="inline-flex rounded-md border border-[var(--border-subtle)] bg-[var(--bg-card)] p-0.5 text-[11px] font-medium">
                  <button
                    type="button"
                    onClick={() => setLocale("zh-CN")}
                    className="px-2.5 py-1 rounded cursor-pointer"
                    style={{
                      backgroundColor: locale === "zh-CN" ? "var(--bg-elevated)" : "transparent",
                      color: locale === "zh-CN" ? "var(--text-primary)" : "var(--text-muted)",
                    }}
                  >
                    简体中文
                  </button>
                  <button
                    type="button"
                    onClick={() => setLocale("en-US")}
                    className="px-2.5 py-1 rounded cursor-pointer"
                    style={{
                      backgroundColor: locale === "en-US" ? "var(--bg-elevated)" : "transparent",
                      color: locale === "en-US" ? "var(--text-primary)" : "var(--text-muted)",
                    }}
                  >
                    English
                  </button>
                </div>
              </div>

              <div className="p-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] space-y-3">
                <div className="font-medium text-[var(--text-primary)]">
                  工程配置文件 (.seria.json)
                </div>
                <div className="text-[11px] text-[var(--text-muted)]">
                  {t(locale, "settings.portableNote")}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleExportProfile()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium cursor-pointer"
                    style={{
                      backgroundColor: "var(--primary)",
                      color: "var(--primary-fg)",
                    }}
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>导出 .seria.json</span>
                  </button>

                  <label className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-xs font-medium cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <span>导入配置</span>
                    <input
                      type="file"
                      accept=".json,.seria.json"
                      onChange={handleImportFile}
                      className="hidden"
                    />
                  </label>
                </div>
                {importMsg && (
                  <div className="text-[11px] text-[var(--success)]">{importMsg}</div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
