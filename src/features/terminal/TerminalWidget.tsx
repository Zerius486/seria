import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownToLine, CornerDownLeft, Download, Search, Trash2 } from "lucide-react";
import { CustomSelect, type SelectOption } from "../../components/ui/CustomSelect";
import { telemetryBus } from "../../lib/telemetryBus";
import { useAppStore } from "../../stores/useAppStore";
import type { ChecksumKind } from "../../types/telemetry";

type ViewMode = "text" | "hex";

const TX_CHECKSUM_OPTIONS: SelectOption[] = [
  { value: "none", label: "No CRC" },
  { value: "crc16_modbus", label: "+CRC16" },
  { value: "sum8", label: "+SUM8" },
  { value: "xor8", label: "+XOR8" },
];

const ANSI_COLORS_DARK: Record<number, string> = {
  31: "#ef4444",
  32: "#22c55e",
  33: "#eab308",
  34: "#3b82f6",
  35: "#c084fc",
  36: "#38bdf8",
  91: "#f87171",
  92: "#4ade80",
  93: "#facc15",
  96: "#67e8f9",
};

const ANSI_COLORS_LIGHT: Record<number, string> = {
  31: "#b91c1c",
  32: "#15803d",
  33: "#a16207",
  34: "#1d4ed8",
  35: "#7e22ce",
  36: "#0e7490",
  91: "#dc2626",
  92: "#16a34a",
  93: "#ca8a04",
  96: "#0891b2",
};

function renderAnsiLine(text: string, theme: "dark" | "light") {
  if (!text.includes("\x1b[")) return text;
  const palette = theme === "light" ? ANSI_COLORS_LIGHT : ANSI_COLORS_DARK;
  const parts = text.split(/(\x1b\[[0-9;]*m)/g);
  let curColor: string | undefined;
  return parts.map((part, idx) => {
    const match = part.match(/^\x1b\[([0-9;]*)m$/);
    if (match) {
      const code = Number(match[1].split(";").pop() || 0);
      curColor = code === 0 ? undefined : palette[code];
      return null;
    }
    return (
      <span key={idx} style={curColor ? { color: curColor } : undefined}>
        {part}
      </span>
    );
  });
}

const MAX_VISIBLE_HEX_ROWS = 512;

function formatHexRows(bytes: number[], baseOffset = 0): { offset: string; hex: string; ascii: string }[] {
  const rows: { offset: string; hex: string; ascii: string }[] = [];
  for (let i = 0; i < bytes.length; i += 16) {
    const chunk = bytes.slice(i, i + 16);
    const offset = (baseOffset + i).toString(16).padStart(8, "0").toUpperCase();
    const hex = chunk
      .map((b) => b.toString(16).padStart(2, "0").toUpperCase())
      .join(" ")
      .padEnd(47, " ");
    const ascii = chunk
      .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : "."))
      .join("");
    rows.push({ offset, hex, ascii });
  }
  return rows;
}

export function TerminalWidget() {
  const theme = useAppStore((s) => s.theme);
  const logs = useAppStore((s) => s.logs);
  const clearLogs = useAppStore((s) => s.clearLogs);
  const dispatchPayload = useAppStore((s) => s.dispatchPayload);
  const setHexCaptureEnabled = useAppStore((s) => s.setHexCaptureEnabled);
  const saveExport = useAppStore((s) => s.saveExport);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [viewMode, setViewMode] = useState<ViewMode>("text");
  const [filterText, setFilterText] = useState("");
  const [hexTick, setHexTick] = useState(0);

  const [input, setInput] = useState("");
  const [txMode, setTxMode] = useState<"text" | "hex">("text");
  const [lineEnding, setLineEnding] = useState<"lf" | "crlf" | "none">("lf");
  const [checksum, setChecksum] = useState<ChecksumKind>("none");
  const [history, setHistory] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState(-1);

  useEffect(() => {
    void setHexCaptureEnabled(viewMode === "hex");
  }, [viewMode, setHexCaptureEnabled]);

  useEffect(() => {
    return () => {
      void setHexCaptureEnabled(false);
    };
  }, [setHexCaptureEnabled]);

  useEffect(() => {
    if (viewMode !== "hex") return;
    return telemetryBus.subscribeHex(() => setHexTick((t) => t + 1));
  }, [viewMode]);

  const filteredLogs = useMemo(() => {
    const q = filterText.trim();
    if (!q) return logs;
    try {
      const re = new RegExp(q, "i");
      return logs.filter((l) => re.test(l.message) || re.test(l.level));
    } catch {
      const lower = q.toLowerCase();
      return logs.filter((l) => l.message.toLowerCase().includes(lower));
    }
  }, [logs, filterText]);

  const hexView = useMemo(() => {
    void hexTick;
    const raw = telemetryBus.getRawHex();
    const maxVisibleBytes = MAX_VISIBLE_HEX_ROWS * 16;
    const startIdx = Math.max(0, raw.length - maxVisibleBytes);
    const alignedStart = Math.floor(startIdx / 16) * 16;
    return {
      totalBytes: raw.length,
      truncated: alignedStart > 0,
      rows: formatHexRows(raw.slice(alignedStart), alignedStart),
    };
  }, [hexTick]);
  const hexRows = hexView.rows;

  useEffect(() => {
    if (!autoScroll || !scrollContainerRef.current) return;
    scrollContainerRef.current.scrollTop = scrollContainerRef.current.scrollHeight;
  }, [filteredLogs, hexRows, viewMode, autoScroll]);

  const handleContainerScroll = () => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setAutoScroll(distFromBottom <= 24);
  };

  const handleExportTerminal = async () => {
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    if (viewMode === "hex") {
      const fullRows = formatHexRows(telemetryBus.getRawHex());
      const content = fullRows.map((r) => `${r.offset}  ${r.hex}  ${r.ascii}`).join("\n");
      await saveExport(`seria_hex_${ts}.txt`, content + "\n");
    } else {
      const content = filteredLogs
        .map((l) => `[${l.ts}] [${l.level}] ${l.message}`)
        .join("\n");
      await saveExport(`seria_log_${ts}.txt`, content + "\n");
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed) return;
    setHistory((prev) => [trimmed, ...prev.slice(0, 40)]);
    setHistIdx(-1);
    await dispatchPayload(trimmed, txMode, txMode === "hex" ? "none" : lineEnding, checksum);
    setInput("");
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowUp" && history.length > 0) {
      e.preventDefault();
      const nextIdx = Math.min(history.length - 1, histIdx + 1);
      setHistIdx(nextIdx);
      setInput(history[nextIdx] ?? "");
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (histIdx <= 0) {
        setHistIdx(-1);
        setInput("");
      } else {
        const nextIdx = histIdx - 1;
        setHistIdx(nextIdx);
        setInput(history[nextIdx] ?? "");
      }
    }
  };

  return (
    <div className="flex flex-col h-full min-h-0 gap-1.5">
      <div className="flex items-center justify-between gap-2 shrink-0">
        <div className="inline-flex rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-[10px] font-num">
          {(["text", "hex"] as const).map((m) => (
            <button
              key={m}
              type="button"
              onClick={() => setViewMode(m)}
              className="px-2 py-0.2 rounded uppercase cursor-pointer transition"
              style={{
                backgroundColor: viewMode === m ? "var(--bg-elevated)" : "transparent",
                color: viewMode === m ? "var(--text-primary)" : "var(--text-muted)",
              }}
            >
              {m === "text" ? "Text / ANSI" : "HEX Dump"}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 flex-1 justify-end min-w-0">
          {viewMode === "text" && (
            <div className="flex items-center gap-1 px-2 h-6 rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] max-w-[180px] flex-1">
              <Search className="w-3 h-3 text-[var(--text-muted)] shrink-0" />
              <input
                type="text"
                value={filterText}
                onChange={(e) => setFilterText(e.target.value)}
                placeholder="正则过滤..."
                className="w-full bg-transparent text-[11px] font-terminal outline-none text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
              />
            </div>
          )}

          <button
            type="button"
            onClick={() => {
              const next = !autoScroll;
              setAutoScroll(next);
              if (next && scrollContainerRef.current) {
                scrollContainerRef.current.scrollTop =
                  scrollContainerRef.current.scrollHeight;
              }
            }}
            title={autoScroll ? "自动滚底已开启" : "点击恢复自动滚底"}
            className="h-6 inline-flex items-center gap-1 px-1.5 rounded border text-[10px] font-num cursor-pointer transition"
            style={{
              borderColor: autoScroll
                ? "var(--border-strong)"
                : "var(--border-subtle)",
              backgroundColor: autoScroll
                ? "var(--bg-elevated)"
                : "var(--bg-canvas)",
              color: autoScroll ? "var(--text-primary)" : "var(--text-muted)",
            }}
          >
            <ArrowDownToLine className="w-3 h-3" />
            <span>Auto</span>
          </button>

          <button
            type="button"
            onClick={() => void handleExportTerminal()}
            title="导出当前终端内容"
            className="h-6 w-6 flex items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
          >
            <Download className="w-3 h-3" />
          </button>

          <button
            type="button"
            onClick={() => {
              if (viewMode === "hex") telemetryBus.clearRawHex();
              else clearLogs();
            }}
            title="清空显示"
            className="h-6 w-6 flex items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
          >
            <Trash2 className="w-3 h-3" />
          </button>
        </div>
      </div>

      <div
        ref={scrollContainerRef}
        onScroll={handleContainerScroll}
        className="flex-1 min-h-0 overflow-y-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 font-terminal text-[11px] leading-[18px]"
      >
        {viewMode === "text" ? (
          <div className="space-y-1">
            {filteredLogs.map((entry) => {
              const isErr = entry.level === "ERR";
              const isOk = entry.level === "OK";
              const fg = isErr
                ? "var(--danger)"
                : isOk
                ? "var(--success)"
                : "var(--accent)";
              const bg = isErr
                ? "var(--danger-soft)"
                : isOk
                ? "var(--success-soft)"
                : "var(--accent-soft)";

              return (
                <div key={entry.id} className="flex items-baseline gap-2 break-all">
                  <span className="text-[var(--text-muted)] shrink-0">
                    {entry.ts}
                  </span>
                  <span
                    className="px-1.5 py-0.2 rounded text-[10px] font-medium shrink-0"
                    style={{ color: fg, backgroundColor: bg }}
                  >
                    {entry.level}
                  </span>
                  <span className="text-[var(--text-primary)]">
                    {renderAnsiLine(entry.message, theme)}
                  </span>
                </div>
              );
            })}
          </div>
        ) : hexRows.length === 0 ? (
          <div className="h-full flex items-center justify-center text-[var(--text-muted)]">
            等待原始字节流 (已自动开启 HEX 捕获)...
          </div>
        ) : (
          <div className="space-y-0.5 whitespace-pre">
            {hexView.truncated && (
              <div className="text-[10px] text-[var(--text-muted)] pb-1 border-b border-[var(--border-subtle)] mb-1">
                仅渲染末尾 {MAX_VISIBLE_HEX_ROWS * 16} B（缓冲共 {hexView.totalBytes} B，导出包含全部）
              </div>
            )}
            {hexRows.map((r) => (
              <div key={r.offset} className="flex gap-3">
                <span className="text-[var(--text-muted)]">{r.offset}</span>
                <span className="text-[var(--text-primary)]">{r.hex}</span>
                <span className="text-[var(--text-secondary)]">{r.ascii}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      <form onSubmit={(e) => void submit(e)} className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={() => setTxMode((m) => (m === "text" ? "hex" : "text"))}
          className="h-7 px-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[10px] font-num uppercase text-[var(--text-secondary)] cursor-pointer shrink-0"
        >
          {txMode}
        </button>

        {txMode === "text" && (
          <button
            type="button"
            onClick={() =>
              setLineEnding((le) => (le === "lf" ? "crlf" : le === "crlf" ? "none" : "lf"))
            }
            title="行尾结束符"
            className="h-7 px-1.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[10px] font-num text-[var(--text-muted)] cursor-pointer shrink-0"
          >
            {lineEnding === "lf" ? "\\n" : lineEnding === "crlf" ? "\\r\\n" : "None"}
          </button>
        )}

        <div className="flex-1 min-w-0 flex items-center gap-1.5 h-7 px-2 rounded-md border border-[var(--border-subtle)] focus-within:border-[var(--border-strong)] bg-[var(--bg-canvas)]">
          <span className="font-terminal text-xs text-[var(--text-muted)] select-none">
            &gt;
          </span>
          <input
            type="text"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={txMode === "hex" ? "AA 55 01 02..." : "指令 (↑/↓ 历史)..."}
            className="flex-1 min-w-0 bg-transparent text-xs font-terminal text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
          />
        </div>

        <CustomSelect
          value={checksum}
          options={TX_CHECKSUM_OPTIONS}
          onChange={(v) => setChecksum(v as ChecksumKind)}
          className="w-[78px] shrink-0"
          menuWidthClass="w-32"
          align="right"
        />

        <button
          type="submit"
          className="h-7 inline-flex items-center gap-1 px-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[11px] font-num text-[var(--text-primary)] cursor-pointer shrink-0"
        >
          <CornerDownLeft className="w-3 h-3" />
        </button>
      </form>
    </div>
  );
}
