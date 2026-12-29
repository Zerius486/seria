import { telemetryBus } from "./telemetryBus";
import { PRESET_LAYOUTS, useAppStore } from "../stores/useAppStore";
import type {
  CustomSliderDef,
  FftFrame,
  LogEntry,
  MetricSnapshot,
  QuickCommandDef,
} from "../types/telemetry";

export type ShowcaseScene = "workbench" | "xy_gauge" | "analysis" | "controls";

const SAMPLE_COUNT = 12000;
const SAMPLE_RATE_HZ = 1000;

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296 - 0.5;
  };
}

function stepResponse(
  t: number,
  steps: readonly { at: number; value: number }[],
  zeta: number,
  wn: number
): { ref: number; actual: number; vel: number } {
  const wd = wn * Math.sqrt(Math.max(1e-6, 1 - zeta * zeta));
  const phi = Math.acos(Math.min(0.999, Math.max(-0.999, zeta)));
  const sinPhi = Math.sqrt(Math.max(1e-6, 1 - zeta * zeta));

  let ref = 0;
  let actual = 0;
  let vel = 0;
  let prev = 0;

  for (const st of steps) {
    const dv = st.value - prev;
    prev = st.value;
    if (t >= st.at) {
      ref = st.value;
      const tau = t - st.at;
      const env = Math.exp(-zeta * wn * tau);
      actual += dv * (1 - (env / sinPhi) * Math.sin(wd * tau + phi));
      vel += dv * (wn / sinPhi) * env * Math.sin(wd * tau);
    }
  }
  return { ref, actual, vel };
}

function buildPidDataset(): {
  timestampsMs: number[];
  channels: number[][];
} {
  const rng = makeRng(20261222);
  const timestampsMs = new Array<number>(SAMPLE_COUNT);
  const ch0: number[] = new Array(SAMPLE_COUNT); // Ref (rad)
  const ch1: number[] = new Array(SAMPLE_COUNT); // Pos (rad)
  const ch2: number[] = new Array(SAMPLE_COUNT); // Err (rad)
  const ch3: number[] = new Array(SAMPLE_COUNT); // Iq_ref (A)
  const ch4: number[] = new Array(SAMPLE_COUNT); // Iq (A)
  const ch5: number[] = new Array(SAMPLE_COUNT); // Bus_V (V)

  const steps = [
    { at: 2.2, value: 1.4 },
    { at: 4.5, value: -0.8 },
    { at: 7.45, value: 2.0 },
    { at: 8.95, value: -1.1 },
    { at: 10.45, value: 1.65 },
  ] as const;

  let iqFilt = 0;
  let busFilt = 12.0;

  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const t = i / SAMPLE_RATE_HZ;
    timestampsMs[i] = i;

    const { ref, actual, vel } = stepResponse(t, steps, 0.63, 45);
    const pos = actual + rng() * 0.018;
    const err = ref - pos;

    // Realistic FOC current command + filtered measured current + 12V bus sag
    const rawIqRef = err * 2.8 + vel * 0.095 + Math.sin(t * 2.1) * 0.14;
    const iqRef = Math.max(-7.5, Math.min(7.5, rawIqRef));
    iqFilt += (iqRef - iqFilt) * 0.18;
    const iqMeas =
      iqFilt + Math.sin(2 * Math.PI * 37 * t) * 0.08 + rng() * 0.11;

    const targetBus = 12.0 - Math.abs(iqMeas) * 0.16 + Math.sin(t * 6.5) * 0.04;
    busFilt += (targetBus - busFilt) * 0.08;
    const busV = busFilt + rng() * 0.05;

    ch0[i] = ref;
    ch1[i] = pos;
    ch2[i] = err;
    ch3[i] = iqRef;
    ch4[i] = iqMeas;
    ch5[i] = busV;
  }

  return {
    timestampsMs,
    channels: [ch0, ch1, ch2, ch3, ch4, ch5],
  };
}

function buildImuDataset(): {
  timestampsMs: number[];
  channels: number[][];
  fft: FftFrame;
} {
  const rng = makeRng(98765432);
  const timestampsMs = new Array<number>(SAMPLE_COUNT);
  const ch0: number[] = new Array(SAMPLE_COUNT); // Roll (deg)
  const ch1: number[] = new Array(SAMPLE_COUNT); // Pitch (deg)
  const ch2: number[] = new Array(SAMPLE_COUNT); // Yaw (deg)
  const ch3: number[] = new Array(SAMPLE_COUNT); // AccZ (g)
  const ch4: number[] = new Array(SAMPLE_COUNT); // GyroX (deg/s)
  const ch5: number[] = new Array(SAMPLE_COUNT); // Temp (C)

  const targetEnd = { roll: 22.5, pitch: -16.8, yaw: 34.0 };
  const tEnd = (SAMPLE_COUNT - 1) / SAMPLE_RATE_HZ;

  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const t = i / SAMPLE_RATE_HZ;
    timestampsMs[i] = i;

    const sRoll =
      targetEnd.roll +
      18.5 * Math.sin(1.25 * (t - tEnd)) +
      5.2 * Math.sin(2.9 * (t - tEnd));
    const sPitch =
      targetEnd.pitch +
      13.4 * Math.sin(0.95 * (t - tEnd) + 0.35) -
      13.4 * Math.sin(0.35) +
      3.8 * Math.sin(2.4 * (t - tEnd));
    const sYaw =
      targetEnd.yaw +
      24.0 * Math.sin(0.68 * (t - tEnd) + 0.8) -
      24.0 * Math.sin(0.8);

    const accZ =
      1.0 +
      0.42 * Math.sin(2 * Math.PI * 82 * t) +
      0.14 * Math.sin(2 * Math.PI * 164 * t + 0.6) +
      0.06 * Math.sin(2 * Math.PI * 246 * t + 1.2) +
      0.08 * Math.sin(2 * Math.PI * 1.4 * t) +
      rng() * 0.04;

    const gyroX =
      23.1 * Math.cos(1.25 * (t - tEnd)) +
      15.1 * Math.cos(2.9 * (t - tEnd)) +
      rng() * 0.6;

    const temp = 38.1 + 0.45 * (t / tEnd) + rng() * 0.03;

    ch0[i] = sRoll + rng() * 0.08;
    ch1[i] = sPitch + rng() * 0.08;
    ch2[i] = sYaw + rng() * 0.1;
    ch3[i] = accZ;
    ch4[i] = gyroX;
    ch5[i] = temp;
  }

  // Force exact crisp final attitude angles for the 3D indicator
  const last = SAMPLE_COUNT - 1;
  ch0[last] = targetEnd.roll;
  ch1[last] = targetEnd.pitch;
  ch2[last] = targetEnd.yaw;

  const fftRng = makeRng(424242);
  const binCount = 512;
  const freqsHz = new Array<number>(binCount);
  const magnitudesDb = new Array<number>(binCount);
  const peaks = [
    { f: 82.0, amp: 69.6, width: 3.1 }, // -> -6.4 dB above -76 floor
    { f: 164.0, amp: 51.9, width: 3.6 }, // -> -24.1 dB
    { f: 246.0, amp: 43.5, width: 4.5 }, // -> -32.5 dB
    { f: 328.0, amp: 24.0, width: 5.5 }, // -> -52.0 dB
  ];

  let peakFreqHz = 82.0;
  let peakDb = -6.4;
  for (let k = 0; k < binCount; k++) {
    const f = (k / (binCount - 1)) * 500;
    freqsHz[k] = f;
    let db = -76.5 + Math.sin(k * 0.23) * 1.4 + fftRng() * 5.2;
    for (const p of peaks) {
      const dist = (f - p.f) / p.width;
      const lobe = -76.0 + p.amp * Math.exp(-0.5 * dist * dist);
      if (lobe > db) db = lobe;
    }
    if (k === 0) db = -28.0; // DC component after Hann window
    db = Math.max(-88, Math.min(0, db));
    magnitudesDb[k] = db;
    if (f > 10 && db > peakDb) {
      peakDb = db;
      peakFreqHz = f;
    }
  }
  const idx82 = Math.round((82 / 500) * (binCount - 1));
  freqsHz[idx82] = 82.0;
  magnitudesDb[idx82] = -6.4;
  peakFreqHz = 82.0;
  peakDb = -6.4;

  return {
    timestampsMs,
    channels: [ch0, ch1, ch2, ch3, ch4, ch5],
    fft: {
      channel: 3,
      sampleRateHz: SAMPLE_RATE_HZ,
      freqsHz,
      magnitudesDb,
      peakFreqHz,
      peakDb,
    },
  };
}

function buildFocDataset(): {
  timestampsMs: number[];
  channels: number[][];
} {
  const rng = makeRng(31415926);
  const timestampsMs = new Array<number>(SAMPLE_COUNT);
  const iAlpha: number[] = new Array(SAMPLE_COUNT);
  const iBeta: number[] = new Array(SAMPLE_COUNT);
  const busV: number[] = new Array(SAMPLE_COUNT);
  const mcuTemp: number[] = new Array(SAMPLE_COUNT);
  const speedRpm: number[] = new Array(SAMPLE_COUNT);
  const statusBits: number[] = new Array(SAMPLE_COUNT);

  // Realistic FOC vector current orbit (smoothly ramping amplitude + slight 5th harmonic)
  // Bitfield: b0=EN, b1=FOC_LOCK, b2=DRV_OK, b3=ENC_OK, b4=BUS_OK, b6=CAN_OK, b8=TEMP_WARN (active at end)
  const steadyBits = (1 << 0) | (1 << 1) | (1 << 2) | (1 << 3) | (1 << 4) | (1 << 6) | (1 << 8);

  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const t = i / SAMPLE_RATE_HZ;
    timestampsMs[i] = i;

    const omega = 2 * Math.PI * 1.15;
    const amp = 4.2 + 0.65 * Math.sin(2 * Math.PI * 0.18 * t);
    const theta = omega * t;
    const h5 = 0.16 * Math.sin(5 * theta);

    const ia = (amp + h5) * Math.cos(theta) + rng() * 0.09;
    const ib = (amp + h5) * Math.sin(theta) + rng() * 0.09;
    const bus = 24.1 - 0.14 * Math.hypot(ia, ib) + Math.sin(t * 4.2) * 0.06 + rng() * 0.04;
    const temp = 56.4 + 4.8 * (t / ((SAMPLE_COUNT - 1) / SAMPLE_RATE_HZ)) + Math.sin(t * 0.7) * 0.4 + rng() * 0.06;
    const rpm = 2380 + 140 * Math.sin(2 * Math.PI * 0.25 * t) + rng() * 6.0;

    iAlpha[i] = ia;
    iBeta[i] = ib;
    busV[i] = bus;
    mcuTemp[i] = temp;
    speedRpm[i] = rpm;
    statusBits[i] = steadyBits;
  }

  return {
    timestampsMs,
    channels: [iAlpha, iBeta, busV, mcuTemp, speedRpm, statusBits],
  };
}

function buildWorkbenchLogs(): LogEntry[] {
  return [
    {
      id: 1,
      ts: "14:32:01.018",
      level: "INFO",
      message: "Connected /dev/ttyACM0 @ 921600 8N1 (JustFloat f32, 6 CH)",
    },
    {
      id: 2,
      ts: "14:32:01.402",
      level: "INFO",
      message: "Recording started → ~/SeriaSessions/20261222_143201/recording.mcap",
    },
    {
      id: 3,
      ts: "14:32:04.210",
      level: "TX",
      message: "set Kp=1.850 Ki=0.240 Kd=0.042",
    },
    {
      id: 4,
      ts: "14:32:04.228",
      level: "RX",
      message: "\x1b[32m[ACK]\x1b[0m pid_gains updated (loop=1000Hz, bus=12.0V)",
    },
    {
      id: 5,
      ts: "14:32:07.450",
      level: "INFO",
      message: "\x1b[36m[TAG #1]\x1b[0m step_pos_2.0rad (t=7.450s)",
    },
    {
      id: 6,
      ts: "14:32:08.950",
      level: "INFO",
      message: "\x1b[36m[TAG #2]\x1b[0m step_neg_1.1rad (t=8.950s)",
    },
    {
      id: 7,
      ts: "14:32:10.452",
      level: "RX",
      message: "\x1b[33m[STAT]\x1b[0m %OS=7.8% ts=141ms rmse=0.048 drop=0",
    },
    {
      id: 8,
      ts: "14:32:11.880",
      level: "RX",
      message: "\x1b[32m[OK]\x1b[0m FOC current loop locked · iq_peak=4.6A",
    },
  ];
}

function buildControlsLogs(): LogEntry[] {
  return [
    {
      id: 1,
      ts: "14:35:10.042",
      level: "INFO",
      message: "Connected COM4 @ 921600 8N1 (Struct Binary, 6 CH)",
    },
    {
      id: 2,
      ts: "14:35:11.200",
      level: "TX",
      message: "AA 55 01 00 00 40 40 9E 2B (Torque Limit=3.0)",
    },
    {
      id: 3,
      ts: "14:35:11.208",
      level: "RX",
      message: "\x1b[32m[OK]\x1b[0m CRC16 valid · motor armed",
    },
    {
      id: 4,
      ts: "14:35:14.005",
      level: "TX",
      message: "HB 200ms active (5 Hz periodic TX)",
    },
  ];
}

const WORKBENCH_SNAPSHOTS: MetricSnapshot[] = [
  {
    id: "snap_1",
    label: "Kp=1.40",
    overshoot: "12.4%",
    settling: "194 ms",
    rmse: "0.07",
    iae: "0.26",
  },
  {
    id: "snap_2",
    label: "Kp=1.85",
    overshoot: "7.8%",
    settling: "141 ms",
    rmse: "0.05",
    iae: "0.18",
  },
];

const ANALYSIS_SNAPSHOTS: MetricSnapshot[] = [
  {
    id: "ana_1",
    label: "Notch=Off",
    overshoot: "9.4%",
    settling: "212 ms",
    rmse: "0.48",
    iae: "0.71",
  },
  {
    id: "ana_2",
    label: "Notch=82Hz",
    overshoot: "3.6%",
    settling: "168 ms",
    rmse: "0.29",
    iae: "0.42",
  },
];

const SHOWCASE_SLIDERS: CustomSliderDef[] = [
  {
    id: "sl_kp",
    name: "Kp",
    val: 1.85,
    min: 0,
    max: 5,
    step: 0.05,
    digits: 2,
    template: "set Kp={{val}}",
    mode: "text",
    lineEnding: "lf",
    checksum: "none",
    sendOnRelease: true,
  },
  {
    id: "sl_ki",
    name: "Ki",
    val: 0.24,
    min: 0,
    max: 2,
    step: 0.01,
    digits: 2,
    template: "set Ki={{val}}",
    mode: "text",
    lineEnding: "lf",
    checksum: "none",
    sendOnRelease: true,
  },
  {
    id: "sl_kd",
    name: "Kd",
    val: 0.042,
    min: 0,
    max: 0.2,
    step: 0.002,
    digits: 3,
    template: "set Kd={{val}}",
    mode: "text",
    lineEnding: "lf",
    checksum: "none",
    sendOnRelease: true,
  },
  {
    id: "sl_torque",
    name: "Torque Limit",
    val: 3.0,
    min: 0,
    max: 8,
    step: 0.1,
    digits: 1,
    template: "AA 55 01 {{val:f32_le}}",
    mode: "hex",
    lineEnding: "none",
    checksum: "crc16_modbus",
    sendOnRelease: false,
  },
];

const SHOWCASE_COMMANDS: QuickCommandDef[] = [
  {
    id: "cmd_enable",
    name: "电机使能",
    group: "电源与安全",
    kind: "toggle",
    color: "success",
    hotkey: "alt+1",
    confirm: true,
    payload: "motor enable",
    offPayload: "motor disable",
    mode: "text",
    lineEnding: "lf",
    checksum: "none",
    intervalMs: 0,
  },
  {
    id: "cmd_zero",
    name: "编码器归零",
    group: "电源与安全",
    kind: "trigger",
    color: "warning",
    hotkey: "alt+2",
    payload: "enc zero",
    mode: "text",
    lineEnding: "lf",
    checksum: "none",
    intervalMs: 0,
  },
  {
    id: "cmd_step",
    name: "阶跃 2.0 rad",
    group: "激励测试",
    kind: "macro",
    color: "primary",
    hotkey: "alt+3",
    autoSplitSegment: "step_2.0",
    payload: "pos 2.0",
    mode: "text",
    lineEnding: "lf",
    checksum: "none",
    intervalMs: 0,
  },
  {
    id: "cmd_hb",
    name: "心跳 5Hz",
    group: "激励测试",
    kind: "trigger",
    color: "default",
    payload: "AA 55 00 01",
    mode: "hex",
    lineEnding: "none",
    checksum: "crc16_modbus",
    intervalMs: 200,
  },
];

export function getShowcaseScene(): ShowcaseScene | null {
  if (typeof window === "undefined") return null;
  const param = new URLSearchParams(window.location.search).get("showcase");
  if (
    param === "workbench" ||
    param === "xy_gauge" ||
    param === "analysis" ||
    param === "controls"
  ) {
    return param;
  }
  return null;
}

export function applyShowcaseScene(scene: ShowcaseScene): () => void {
  telemetryBus.setPaused(false);
  telemetryBus.clear();

  const themeParam =
    typeof window !== "undefined"
      ? new URLSearchParams(window.location.search).get("theme")
      : null;
  const theme: "light" | "dark" = themeParam === "dark" ? "dark" : "light";

  let refreshFft: FftFrame | null = null;
  let tailSample: number[] = [];

  if (scene === "workbench") {
    const pid = buildPidDataset();
    const wbLayout = PRESET_LAYOUTS.standard.map((x) => ({ ...x }));
    const xyLayout = PRESET_LAYOUTS.xy_gauge.map((x) => ({ ...x }));
    const anaLayout = PRESET_LAYOUTS.analysis.map((x) => ({ ...x }));
    document.documentElement.dataset.theme = theme;
    useAppStore.setState({
      theme,
      activePreset: "standard",
      layout: wbLayout,
      tabs: [
        { id: "tab_main", title: "主工作台", preset: "standard", layout: wbLayout },
        { id: "tab_xy", title: "XY 仪表", preset: "xy_gauge", layout: xyLayout },
        { id: "tab_ana", title: "频谱姿态", preset: "analysis", layout: anaLayout },
      ],
      activeTabId: "tab_main",
      replay: { active: false, dataset: null, playing: false, speed: 1, cursorMs: 0, durationMs: 0 },
      connected: true,
      connecting: false,
      reconnecting: false,
      paused: false,
      estopArmed: false,
      errorMessage: null,
      sourceKind: "serial",
      ports: [
        {
          name: "/dev/ttyACM0",
          portType: "usb",
          description: "STM32 Virtual ComPort (FOC Driver)",
          vid: 0x0483,
          pid: 0x5740,
        },
      ],
      selectedPort: "/dev/ttyACM0",
      baudRate: 921600,
      protocol: "just_float",
      channelCount: 6,
      channelAliases: {
        0: "Ref",
        1: "Pos",
        2: "Err",
        3: "Iq_ref",
        4: "Iq",
        5: "Bus_V",
      },
      channelUnits: {
        0: "rad",
        1: "rad",
        2: "rad",
        3: "A",
        4: "A",
        5: "V",
      },
      derivedChannels: [],
      scopeBindings: {
        scope_1: [0, 1, 2],
        scope_2: [3, 4, 5],
      },
      metricsRefChannel: 0,
      metricsActualChannel: 1,
      metrics: {
        currentErr: 0.0028,
        rmse: 0.0482,
        mae: 0.0294,
        maxAbsErr: 0.412,
        iae: 0.184,
        itae: 0.412,
        overshootPct: 7.8,
        riseTimeMs: 36.0,
        settlingTimeMs: 141.0,
        steadyStateErr: 0.0021,
      },
      snapshots: WORKBENCH_SNAPSHOTS,
      customSliders: SHOWCASE_SLIDERS,
      quickCommands: SHOWCASE_COMMANDS,
      parameterPresets: [
        { id: "p_soft", name: "柔和增益", color: "default", autoSplitSegment: "soft_pid", values: { Kp: 1.2, Ki: 0.12 } },
        { id: "p_fast", name: "激进响应", color: "primary", autoSplitSegment: "fast_pid", values: { Kp: 2.2, Ki: 0.35 } },
      ],
      segments: [
        { id: 1, label: "空载预热", startMs: 7000, endMs: 7450, excluded: true, note: "", source: "manual" },
        { id: 2, label: "Kp=1.40 阶跃", startMs: 7450, endMs: 8950, excluded: false, note: "", source: "button" },
        { id: 3, label: "Kp=1.85 阶跃", startMs: 8950, endMs: 10450, excluded: false, note: "", source: "button" },
        { id: 4, label: "稳态保持", startMs: 10450, endMs: null, excluded: false, note: "", source: "manual" },
      ],
      logs: buildWorkbenchLogs(),
      frameRateHz: 1000,
      renderFps: 60,
      droppedFrames: 0,
      rxBytesPerSec: 28000,
      recording: true,
      recordingFrames: 12000,
      recordingMarkers: 2,
      recordingElapsedMs: 12000,
      dtr: true,
      rts: false,
      activePeriodicLoops: {},
      settingsOpen: false,
      paletteOpen: false,
    });
    telemetryBus.pushBatch(pid.timestampsMs, pid.channels, 6);
    tailSample = pid.channels.map((c) => c[SAMPLE_COUNT - 1]);
  } else if (scene === "xy_gauge") {
    const foc = buildFocDataset();
    const wbLayout = PRESET_LAYOUTS.standard.map((x) => ({ ...x }));
    const xyLayout = PRESET_LAYOUTS.xy_gauge.map((x) => ({ ...x }));
    const anaLayout = PRESET_LAYOUTS.analysis.map((x) => ({ ...x }));
    const currentWidgets = useAppStore.getState().widgets;
    document.documentElement.dataset.theme = theme;
    useAppStore.setState({
      theme,
      activePreset: "xy_gauge",
      layout: xyLayout,
      tabs: [
        { id: "tab_main", title: "主工作台", preset: "standard", layout: wbLayout },
        { id: "tab_xy", title: "XY 仪表", preset: "xy_gauge", layout: xyLayout },
        { id: "tab_ana", title: "频谱姿态", preset: "analysis", layout: anaLayout },
      ],
      activeTabId: "tab_xy",
      widgets: {
        ...currentWidgets,
        scope_1: {
          ...currentWidgets.scope_1,
          id: "scope_1",
          kind: "scope",
          scopeChannels: [0, 1],
        },
        xy_1: {
          id: "xy_1",
          kind: "xy_plot",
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
          gaugeConfig: {
            cards: [
              { ch: 0, digits: 2, warnHigh: 4.6, dangerHigh: 6.5 },
              { ch: 2, digits: 2, warnLow: 22.0, dangerLow: 20.0 },
              { ch: 3, digits: 1, warnHigh: 60.0, dangerHigh: 75.0 },
            ],
            bitfieldEnabled: true,
            bitfieldCh: 5,
            bitLabels: [
              "EN",
              "FOC",
              "DRV",
              "ENC",
              "BUS",
              "OC",
              "CAN",
              "CAL",
              "T_W",
              "T_F",
              "UV",
              "OV",
              "STALL",
              "WDT",
              "HALL",
              "ESTOP",
            ],
          },
        },
      },
      replay: { active: false, dataset: null, playing: false, speed: 1, cursorMs: 0, durationMs: 0 },
      connected: true,
      connecting: false,
      reconnecting: false,
      paused: false,
      estopArmed: false,
      errorMessage: null,
      sourceKind: "serial",
      ports: [
        {
          name: "/dev/ttyACM0",
          portType: "usb",
          description: "STM32 Virtual ComPort (FOC Drive)",
          vid: 0x0483,
          pid: 0x5740,
        },
      ],
      selectedPort: "/dev/ttyACM0",
      baudRate: 921600,
      protocol: "just_float",
      channelCount: 6,
      channelAliases: {
        0: "I_alpha",
        1: "I_beta",
        2: "Bus_V",
        3: "MCU_Temp",
        4: "Speed",
        5: "Status",
      },
      channelUnits: {
        0: "A",
        1: "A",
        2: "V",
        3: "°C",
        4: "rpm",
        5: "bits",
      },
      derivedChannels: [],
      scopeBindings: {
        scope_1: [0, 1],
        scope_2: [2, 3],
      },
      customSliders: SHOWCASE_SLIDERS,
      quickCommands: SHOWCASE_COMMANDS,
      activePeriodicLoops: { cmd_hb: true },
      frameRateHz: 1000,
      renderFps: 60,
      droppedFrames: 0,
      rxBytesPerSec: 28000,
      recording: true,
      recordingFrames: 12000,
      recordingMarkers: 1,
      recordingElapsedMs: 12000,
      dtr: true,
      rts: false,
      settingsOpen: false,
      paletteOpen: false,
    });
    telemetryBus.pushBatch(foc.timestampsMs, foc.channels, 6);
    tailSample = foc.channels.map((c) => c[SAMPLE_COUNT - 1]);
  } else if (scene === "analysis") {
    const imu = buildImuDataset();
    refreshFft = imu.fft;
    const wbLayout = PRESET_LAYOUTS.standard.map((x) => ({ ...x }));
    const xyLayout = PRESET_LAYOUTS.xy_gauge.map((x) => ({ ...x }));
    const analysisLayout = [
      { i: "scope_1", x: 0, y: 0, w: 16, h: 10, minW: 8, minH: 6 },
      { i: "attitude", x: 16, y: 0, w: 8, h: 10, minW: 6, minH: 7 },
      { i: "fft", x: 0, y: 10, w: 16, h: 10, minW: 8, minH: 6 },
      { i: "metrics", x: 16, y: 10, w: 8, h: 10, minW: 6, minH: 7 },
    ];
    document.documentElement.dataset.theme = theme;
    useAppStore.setState({
      theme,
      activePreset: "analysis",
      layout: analysisLayout,
      tabs: [
        { id: "tab_main", title: "主工作台", preset: "standard", layout: wbLayout },
        { id: "tab_xy", title: "XY 仪表", preset: "xy_gauge", layout: xyLayout },
        { id: "tab_ana", title: "频谱姿态", preset: "analysis", layout: analysisLayout },
      ],
      activeTabId: "tab_ana",
      replay: { active: false, dataset: null, playing: false, speed: 1, cursorMs: 0, durationMs: 0 },
      connected: true,
      connecting: false,
      reconnecting: false,
      paused: false,
      estopArmed: false,
      errorMessage: null,
      sourceKind: "udp",
      networkEndpoint: "127.0.0.1:9000",
      protocol: "just_float",
      channelCount: 6,
      channelAliases: {
        0: "Roll",
        1: "Pitch",
        2: "Yaw",
        3: "AccZ",
        4: "GyroX",
        5: "Temp",
      },
      channelUnits: {
        0: "deg",
        1: "deg",
        2: "deg",
        3: "g",
        4: "°/s",
        5: "°C",
      },
      derivedChannels: [],
      scopeBindings: {
        scope_1: [0, 1, 2],
        scope_2: [3, 4, 5],
      },
      attitudeBinding: {
        mode: "euler_deg",
        ch0: 0,
        ch1: 1,
        ch2: 2,
        ch3: 3,
      },
      fftChannel: 3,
      fftWindowSize: 1024,
      metricsRefChannel: 0,
      metricsActualChannel: 1,
      metrics: {
        currentErr: 0.14,
        rmse: 0.286,
        mae: 0.194,
        maxAbsErr: 0.84,
        iae: 0.42,
        itae: 0.78,
        overshootPct: 3.6,
        riseTimeMs: 54.0,
        settlingTimeMs: 168.0,
        steadyStateErr: 0.04,
      },
      snapshots: ANALYSIS_SNAPSHOTS,
      frameRateHz: 1000,
      renderFps: 60,
      droppedFrames: 0,
      rxBytesPerSec: 28000,
      recording: false,
      recordingFrames: 0,
      recordingMarkers: 0,
      recordingElapsedMs: 0,
      activePeriodicLoops: {},
      settingsOpen: false,
      paletteOpen: false,
    });
    telemetryBus.pushBatch(imu.timestampsMs, imu.channels, 6);
    telemetryBus.pushFft(imu.fft);
    tailSample = imu.channels.map((c) => c[SAMPLE_COUNT - 1]);
  } else {
    const pid = buildPidDataset();
    const ctrlLayout = [
      { i: "scope_1", x: 0, y: 0, w: 14, h: 10, minW: 8, minH: 6 },
      { i: "scope_2", x: 0, y: 10, w: 14, h: 10, minW: 8, minH: 5 },
      { i: "controls", x: 14, y: 0, w: 10, h: 11, minW: 6, minH: 7 },
      { i: "terminal", x: 14, y: 11, w: 10, h: 9, minW: 6, minH: 5 },
    ];
    const xyLayout = PRESET_LAYOUTS.xy_gauge.map((x) => ({ ...x }));
    const anaLayout = PRESET_LAYOUTS.analysis.map((x) => ({ ...x }));
    document.documentElement.dataset.theme = theme;
    useAppStore.setState({
      theme,
      activePreset: "standard",
      layout: ctrlLayout,
      tabs: [
        { id: "tab_main", title: "调参工作台", preset: "standard", layout: ctrlLayout },
        { id: "tab_xy", title: "XY 仪表", preset: "xy_gauge", layout: xyLayout },
        { id: "tab_ana", title: "频谱姿态", preset: "analysis", layout: anaLayout },
      ],
      activeTabId: "tab_main",
      replay: { active: false, dataset: null, playing: false, speed: 1, cursorMs: 0, durationMs: 0 },
      connected: true,
      connecting: false,
      reconnecting: false,
      paused: false,
      estopArmed: false,
      errorMessage: null,
      sourceKind: "serial",
      ports: [
        {
          name: "COM4",
          portType: "usb",
          description: "USB Serial Device (CH343)",
          vid: 0x1a86,
          pid: 0x55d3,
        },
      ],
      selectedPort: "COM4",
      baudRate: 921600,
      protocol: "custom_struct",
      channelCount: 6,
      channelAliases: {
        0: "Ref",
        1: "Pos",
        2: "Err",
        3: "Iq_ref",
        4: "Iq",
        5: "Bus_V",
      },
      channelUnits: {
        0: "rad",
        1: "rad",
        2: "rad",
        3: "A",
        4: "A",
        5: "V",
      },
      derivedChannels: [],
      scopeBindings: {
        scope_1: [0, 1, 2],
        scope_2: [3, 4, 5],
      },
      customSliders: SHOWCASE_SLIDERS,
      quickCommands: SHOWCASE_COMMANDS,
      activePeriodicLoops: { cmd_hb: true },
      logs: buildControlsLogs(),
      frameRateHz: 1000,
      renderFps: 60,
      droppedFrames: 0,
      rxBytesPerSec: 24500,
      recording: false,
      recordingFrames: 0,
      recordingMarkers: 0,
      recordingElapsedMs: 0,
      dtr: true,
      rts: false,
      settingsOpen: false,
      paletteOpen: false,
    });
    telemetryBus.pushBatch(pid.timestampsMs, pid.channels, 6);
    tailSample = pid.channels.map((c) => c[SAMPLE_COUNT - 1]);
  }

  const timer = window.setTimeout(() => {
    window.dispatchEvent(new Event("resize"));
    if (tailSample.length === 6) {
      telemetryBus.pushBatch(
        [SAMPLE_COUNT],
        tailSample.map((v) => [v]),
        6
      );
    }
    if (refreshFft) {
      telemetryBus.pushFft(refreshFft);
    }
  }, 350);

  return () => {
    window.clearTimeout(timer);
  };
}
