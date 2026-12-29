import type { LayoutIssue, LayoutPreviewResult } from "../types/telemetry";

const GRID_COLS = 24;
const TARGET_ROWS = 20;
const MARGIN = 8;
const PADDING = 10;
const TOP_BAR = 42;
const TAB_BAR = 30;
const STATUS_BAR = 26;

const MIN_SIZES: Record<string, { w: number; h: number; title: string }> = {
  scope: { w: 8, h: 6, title: "示波器" },
  xy_plot: { w: 6, h: 7, title: "XY 相平面" },
  stat_gauge: { w: 6, h: 6, title: "数值仪表盘" },
  segments: { w: 6, h: 6, title: "数据分段" },
  metrics: { w: 6, h: 7, title: "实时指标统计" },
  fft: { w: 8, h: 6, title: "实时 FFT 频谱" },
  attitude: { w: 6, h: 7, title: "3D 姿态指示" },
  controls: { w: 6, h: 7, title: "指令与参数发送台" },
  terminal: { w: 6, h: 5, title: "串口终端 / HEX" },
};

function inferKind(id: string, widgets?: Record<string, { kind?: string }>): string {
  const k = widgets?.[id]?.kind;
  if (k) return k;
  if (id.startsWith("xy")) return "xy_plot";
  if (id.startsWith("gauge")) return "stat_gauge";
  if (id.startsWith("segments") || id.startsWith("seg_")) return "segments";
  if (id.startsWith("scope")) return "scope";
  if (id in MIN_SIZES) return id;
  return "scope";
}

export function previewConfigLayoutLocal(
  rawJson: string,
  width = 1440,
  height = 900,
  tabId?: string
): LayoutPreviewResult {
  const root = JSON.parse(rawJson) as Record<string, unknown>;
  const canvasW = width;
  const canvasH = Math.max(200, height - TOP_BAR - TAB_BAR - STATUS_BAR);
  const colW = (canvasW - PADDING * 2 - (GRID_COLS - 1) * MARGIN) / GRID_COLS;

  const widgetsObj = (root.widgets as Record<string, { kind?: string; title?: string; scopeChannels?: number[] }> | undefined) ?? {};
  const buttons = (Array.isArray(root.debugButtons) ? root.debugButtons : Array.isArray(root.quickCommands) ? root.quickCommands : []) as Record<string, unknown>[];
  const sliders = (Array.isArray(root.customSliders) ? root.customSliders : []) as Record<string, unknown>[];
  const presets = (Array.isArray(root.parameterPresets) ? root.parameterPresets : []) as Record<string, unknown>[];
  const usesAutoSplit =
    buttons.some((b) => typeof b.autoSplitSegment === "string" && b.autoSplitSegment.trim()) ||
    presets.some((p) => typeof p.autoSplitSegment === "string" && p.autoSplitSegment.trim());

  const tabs = Array.isArray(root.tabs)
    ? (root.tabs as { id?: string; title?: string; layout?: { i: string; x: number; y: number; w: number; h: number }[] }[])
    : [];
  const availableTabs = tabs.length > 0 ? tabs.map((t, idx) => t.id ?? `tab_${idx}`) : ["tab_main"];

  let chosenTabId = "tab_main";
  let chosenTitle = (typeof root.profileName === "string" && root.profileName) || "主工作台";
  let rawItems: { i: string; x: number; y: number; w: number; h: number }[];

  if (tabs.length > 0) {
    const target = tabId ?? (typeof root.activeTabId === "string" ? root.activeTabId : undefined);
    const chosen = tabs.find((t) => t.id === target) ?? tabs[0];
    chosenTabId = chosen.id ?? "tab_main";
    chosenTitle = chosen.title ?? "主工作台";
    rawItems = Array.isArray(chosen.layout) ? chosen.layout : [];
  } else if (Array.isArray(root.layout)) {
    rawItems = root.layout as { i: string; x: number; y: number; w: number; h: number }[];
  } else {
    rawItems = [
      { i: "scope_1", x: 0, y: 0, w: 16, h: 20 },
      { i: "controls", x: 16, y: 0, w: 8, h: 12 },
      { i: "segments", x: 16, y: 12, w: 8, h: 8 },
    ];
  }

  const totalRows = rawItems.reduce((acc, it) => Math.max(acc, (it.y ?? 0) + (it.h ?? 0)), 0);
  const rowH =
    totalRows <= TARGET_ROWS && canvasH > 200
      ? Math.max(20, Math.min(36, Math.floor((canvasH - PADDING * 2 - (TARGET_ROWS - 1) * MARGIN) / TARGET_ROWS)))
      : 24;
  const contentH =
    totalRows > 0 ? PADDING * 2 + totalRows * rowH + Math.max(0, totalRows - 1) * MARGIN : 0;
  const overflowPx = Math.max(0, contentH - canvasH);
  const fitsSingleScreen = overflowPx === 0 && totalRows <= TARGET_ROWS;

  const issues: LayoutIssue[] = [];
  const issueIds = new Set<string>();
  const seenKinds = new Set<string>();

  if (overflowPx > 0 || totalRows > TARGET_ROWS) {
    issues.push({
      severity: "warning",
      code: "vertical_overflow",
      message: `当前布局共 ${totalRows} 行（${contentH}px），超过单屏 ${canvasH}px（溢出 ${overflowPx}px），导入后需要垂直滚动`,
    });
  }

  const previewWidgets = rawItems.map((it) => {
    const kind = inferKind(it.i, widgetsObj);
    seenKinds.add(kind);
    const spec = MIN_SIZES[kind] ?? { w: 6, h: 5, title: kind };
    const x = it.x ?? 0;
    const y = it.y ?? 0;
    const w = it.w ?? 6;
    const h = it.h ?? 6;
    const pxX = PADDING + Math.max(0, x) * Math.round(colW + MARGIN);
    const pxY = PADDING + Math.max(0, y) * (rowH + MARGIN);
    const pxW = Math.round(Math.max(1, w) * colW + Math.max(0, w - 1) * MARGIN);
    const pxH = Math.max(1, h) * rowH + Math.max(0, h - 1) * MARGIN;
    const overflowsFold = pxY + pxH > canvasH;
    let hasIssue = overflowsFold;

    if (x < 0 || y < 0 || x + w > GRID_COLS) {
      hasIssue = true;
      issueIds.add(it.i);
      issues.push({
        severity: "error",
        code: "out_of_bounds",
        message: `控件 \`${it.i}\` 越出 24 列网格边界`,
        widgetId: it.i,
      });
    }
    if (w < spec.w || h < spec.h) {
      hasIssue = true;
      issueIds.add(it.i);
      issues.push({
        severity: "warning",
        code: "below_min_size",
        message: `控件 \`${it.i}\` 尺寸 ${w}×${h} 小于推荐最小值 ${spec.w}×${spec.h}`,
        widgetId: it.i,
      });
    }
    const details: string[] = [];
    if (kind === "controls") {
      details.push(`${buttons.length} 按键 · ${sliders.length} 滑块 · ${presets.length} 预设`);
      const estNeed = 90 + Math.ceil(buttons.length / 2) * 40 + (presets.length > 0 ? 36 : 0);
      if (buttons.length > 0 && estNeed > pxH) {
        hasIssue = true;
        issueIds.add(it.i);
        issues.push({
          severity: "warning",
          code: "crowded_controls",
          message: `控件 \`${it.i}\` 内含 ${buttons.length} 个按键，预计需要 ${estNeed}px（当前高 ${pxH}px）`,
          widgetId: it.i,
        });
      }
    } else if (kind === "segments") {
      details.push("切分 (S) · 门控 · 导出");
    }

    return {
      id: it.i,
      kind,
      title: widgetsObj[it.i]?.title || spec.title,
      x,
      y,
      w,
      h,
      bboxPx: { x: pxX, y: pxY, width: pxW, height: pxH },
      details,
      hasIssue,
      overflowsFold,
    };
  });

  for (let i = 0; i < previewWidgets.length; i++) {
    for (let j = i + 1; j < previewWidgets.length; j++) {
      const a = previewWidgets[i];
      const b = previewWidgets[j];
      if (a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h) {
        issueIds.add(a.id);
        issueIds.add(b.id);
        issues.push({
          severity: "error",
          code: "collision",
          message: `控件 \`${a.id}\` 与 \`${b.id}\` 重叠`,
          widgetId: a.id,
        });
      }
    }
  }
  for (const w of previewWidgets) {
    if (issueIds.has(w.id)) w.hasIssue = true;
  }
  if ((buttons.length > 0 || sliders.length > 0 || presets.length > 0) && !seenKinds.has("controls")) {
    issues.push({
      severity: "warning",
      code: "missing_referenced_widget",
      message: "JSON 配置了按键/滑块/预设，但当前标签页未放置 controls 控件",
    });
  }
  if (usesAutoSplit && !seenKinds.has("segments")) {
    issues.push({
      severity: "warning",
      code: "missing_referenced_widget",
      message: "JSON 配置了 autoSplitSegment，建议添加 segments 分段控件",
    });
  }

  const occupied = previewWidgets.reduce((s, w) => s + w.w * w.h, 0);
  return {
    tabId: chosenTabId,
    tabTitle: chosenTitle,
    availableTabs,
    viewportWidth: width,
    viewportHeight: height,
    canvasWidthPx: canvasW,
    canvasHeightPx: canvasH,
    rowHeightPx: rowH,
    totalRows,
    contentHeightPx: contentH,
    fitsSingleScreen,
    overflowPx,
    canvasFillPct: Math.round((occupied / (GRID_COLS * TARGET_ROWS)) * 1000) / 10,
    widgets: previewWidgets,
    issues,
    asciiGrid: "",
  };
}
