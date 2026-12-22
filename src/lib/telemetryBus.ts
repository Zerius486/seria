import type uPlot from "uplot";
import type { DerivedChannelDef, FftFrame } from "../types/telemetry";

export const MAX_RAW_CHANNELS = 16;
export const MAX_DERIVED_CHANNELS = 4;
export const TOTAL_CHANNELS = MAX_RAW_CHANNELS + MAX_DERIVED_CHANNELS;
export const RING_CAPACITY = 65536;
const HEX_RING_CAPACITY = 65536;

export function getChannelColorVar(idx: number): string {
  return `--ch-${idx % 8}`;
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
}

class TelemetryBus {
  private timestamps = new Float64Array(RING_CAPACITY);
  private channels = Array.from(
    { length: TOTAL_CHANNELS },
    () => new Float64Array(RING_CAPACITY)
  );
  private head = 0;
  private count = 0;
  private sampleSeq = 0;
  private lastRawForDeriv = new Float64Array(MAX_RAW_CHANNELS);
  private lastTsSec = 0;
  private hasPrevDeriv = false;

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

  clear() {
    this.head = 0;
    this.count = 0;
    this.sampleSeq = 0;
    this.hasPrevDeriv = false;
    this.hexBuffer = [];
    this.fftFrame = null;
    this.fpsFrames = 0;
    this.fpsWindowStart = 0;
    this.currentFps = 0;
    this.scheduleNotify();
    this.notifyFft();
    this.notifyHex();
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
    if (this.paused || timestampsMs.length === 0) return;
    if (channelCount > 0 && channelCount <= MAX_RAW_CHANNELS) {
      this.detectedChannels = channelCount;
    }

    const useBackendDerived =
      Array.isArray(incomingDerived) &&
      incomingDerived.length === MAX_DERIVED_CHANNELS &&
      incomingDerived.every((arr) => arr.length >= timestampsMs.length);

    const len = timestampsMs.length;
    for (let i = 0; i < len; i++) {
      const slot = this.head;
      const tsSec = timestampsMs[i] / 1000.0;
      const dt = this.hasPrevDeriv ? Math.max(1e-4, tsSec - this.lastTsSec) : 0.001;
      this.timestamps[slot] = tsSec;

      for (let c = 0; c < MAX_RAW_CHANNELS; c++) {
        this.channels[c][slot] = incomingChannels[c]?.[i] ?? 0;
      }

      // Prefer backend-evaluated derived channels V0..V3 -> slots 16..19 so frontend matches FFT/metrics.
      for (let d = 0; d < MAX_DERIVED_CHANNELS; d++) {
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
        this.channels[MAX_RAW_CHANNELS + d][slot] = Number.isFinite(val) ? val : 0;
      }

      for (let c = 0; c < MAX_RAW_CHANNELS; c++) {
        this.lastRawForDeriv[c] = this.channels[c][slot];
      }
      this.lastTsSec = tsSec;
      this.hasPrevDeriv = true;

      this.head = (slot + 1) % RING_CAPACITY;
      if (this.count < RING_CAPACITY) {
        this.count += 1;
      }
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
    return this.channels.map((ch) => ch[lastSlot]);
  }

  getLatestTimestampSec(): number {
    if (this.count === 0) return 0;
    const lastSlot = (this.head - 1 + RING_CAPACITY) % RING_CAPACITY;
    return this.timestamps[lastSlot];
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
    maxBuckets: number
  ): WindowSlice {
    if (channelIndices.length === 0) {
      return {
        data: [new Float64Array([-windowSec, 0])],
        yMin: -1,
        yMax: 1,
        hasSamples: this.count > 0,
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
      };
    }

    const latestSlot = (this.head - 1 + RING_CAPACITY) % RING_CAPACITY;
    const latest = this.timestamps[latestSlot];
    const minTs = latest - windowSec;
    const oldestOffset = (this.head - this.count + RING_CAPACITY) % RING_CAPACITY;

    let lo = 0;
    let hi = this.count - 1;
    let startLogical = this.count - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const slot = (oldestOffset + mid) % RING_CAPACITY;
      if (this.timestamps[slot] >= minTs) {
        startLogical = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }

    const totalSamples = this.count - startLogical;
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
        outT[i] = this.timestamps[slot] - latest;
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

      let trackCh = channelIndices[0];
      for (let c = 0; c < chCount; c++) {
        if (visibleFlags[c]) {
          trackCh = channelIndices[c];
          break;
        }
      }

      let minSlot = (oldestOffset + startLogical + bStart) % RING_CAPACITY;
      let maxSlot = minSlot;
      let minLogical = bStart;
      let maxLogical = bStart;
      let bMinVal = this.channels[trackCh]?.[minSlot] ?? 0;
      let bMaxVal = bMinVal;

      for (let k = bStart; k <= bEnd; k++) {
        const slot = (oldestOffset + startLogical + k) % RING_CAPACITY;
        const v = this.channels[trackCh]?.[slot] ?? 0;
        if (v < bMinVal) {
          bMinVal = v;
          minSlot = slot;
          minLogical = k;
        }
        if (v > bMaxVal) {
          bMaxVal = v;
          maxSlot = slot;
          maxLogical = k;
        }

        for (let c = 0; c < chCount; c++) {
          if (!visibleFlags[c]) continue;
          const cv = this.channels[channelIndices[c]]?.[slot] ?? 0;
          if (cv < yMin) yMin = cv;
          if (cv > yMax) yMax = cv;
        }
      }

      const firstSlot = minLogical <= maxLogical ? minSlot : maxSlot;
      const secondSlot = minLogical <= maxLogical ? maxSlot : minSlot;

      outT[writeIdx] = this.timestamps[firstSlot] - latest;
      outT[writeIdx + 1] = this.timestamps[secondSlot] - latest;
      for (let c = 0; c < chCount; c++) {
        const chArr = this.channels[channelIndices[c]];
        outCh[c][writeIdx] = chArr?.[firstSlot] ?? 0;
        outCh[c][writeIdx + 1] = chArr?.[secondSlot] ?? 0;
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
