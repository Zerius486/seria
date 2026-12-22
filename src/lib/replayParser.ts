import type { ReplayDataset } from "../types/telemetry";

const MAX_RAW_CHANNELS = 64;
const DEFAULT_MAX_FRAMES = 262_144;

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur.trim());
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseNameAndUnit(raw: string): [string, string] {
  const trimmed = raw.trim();
  const open = trimmed.lastIndexOf("(");
  const close = trimmed.lastIndexOf(")");
  if (open >= 0 && close > open && close + 1 === trimmed.length) {
    const name = trimmed.slice(0, open).trim();
    const unit = trimmed.slice(open + 1, close).trim();
    if (name) return [name, unit];
  }
  return [trimmed, ""];
}

export function parseCsvReplayText(
  text: string,
  sourcePath: string,
  maxFrames = DEFAULT_MAX_FRAMES
): ReplayDataset {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) {
    throw new Error("CSV 文件为空");
  }

  const firstCols = splitCsvLine(lines[0]);
  const hasHeader = firstCols.some((c) => c === "" || !Number.isFinite(Number(c)));

  let timeCol: number | null = null;
  let timeScaleMs = 1000.0;
  let channelNames: string[] = [];
  let channelUnits: string[] = [];
  let startLine = 0;

  if (hasHeader) {
    const lower0 = (firstCols[0] ?? "").toLowerCase();
    const isTime =
      lower0.includes("time") ||
      lower0 === "t" ||
      lower0 === "t_s" ||
      lower0 === "t_ms" ||
      lower0.endsWith("_ms") ||
      lower0.endsWith("_s");
    if (isTime) {
      timeCol = 0;
      timeScaleMs = lower0.includes("ms") && !lower0.includes("time_s") ? 1.0 : 1000.0;
    }
    const startCol = isTime ? 1 : 0;
    for (let i = startCol; i < firstCols.length && channelNames.length < MAX_RAW_CHANNELS; i++) {
      const [n, u] = parseNameAndUnit(firstCols[i]);
      channelNames.push(n || `CH${channelNames.length}`);
      channelUnits.push(u);
    }
    startLine = 1;
  }

  const rawRows: { tMs: number; vals: number[] }[] = [];
  let maxCh = channelNames.length;

  for (let li = startLine; li < lines.length; li++) {
    const cols = splitCsvLine(lines[li]);
    if (cols.length === 0) continue;
    const rowIdx = li - startLine;
    let tMs = rowIdx;
    if (timeCol !== null) {
      const parsedT = Number(cols[timeCol]);
      tMs = Number.isFinite(parsedT) ? parsedT * timeScaleMs : rowIdx;
    }
    const startCol = timeCol !== null ? 1 : 0;
    const count = Math.min(MAX_RAW_CHANNELS, Math.max(0, cols.length - startCol));
    if (count === 0) continue;
    const vals = new Array<number>(count);
    for (let c = 0; c < count; c++) {
      const v = Number(cols[startCol + c]);
      vals[c] = Number.isFinite(v) ? v : 0;
    }
    if (count > maxCh) maxCh = count;
    rawRows.push({ tMs, vals });
  }

  if (rawRows.length === 0) {
    throw new Error("CSV 文件未包含有效数值行");
  }

  const totalFrames = rawRows.length;
  const chCount = Math.max(1, Math.min(MAX_RAW_CHANNELS, maxCh));
  const t0 = rawRows[0].tMs;

  const cap = Math.max(2, maxFrames);
  const downsampled = totalFrames > cap;
  const sampleCount = downsampled ? cap : totalFrames;
  const timestampsMs = new Array<number>(sampleCount);
  const channels: number[][] = Array.from({ length: chCount }, () => new Array<number>(sampleCount));

  for (let i = 0; i < sampleCount; i++) {
    const idx = downsampled
      ? Math.min(totalFrames - 1, Math.round((i / (cap - 1)) * (totalFrames - 1)))
      : i;
    const row = rawRows[idx];
    timestampsMs[i] = Math.max(0, row.tMs - t0);
    for (let c = 0; c < chCount; c++) {
      channels[c][i] = row.vals[c] ?? 0;
    }
  }

  while (channelNames.length < chCount) {
    channelNames.push(`CH${channelNames.length}`);
    channelUnits.push("");
  }
  channelNames = channelNames.slice(0, chCount);
  channelUnits = channelUnits.slice(0, chCount);

  return {
    sourcePath,
    format: "csv",
    channelCount: chCount,
    channelNames,
    channelUnits,
    timestampsMs,
    channels,
    markers: [],
    totalFrames,
    downsampled,
    durationMs: timestampsMs[timestampsMs.length - 1] ?? 0,
  };
}
