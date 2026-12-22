import type uPlot from "uplot";
import type { DerivedChannelDef, FftFrame } from "../types/telemetry";

export const MAX_RAW_CHANNELS = 64;
export const MAX_DERIVED_CHANNELS = 8;
export const TOTAL_CHANNELS = MAX_RAW_CHANNELS + MAX_DERIVED_CHANNELS;
export const RING_CAPACITY = 262144;
const HEX_RING_CAPACITY = 65536;

export function getChannelColorVar(idx: number): string {
  return `--ch-${idx % 16}`;
}

export function getChannelLabel(
  idx: number,
  aliases?: Record<number, string>,
  derivedDefs?: DerivedChannelDef[]
): string {
  if (idx >= MAX_RAW_CHANNELS) {
    const dIdx = idx - MAX_RAW_CHANNELS;
    const def = derivedDefs?.find((d) => d.id === dIdx);
    return def?.label.trim() || `V${dIdx}`;
  }
  const custom = aliases?.[idx]?.trim();
  return custom ? custom : `CH${idx}`;
}

export interface WindowSlice {
  data: uPlot.AlignedData;
  yMin: number;
  yMax: number;
  hasSamples: boolean;
  isRawSamples: boolean;
  anchorLatestSec: number;
  oldestOffsetSec: number;
}

export interface ChannelRangeStats {
  chIdx: number;
  yA: number;
  yB: number;
  dy: number;
  min: number;
  max: number;
  mean: number;
  rms: number;
  vpp: number;
  count: number;
}

class TelemetryBus {
  private timestamps = new Float64Array(RING_CAPACITY);
  private channels: (Float64Array | null)[] = Array.from(
    { length: TOTAL_CHANNELS },
    () => null
  );
  private head = 0;
  private count = 0;
  private sampleSeq = 0;
  private lastRawForDeriv = new Float64Array(MAX_RAW_CHANNELS);
  private lastTsSec = 0;
  private hasPrevDeriv = false;

  private ensureChannel(idx: number): Float64Array {
    let arr = this.channels[idx];
    if (!arr) {
      arr = new Float64Array(RING_CAPACITY);
      this.channels[idx] = arr;
    }
    return arr;
  }

  private listeners = new Set<() => void>();
  private fftListeners = new Set<(frame: FftFrame | null) => void>();
  private hexListeners = new Set<() => void>();
  private rafScheduled = false;

  private hexBuffer: number[] = [];
  public fftFrame: FftFrame | null = null;
  public derivedDefs: DerivedChannelDef[] = [];

  private fpsFrames = 0;
  private fpsWindowStart = 0;
  public currentFps = 0;
  public detectedChannels = 6;
  public paused = false;
  public pausedAnchorSec: number | null = null;

  clear() {
    this.head = 0;
    this.count = 0;
    this.sampleSeq = 0;
    this.hasPrevDeriv = false;
    this.pausedAnchorSec = null;
    this.hexBuffer = [];
    this.fftFrame = null;
    this.fpsFrames = 0;
    this.fpsWindowStart = 0;
    this.currentFps = 0;
    this.scheduleNotify();
    this.notifyFft();
    this.notifyHex();
  }

  setPaused(paused: boolean) {
    if (this.paused === paused) return;
    this.paused = paused;
    if (paused) {
      this.pausedAnchorSec = this.count > 0 ? this.getLatestTimestampSec() : null;
    } else {
      this.pausedAnchorSec = null;
      this.scheduleNotify();
    }
  }

  setDerivedDefs(defs: DerivedChannelDef[]) {
    this.derivedDefs = defs;
  }

  pushBatch(
    timestampsMs: number[],
    incomingChannels: number[][],
    channelCount: number,
    incomingDerived?: number[][]
  ) {
    if (timestampsMs.length === 0) return;
    if (channelCount > 0 && channelCount <= MAX_RAW_CHANNELS) {
      this.detectedChannels = channelCount;
    }

    const useBackendDerived =
      Array.isArray(incomingDerived) &&
      incomingDerived.length === MAX_DERIVED_CHANNELS &&
      incomingDerived.every((arr) => arr.length >= timestampsMs.length);

    const len = timestampsMs.length;
    const rawLimit = Math.min(
      MAX_RAW_CHANNELS,
      Math.max(channelCount, incomingChannels.length)
    );
    const activeRaw: number[] = [];
    for (let c = 0; c < rawLimit; c++) {
      if (incomingChannels[c] && incomingChannels[c].length > 0) {
        this.ensureChannel(c);
        activeRaw.push(c);
      }
    }
    const activeDerivedIds: number[] = [];
    if (useBackendDerived) {
      for (let d = 0; d < MAX_DERIVED_CHANNELS; d++) {
        if (incomingDerived![d] && incomingDerived![d].length > 0) {
          this.ensureChannel(MAX_RAW_CHANNELS + d);
          activeDerivedIds.push(d);
        }
      }
    } else {
      for (const def of this.derivedDefs) {
        if (def.enabled && def.id >= 0 && def.id < MAX_DERIVED_CHANNELS) {
          this.ensureChannel(MAX_RAW_CHANNELS + def.id);
          activeDerivedIds.push(def.id);
        }
      }
    }

    for (let i = 0; i < len; i++) {
      const slot = this.head;
      const tsSec = timestampsMs[i] / 1000.0;
      const dt = this.hasPrevDeriv ? Math.max(1e-4, tsSec - this.lastTsSec) : 0.001;
      this.timestamps[slot] = tsSec;

      for (const c of activeRaw) {
        this.channels[c]![slot] = incomingChannels[c]?.[i] ?? 0;
      }

      // Prefer backend-evaluated derived channels V0..V7 -> slots 64..71 so frontend matches FFT/metrics.
      for (const d of activeDerivedIds) {
        let val = 0;
        if (useBackendDerived) {
          val = incomingDerived![d]?.[i] ?? 0;
        } else {
          const def = this.derivedDefs.find((x) => x.id === d);
          if (def && def.enabled) {
            const a = this.channels[def.chA]?.[slot] ?? 0;
            const b = this.channels[def.chB]?.[slot] ?? 0;
            const c = this.channels[def.chC]?.[slot] ?? 0;
            if (def.op === "diff") {
              val = a - b;
            } else if (def.op === "deriv") {
              const prevA = this.hasPrevDeriv
                ? this.lastRawForDeriv[def.chA] ?? a
                : a;
              val = (a - prevA) / dt;
            } else if (def.op === "norm3") {
              val = Math.hypot(a, b, c);
            }
          }
        }
        this.channels[MAX_RAW_CHANNELS + d]![slot] = Number.isFinite(val) ? val : 0;
      }

      for (const c of activeRaw) {
        this.lastRawForDeriv[c] = this.channels[c]![slot];
      }
      this.lastTsSec = tsSec;
      this.hasPrevDeriv = true;

      this.head = (slot + 1) % RING_CAPACITY;
      if (this.count < RING_CAPACITY) {
        this.count += 1;
      }
      this.sampleSeq += 1;
    }

    if (!this.paused) {
      this.scheduleNotify();
    }
  }

  loadReplaySlice(
    timestampsMs: number[],
    incomingChannels: number[][],
    channelCount: number,
    upToExclusive: number
  ) {
    const end = Math.max(0, Math.min(timestampsMs.length, upToExclusive));
    this.head = 0;
    this.count = 0;
    this.sampleSeq = 0;
    this.hasPrevDeriv = false;
    this.pausedAnchorSec = null;
    if (channelCount > 0 && channelCount <= MAX_RAW_CHANNELS) {
      this.detectedChannels = channelCount;
    }
    const chLimit = Math.min(MAX_RAW_CHANNELS, Math.max(channelCount, incomingChannels.length));
    for (let c = 0; c < chLimit; c++) {
      if (incomingChannels[c]?.length) {
        this.ensureChannel(c);
      }
    }
    const start = Math.max(0, end - RING_CAPACITY);
    for (let i = start; i < end; i++) {
      const slot = this.head;
      const tsSec = timestampsMs[i] / 1000.0;
      const dt = this.hasPrevDeriv ? Math.max(1e-4, tsSec - this.lastTsSec) : 0.001;
      this.timestamps[slot] = tsSec;
      for (let c = 0; c < chLimit; c++) {
        const dst = this.channels[c];
        if (dst) dst[slot] = incomingChannels[c]?.[i] ?? 0;
      }
      for (const def of this.derivedDefs) {
        if (!def.enabled || def.id < 0 || def.id >= MAX_DERIVED_CHANNELS) continue;
        const dst = this.ensureChannel(MAX_RAW_CHANNELS + def.id);
        const a = this.channels[def.chA]?.[slot] ?? 0;
        const b = this.channels[def.chB]?.[slot] ?? 0;
        const c = this.channels[def.chC]?.[slot] ?? 0;
        let val = 0;
        if (def.op === "diff") val = a - b;
        else if (def.op === "deriv") {
          const prevA = this.hasPrevDeriv ? this.lastRawForDeriv[def.chA] ?? a : a;
          val = (a - prevA) / dt;
        } else if (def.op === "norm3") {
          val = Math.hypot(a, b, c);
        }
        dst[slot] = Number.isFinite(val) ? val : 0;
      }
      for (let c = 0; c < chLimit; c++) {
        this.lastRawForDeriv[c] = this.channels[c]?.[slot] ?? 0;
      }
      this.lastTsSec = tsSec;
      this.hasPrevDeriv = true;
      this.head = (slot + 1) % RING_CAPACITY;
      if (this.count < RING_CAPACITY) this.count += 1;
      this.sampleSeq += 1;
    }
    this.scheduleNotify();
  }

  pushFft(frame: FftFrame) {
    if (this.paused) return;
    this.fftFrame = frame;
    this.notifyFft();
  }

  pushRawHex(bytes: number[]) {
    if (this.paused || bytes.length === 0) return;
    for (let i = 0; i < bytes.length; i++) {
      this.hexBuffer.push(bytes[i]);
    }
    if (this.hexBuffer.length > HEX_RING_CAPACITY) {
      this.hexBuffer.splice(0, this.hexBuffer.length - HEX_RING_CAPACITY);
    }
    this.notifyHex();
  }

  getRawHex(): number[] {
    return this.hexBuffer;
  }

  clearRawHex() {
    this.hexBuffer = [];
    this.notifyHex();
  }

  hasData(): boolean {
    return this.count > 0;
  }

  getLatestValues(): number[] {
    if (this.count === 0) return new Array(TOTAL_CHANNELS).fill(0);
    const lastSlot = (this.head - 1 + RING_CAPACITY) % RING_CAPACITY;
    return this.channels.map((ch) => (ch ? ch[lastSlot] : 0));
  }

  getRecentPairs(
    xCh: number,
    yCh: number,
    maxPoints: number,
    endSec?: number
  ): { xs: Float64Array; ys: Float64Array; count: number } {
    if (this.count === 0 || maxPoints <= 0) {
      return { xs: new Float64Array(0), ys: new Float64Array(0), count: 0 };
    }
    const xArr = this.channels[xCh];
    const yArr = this.channels[yCh];
    if (!xArr && !yArr) {
      return { xs: new Float64Array(0), ys: new Float64Array(0), count: 0 };
    }
    const oldestOffset = (this.head - this.count + RING_CAPACITY) % RING_CAPACITY;
    const endLogical =
      endSec !== undefined
        ? this.upperBoundLogical(endSec)
        : this.count - 1;
    const avail = Math.max(0, endLogical + 1);
    const take = Math.min(avail, maxPoints);
    const startLogical = endLogical - take + 1;
    const xs = new Float64Array(take);
    const ys = new Float64Array(take);
    for (let i = 0; i < take; i++) {
      const slot = (oldestOffset + startLogical + i) % RING_CAPACITY;
      xs[i] = xArr ? xArr[slot] : 0;
      ys[i] = yArr ? yArr[slot] : 0;
    }
    return { xs, ys, count: take };
  }

  getRecentChannelSeries(
    chIdx: number,
    windowSec: number,
    maxPoints: number
  ): { values: number[]; min: number; max: number; latest: number } {
    if (this.count === 0 || maxPoints <= 0) {
      return { values: [], min: 0, max: 0, latest: 0 };
    }
    const arr = this.channels[chIdx];
    const oldestOffset = (this.head - this.count + RING_CAPACITY) % RING_CAPACITY;
    const latestSlot = (this.head - 1 + RING_CAPACITY) % RING_CAPACITY;
    const latestTs = this.timestamps[latestSlot];
    const latest = arr ? arr[latestSlot] : 0;
    if (!arr) {
      return { values: [0, 0], min: 0, max: 0, latest: 0 };
    }
    const startLogical = this.lowerBoundLogical(latestTs - Math.max(0.05, windowSec));
    const total = Math.max(1, this.count - startLogical);
    let min = Infinity;
    let max = -Infinity;
    const out: number[] = [];
    const step = total > maxPoints ? total / maxPoints : 1;
    const nOut = total > maxPoints ? maxPoints : total;
    for (let i = 0; i < nOut; i++) {
      const logical = startLogical + Math.min(total - 1, Math.floor(i * step));
      const v = arr[(oldestOffset + logical) % RING_CAPACITY];
      out.push(v);
      if (v < min) min = v;
      if (v > max) max = v;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      min = latest;
      max = latest;
    }
    return { values: out, min, max, latest };
  }

  getLatestTimestampSec(): number {
    if (this.count === 0) return 0;
    const lastSlot = (this.head - 1 + RING_CAPACITY) % RING_CAPACITY;
    return this.timestamps[lastSlot];
  }

  getOldestTimestampSec(): number {
    if (this.count === 0) return 0;
    const oldestSlot = (this.head - this.count + RING_CAPACITY) % RING_CAPACITY;
    return this.timestamps[oldestSlot];
  }

  getHistorySpanSec(): number {
    if (this.count < 2) return 0;
    return Math.max(0, this.getLatestTimestampSec() - this.getOldestTimestampSec());
  }

  private lowerBoundLogical(targetSec: number): number {
    const oldestOffset = (this.head - this.count + RING_CAPACITY) % RING_CAPACITY;
    let lo = 0;
    let hi = this.count - 1;
    let ans = this.count - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const slot = (oldestOffset + mid) % RING_CAPACITY;
      if (this.timestamps[slot] >= targetSec) {
        ans = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    return ans;
  }

  private upperBoundLogical(targetSec: number): number {
    const oldestOffset = (this.head - this.count + RING_CAPACITY) % RING_CAPACITY;
    let lo = 0;
    let hi = this.count - 1;
    let ans = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const slot = (oldestOffset + mid) % RING_CAPACITY;
      if (this.timestamps[slot] <= targetSec) {
        ans = mid;
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }
    return ans;
  }

  computeRangeStats(
    channelIndices: number[],
    tASec: number,
    tBSec: number
  ): ChannelRangeStats[] {
    if (this.count === 0 || channelIndices.length === 0) return [];
    const oldestOffset = (this.head - this.count + RING_CAPACITY) % RING_CAPACITY;
    const idxA = this.lowerBoundLogical(tASec);
    const idxB = this.lowerBoundLogical(tBSec);
    const lo = Math.min(idxA, idxB);
    const hi = Math.max(idxA, idxB);
    const slotA = (oldestOffset + idxA) % RING_CAPACITY;
    const slotB = (oldestOffset + idxB) % RING_CAPACITY;

    return channelIndices.map((chIdx) => {
      const arr = this.channels[chIdx];
      const yA = arr?.[slotA] ?? 0;
      const yB = arr?.[slotB] ?? 0;
      let min = Infinity;
      let max = -Infinity;
      let sum = 0;
      let sqSum = 0;
      let n = 0;
      if (arr) {
        for (let k = lo; k <= hi; k++) {
          const v = arr[(oldestOffset + k) % RING_CAPACITY];
          if (v < min) min = v;
          if (v > max) max = v;
          sum += v;
          sqSum += v * v;
          n += 1;
        }
      }
      if (n === 0 || !Number.isFinite(min) || !Number.isFinite(max)) {
        return { chIdx, yA, yB, dy: yB - yA, min: 0, max: 0, mean: 0, rms: 0, vpp: 0, count: 0 };
      }
      return {
        chIdx,
        yA,
        yB,
        dy: yB - yA,
        min,
        max,
        mean: sum / n,
        rms: Math.sqrt(sqSum / n),
        vpp: max - min,
        count: n,
      };
    });
  }

  getSampleSeq(): number {
    return this.sampleSeq;
  }

  scanEdgeTrigger(
    chIdx: number,
    edge: "rising" | "falling",
    level: number,
    sinceSeq: number
  ): { hit: boolean; hitTsSec: number; latestSeq: number } {
    const latestSeq = this.sampleSeq;
    if (this.count < 2 || latestSeq <= 1) {
      return { hit: false, hitTsSec: 0, latestSeq };
    }
    const chArr = this.channels[chIdx];
    if (!chArr) {
      return { hit: false, hitTsSec: 0, latestSeq };
    }

    const earliestSeq = latestSeq - this.count;
    const startSeq = Math.max(earliestSeq + 1, sinceSeq);
    const oldestOffset = (this.head - this.count + RING_CAPACITY) % RING_CAPACITY;

    for (let seq = startSeq; seq <= latestSeq; seq++) {
      const curLogical = seq - 1 - earliestSeq;
      const prevLogical = curLogical - 1;
      if (prevLogical < 0 || curLogical >= this.count) continue;
      const prevSlot = (oldestOffset + prevLogical) % RING_CAPACITY;
      const curSlot = (oldestOffset + curLogical) % RING_CAPACITY;
      const prevVal = chArr[prevSlot];
      const curVal = chArr[curSlot];
      const hit =
        (edge === "rising" && prevVal < level && curVal >= level) ||
        (edge === "falling" && prevVal > level && curVal <= level);
      if (hit) {
        return { hit: true, hitTsSec: this.timestamps[curSlot], latestSeq: seq };
      }
    }

    return { hit: false, hitTsSec: 0, latestSeq };
  }

  exportCsv(
    channelIndices: number[],
    aliases?: Record<number, string>,
    derivedDefs?: DerivedChannelDef[],
    units?: Record<number, string>
  ): string {
    if (this.count === 0) {
      return "time_s\n";
    }
    const oldestOffset = (this.head - this.count + RING_CAPACITY) % RING_CAPACITY;
    const t0 = this.timestamps[oldestOffset];
    const header = [
      "time_s",
      ...channelIndices.map((idx) => {
        const label = getChannelLabel(idx, aliases, derivedDefs);
        const unit = idx < MAX_RAW_CHANNELS ? units?.[idx]?.trim() : "";
        return unit ? `${label} (${unit})` : label;
      }),
    ].join(",");

    const lines = new Array<string>(this.count + 1);
    lines[0] = header;
    for (let i = 0; i < this.count; i++) {
      const slot = (oldestOffset + i) % RING_CAPACITY;
      const t = (this.timestamps[slot] - t0).toFixed(6);
      const vals = channelIndices.map((ch) =>
        (this.channels[ch]?.[slot] ?? 0).toFixed(6)
      );
      lines[i + 1] = `${t},${vals.join(",")}`;
    }
    return lines.join("\n") + "\n";
  }

  extractWindow(
    windowSec: number,
    channelIndices: number[],
    visibleFlags: boolean[],
    maxBuckets: number,
    anchorEndSec?: number
  ): WindowSlice {
    if (channelIndices.length === 0) {
      return {
        data: [new Float64Array([-windowSec, 0])],
        yMin: -1,
        yMax: 1,
        hasSamples: this.count > 0,
        isRawSamples: true,
        anchorLatestSec: this.count > 0 ? this.getLatestTimestampSec() : 0,
        oldestOffsetSec: this.count > 0 ? -this.getHistorySpanSec() : 0,
      };
    }

    if (this.count === 0) {
      return {
        data: [
          new Float64Array([-windowSec, 0]),
          ...channelIndices.map(() => new Float64Array([0, 0])),
        ],
        yMin: -1,
        yMax: 1,
        hasSamples: false,
        isRawSamples: true,
        anchorLatestSec: 0,
        oldestOffsetSec: 0,
      };
    }

    const oldestOffset = (this.head - this.count + RING_CAPACITY) % RING_CAPACITY;
    const latestSlot = (this.head - 1 + RING_CAPACITY) % RING_CAPACITY;
    const liveLatest = this.timestamps[latestSlot];
    const oldestTs = this.timestamps[oldestOffset];

    const rawAnchor = anchorEndSec ?? this.pausedAnchorSec ?? liveLatest;
    const effectiveEnd = Math.min(liveLatest, Math.max(oldestTs, rawAnchor));
    const minTs = effectiveEnd - windowSec;

    const startLogical = this.lowerBoundLogical(minTs);
    const endLogical = Math.max(startLogical, this.upperBoundLogical(effectiveEnd));

    const totalSamples = endLogical - startLogical + 1;
    const chCount = channelIndices.length;

    let yMin = Infinity;
    let yMax = -Infinity;

    if (totalSamples <= maxBuckets * 2) {
      const outT = new Float64Array(totalSamples);
      const outCh = Array.from(
        { length: chCount },
        () => new Float64Array(totalSamples)
      );

      for (let i = 0; i < totalSamples; i++) {
        const slot = (oldestOffset + startLogical + i) % RING_CAPACITY;
        outT[i] = this.timestamps[slot] - effectiveEnd;
        for (let c = 0; c < chCount; c++) {
          const val = this.channels[channelIndices[c]]?.[slot] ?? 0;
          outCh[c][i] = val;
          if (visibleFlags[c]) {
            if (val < yMin) yMin = val;
            if (val > yMax) yMax = val;
          }
        }
      }

      if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) {
        yMin = -1;
        yMax = 1;
      }
      return {
        data: [outT, ...outCh],
        yMin,
        yMax,
        hasSamples: true,
        isRawSamples: true,
        anchorLatestSec: effectiveEnd,
        oldestOffsetSec: oldestTs - liveLatest,
      };
    }

    const buckets = Math.max(64, maxBuckets);
    const outLen = buckets * 2;
    const outT = new Float64Array(outLen);
    const outCh = Array.from({ length: chCount }, () => new Float64Array(outLen));

    const step = totalSamples / buckets;
    let writeIdx = 0;

    for (let b = 0; b < buckets; b++) {
      const bStart = Math.floor(b * step);
      const bEnd = Math.min(
        totalSamples - 1,
        Math.max(bStart, Math.floor((b + 1) * step) - 1)
      );

      const startSlot = (oldestOffset + startLogical + bStart) % RING_CAPACITY;
      const endSlot = (oldestOffset + startLogical + bEnd) % RING_CAPACITY;
      outT[writeIdx] = this.timestamps[startSlot] - effectiveEnd;
      outT[writeIdx + 1] = this.timestamps[endSlot] - effectiveEnd;

      // Per-channel order-preserving min-max envelope prevents spikes on non-first channels from vanishing.
      for (let c = 0; c < chCount; c++) {
        const chArr = this.channels[channelIndices[c]];
        if (!chArr) continue;
        let bMinVal = chArr[startSlot];
        let bMaxVal = bMinVal;
        let minK = bStart;
        let maxK = bStart;

        for (let k = bStart + 1; k <= bEnd; k++) {
          const v = chArr[(oldestOffset + startLogical + k) % RING_CAPACITY];
          if (v < bMinVal) {
            bMinVal = v;
            minK = k;
          }
          if (v > bMaxVal) {
            bMaxVal = v;
            maxK = k;
          }
        }

        if (minK <= maxK) {
          outCh[c][writeIdx] = bMinVal;
          outCh[c][writeIdx + 1] = bMaxVal;
        } else {
          outCh[c][writeIdx] = bMaxVal;
          outCh[c][writeIdx + 1] = bMinVal;
        }

        if (visibleFlags[c]) {
          if (bMinVal < yMin) yMin = bMinVal;
          if (bMaxVal > yMax) yMax = bMaxVal;
        }
      }
      writeIdx += 2;
    }

    if (!Number.isFinite(yMin) || !Number.isFinite(yMax)) {
      yMin = -1;
      yMax = 1;
    }

    return {
      data: [outT, ...outCh],
      yMin,
      yMax,
      hasSamples: true,
      isRawSamples: false,
      anchorLatestSec: effectiveEnd,
      oldestOffsetSec: oldestTs - liveLatest,
    };
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  }

  subscribeFft(fn: (frame: FftFrame | null) => void): () => void {
    this.fftListeners.add(fn);
    return () => {
      this.fftListeners.delete(fn);
    };
  }

  subscribeHex(fn: () => void): () => void {
    this.hexListeners.add(fn);
    return () => {
      this.hexListeners.delete(fn);
    };
  }

  private notifyFft() {
    for (const fn of this.fftListeners) {
      fn(this.fftFrame);
    }
  }

  private notifyHex() {
    for (const fn of this.hexListeners) {
      fn();
    }
  }

  private scheduleNotify() {
    if (this.rafScheduled) return;
    this.rafScheduled = true;
    requestAnimationFrame((now) => {
      this.rafScheduled = false;
      if (this.fpsWindowStart === 0) {
        this.fpsWindowStart = now;
      }
      this.fpsFrames += 1;
      const elapsed = now - this.fpsWindowStart;
      if (elapsed >= 500) {
        this.currentFps = Math.round((this.fpsFrames * 1000) / elapsed);
        this.fpsFrames = 0;
        this.fpsWindowStart = now;
      }
      for (const fn of this.listeners) {
        fn();
      }
    });
  }
}

export const telemetryBus = new TelemetryBus();
