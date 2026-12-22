import { useEffect, useState } from "react";
import { Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { CustomSelect, type SelectOption } from "../../components/ui/CustomSelect";
import { Switch } from "../../components/ui/Switch";
import { t } from "../../lib/i18n";
import {
  getChannelColorVar,
  getChannelLabel,
  MAX_RAW_CHANNELS,
  telemetryBus,
} from "../../lib/telemetryBus";
import { useAppStore } from "../../stores/useAppStore";
import type { StatGaugeCardConfig, StatGaugeConfig } from "../../types/telemetry";

const DEFAULT_GAUGE_CONFIG: StatGaugeConfig = {
  cards: [
    { ch: 0, digits: 2 },
    { ch: 1, digits: 2 },
    { ch: 2, digits: 2 },
    { ch: 3, digits: 2 },
  ],
  bitfieldEnabled: false,
  bitfieldCh: 0,
  bitLabels: Array.from({ length: 16 }, (_, i) => `B${i}`),
};

function Sparkline({ values, colorVar }: { values: number[]; colorVar: string }) {
  if (values.length < 2) {
    return <div className="h-6 w-full rounded bg-[var(--bg-elevated)]/50" />;
  }
  let min = Infinity;
  let max = -Infinity;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
  }
  const span = Math.max(1e-6, max - min);
  const w = 120;
  const h = 24;
  const pts = values
    .map((v, i) => {
      const x = (i / (values.length - 1)) * w;
      const y = h - 2 - ((v - min) / span) * (h - 4);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(" ");

  return (
    <svg viewBox={`0 0 ${w} ${h}`} className="w-full h-6 block overflow-visible" preserveAspectRatio="none">
      <polyline
        fill="none"
        stroke={`var(${colorVar})`}
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        points={pts}
      />
    </svg>
  );
}

export function StatGaugeWidget({ widgetId }: { widgetId: string }) {
  const locale = useAppStore((s) => s.locale);
  const channelCount = useAppStore((s) => s.channelCount);
  const channelAliases = useAppStore((s) => s.channelAliases);
  const channelUnits = useAppStore((s) => s.channelUnits);
  const derivedChannels = useAppStore((s) => s.derivedChannels);
  const widget = useAppStore((s) => s.widgets[widgetId]);
  const updateWidgetConfig = useAppStore((s) => s.updateWidgetConfig);

  const cfg: StatGaugeConfig = widget?.gaugeConfig ?? DEFAULT_GAUGE_CONFIG;
  const [, setTick] = useState(0);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [editingBit, setEditingBit] = useState<number | null>(null);
  const [bitDraft, setBitDraft] = useState("");

  useEffect(() => {
    let last = 0;
    const unsub = telemetryBus.subscribe(() => {
      const now = performance.now();
      if (now - last >= 100) {
        last = now;
        setTick((n) => (n + 1) % 100000);
      }
    });
    return unsub;
  }, []);

  const updateCfg = (partial: Partial<StatGaugeConfig>) => {
    updateWidgetConfig(widgetId, { gaugeConfig: { ...cfg, ...partial } });
  };

  const maxVisibleCh = Math.max(
    channelCount,
    cfg.bitfieldCh + 1,
    ...cfg.cards.map((c) => c.ch + 1),
    8
  );

  const channelOptions: SelectOption[] = [
    ...Array.from({ length: Math.min(MAX_RAW_CHANNELS, maxVisibleCh) }, (_, i) => ({
      value: String(i),
      label: getChannelLabel(i, channelAliases, derivedChannels),
    })),
    ...derivedChannels
      .filter((d) => d.enabled)
      .map((d) => ({
        value: String(MAX_RAW_CHANNELS + d.id),
        label: getChannelLabel(MAX_RAW_CHANNELS + d.id, channelAliases, derivedChannels),
        badge: "V",
      })),
  ];

  const updateCard = (idx: number, partial: Partial<StatGaugeCardConfig>) => {
    const nextCards = cfg.cards.map((c, i) => (i === idx ? { ...c, ...partial } : c));
    updateCfg({ cards: nextCards });
  };

  const addCard = () => {
    const used = new Set(cfg.cards.map((c) => c.ch));
    let nextCh = 0;
    while (used.has(nextCh) && nextCh < MAX_RAW_CHANNELS - 1) nextCh++;
    updateCfg({ cards: [...cfg.cards, { ch: nextCh, digits: 2 }] });
  };

  const removeCard = (idx: number) => {
    updateCfg({ cards: cfg.cards.filter((_, i) => i !== idx) });
    if (editingIdx === idx) setEditingIdx(null);
  };

  const latestValues = telemetryBus.getLatestValues();
  const statusWord = Math.trunc(latestValues[cfg.bitfieldCh] ?? 0) >>> 0;

  return (
    <div className="flex flex-col h-full min-h-0 gap-2 text-xs">
      <div className="flex items-center justify-between gap-2 pb-1.5 border-b border-[var(--border-subtle)] shrink-0">
        <button
          type="button"
          onClick={addCard}
          className="h-6 inline-flex items-center gap-1 px-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[11px] cursor-pointer"
        >
          <Plus className="w-3 h-3" />
          <span>{t(locale, "gauge.addChannel")}</span>
        </button>

        <div className="flex items-center gap-2 shrink-0">
          <div className="flex items-center gap-1.5">
            <span className="text-[11px] text-[var(--text-muted)]">{t(locale, "gauge.bitfield")}</span>
            <Switch
              checked={cfg.bitfieldEnabled}
              onChange={(checked) => updateCfg({ bitfieldEnabled: checked })}
            />
          </div>
          {cfg.bitfieldEnabled && (
            <CustomSelect
              value={String(cfg.bitfieldCh)}
              options={channelOptions}
              onChange={(v) => updateCfg({ bitfieldCh: Number(v) })}
              className="w-[82px]"
              menuWidthClass="w-36"
              align="right"
            />
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto space-y-2 pr-0.5">
        {cfg.cards.length === 0 ? (
          <div className="h-24 flex items-center justify-center text-center text-[var(--text-muted)] px-4">
            {t(locale, "gauge.noCards")}
          </div>
        ) : (
          <div className="grid grid-cols-2 lg:grid-cols-3 gap-2">
            {cfg.cards.map((card, idx) => {
              const series = telemetryBus.getRecentChannelSeries(card.ch, 2.0, 48);
              const val = series.latest;
              const digits = card.digits ?? 2;
              const colorVar = getChannelColorVar(card.ch);
              const label = getChannelLabel(card.ch, channelAliases, derivedChannels);
              const unit = card.ch < MAX_RAW_CHANNELS ? channelUnits[card.ch]?.trim() ?? "" : "";

              const isDanger =
                (card.dangerHigh != null && val >= card.dangerHigh) ||
                (card.dangerLow != null && val <= card.dangerLow);
              const isWarn =
                !isDanger &&
                ((card.warnHigh != null && val >= card.warnHigh) ||
                  (card.warnLow != null && val <= card.warnLow));

              const valueColor = isDanger
                ? "var(--danger)"
                : isWarn
                ? "var(--warning)"
                : "var(--text-primary)";
              const borderColor = isDanger
                ? "var(--danger)"
                : isWarn
                ? "var(--warning)"
                : "var(--border-subtle)";

              return (
                <div
                  key={`${card.ch}-${idx}`}
                  className="rounded-md border bg-[var(--bg-canvas)] p-2 flex flex-col gap-1"
                  style={{ borderColor }}
                >
                  <div className="flex items-center justify-between gap-1">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: `var(${colorVar})` }}
                      />
                      <span className="text-[11px] font-medium truncate text-[var(--text-secondary)]">
                        {label}
                      </span>
                      {unit && (
                        <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                          {unit}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setEditingIdx(editingIdx === idx ? null : idx)}
                        className="p-0.5 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                      >
                        <SlidersHorizontal className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => removeCard(idx)}
                        className="p-0.5 text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  </div>

                  <div
                    className="text-xl font-semibold font-num tracking-tight leading-tight truncate"
                    style={{ color: valueColor }}
                  >
                    {val.toFixed(digits)}
                  </div>

                  <Sparkline values={series.values} colorVar={colorVar} />

                  <div className="flex items-center justify-between text-[10px] font-num text-[var(--text-muted)]">
                    <span>min {series.min.toFixed(digits)}</span>
                    <span>max {series.max.toFixed(digits)}</span>
                  </div>

                  {editingIdx === idx && (
                    <div className="pt-1.5 mt-1 border-t border-[var(--border-subtle)] space-y-1.5 text-[10px]">
                      <div className="flex items-center gap-1">
                        <CustomSelect
                          value={String(card.ch)}
                          options={channelOptions}
                          onChange={(v) => updateCard(idx, { ch: Number(v) })}
                          className="flex-1"
                          menuWidthClass="w-36"
                        />
                        <input
                          type="number"
                          min={0}
                          max={6}
                          value={digits}
                          onChange={(e) =>
                            updateCard(idx, {
                              digits: Math.max(0, Math.min(6, Number(e.target.value) || 0)),
                            })
                          }
                          title="decimals"
                          className="w-11 px-1 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] font-num text-center outline-none"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-1">
                        <input
                          type="number"
                          step="any"
                          placeholder={`${t(locale, "gauge.warn")} ≥`}
                          value={card.warnHigh ?? ""}
                          onChange={(e) =>
                            updateCard(idx, {
                              warnHigh: e.target.value === "" ? null : Number(e.target.value),
                            })
                          }
                          className="px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] font-num outline-none"
                        />
                        <input
                          type="number"
                          step="any"
                          placeholder={`${t(locale, "gauge.danger")} ≥`}
                          value={card.dangerHigh ?? ""}
                          onChange={(e) =>
                            updateCard(idx, {
                              dangerHigh: e.target.value === "" ? null : Number(e.target.value),
                            })
                          }
                          className="px-1.5 py-0.5 rounded border border-[var(--border-subtle)] bg-[var(--bg-card)] font-num outline-none"
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {cfg.bitfieldEnabled && (
          <div className="rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2 space-y-1.5">
            <div className="flex items-center justify-between text-[10px] font-num text-[var(--text-muted)]">
              <span>
                {getChannelLabel(cfg.bitfieldCh, channelAliases, derivedChannels)} · 0x
                {(statusWord & 0xffff).toString(16).toUpperCase().padStart(4, "0")}
              </span>
              <span>{t(locale, "gauge.editBits")}</span>
            </div>
            <div className="grid grid-cols-4 sm:grid-cols-8 gap-1">
              {Array.from({ length: 16 }, (_, bit) => {
                const on = ((statusWord >>> bit) & 1) === 1;
                const bitLabel = cfg.bitLabels[bit] ?? `B${bit}`;
                if (editingBit === bit) {
                  return (
                    <input
                      key={bit}
                      type="text"
                      autoFocus
                      value={bitDraft}
                      onChange={(e) => setBitDraft(e.target.value)}
                      onBlur={() => {
                        const nextLabels = [...cfg.bitLabels];
                        nextLabels[bit] = bitDraft.trim() || `B${bit}`;
                        updateCfg({ bitLabels: nextLabels });
                        setEditingBit(null);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          const nextLabels = [...cfg.bitLabels];
                          nextLabels[bit] = bitDraft.trim() || `B${bit}`;
                          updateCfg({ bitLabels: nextLabels });
                          setEditingBit(null);
                        } else if (e.key === "Escape") {
                          setEditingBit(null);
                        }
                      }}
                      className="px-1 py-1 rounded border border-[var(--accent)] bg-[var(--bg-card)] text-[10px] font-num outline-none text-center"
                    />
                  );
                }
                return (
                  <button
                    key={bit}
                    type="button"
                    onDoubleClick={() => {
                      setEditingBit(bit);
                      setBitDraft(bitLabel);
                    }}
                    title={`bit ${bit} = ${on ? 1 : 0} (double-click to rename)`}
                    className="flex items-center gap-1 px-1.5 py-1 rounded border text-[10px] font-num truncate cursor-pointer transition"
                    style={{
                      borderColor: on ? "var(--success)" : "var(--border-subtle)",
                      backgroundColor: on ? "var(--success-soft)" : "var(--bg-card)",
                      color: on ? "var(--success)" : "var(--text-muted)",
                    }}
                  >
                    <span
                      className="w-1.5 h-1.5 rounded-full shrink-0"
                      style={{
                        backgroundColor: on ? "var(--success)" : "var(--border-strong)",
                      }}
                    />
                    <span className="truncate">{bitLabel}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
