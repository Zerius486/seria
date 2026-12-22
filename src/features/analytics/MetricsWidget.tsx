import { Camera, RotateCcw, Trash2 } from "lucide-react";
import { CustomSelect, type SelectOption } from "../../components/ui/CustomSelect";
import { getChannelLabel, MAX_RAW_CHANNELS } from "../../lib/telemetryBus";
import { useAppStore } from "../../stores/useAppStore";

export function MetricsWidget() {
  const metrics = useAppStore((s) => s.metrics);
  const snapshots = useAppStore((s) => s.snapshots);
  const recordSnapshot = useAppStore((s) => s.recordSnapshot);
  const clearSnapshots = useAppStore((s) => s.clearSnapshots);
  const resetMetricsStats = useAppStore((s) => s.resetMetricsStats);
  const channelCount = useAppStore((s) => s.channelCount);
  const channelAliases = useAppStore((s) => s.channelAliases);
  const derivedChannels = useAppStore((s) => s.derivedChannels);
  const refCh = useAppStore((s) => s.metricsRefChannel);
  const actCh = useAppStore((s) => s.metricsActualChannel);
  const setMetricsBinding = useAppStore((s) => s.setMetricsBinding);

  const channelOptions: SelectOption[] = [
    ...Array.from({ length: channelCount }, (_, i) => ({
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

  const osColor =
    metrics.overshootPct === null
      ? "var(--text-primary)"
      : metrics.overshootPct <= 5
      ? "var(--success)"
      : metrics.overshootPct <= 15
      ? "var(--warning)"
      : "var(--danger)";

  const cards = [
    {
      label: "超调量 %OS",
      value:
        metrics.overshootPct !== null
          ? `${metrics.overshootPct.toFixed(1)}%`
          : "--",
      color: osColor,
    },
    {
      label: "调节时间 ts (±2%)",
      value:
        metrics.settlingTimeMs !== null
          ? `${Math.round(metrics.settlingTimeMs)} ms`
          : "--",
      color: "var(--text-primary)",
    },
    {
      label: "RMSE 均方根误差",
      value: `${metrics.rmse.toFixed(2)}`,
      color: "var(--text-primary)",
    },
    {
      label: "MAE / Max |e|",
      value: `${metrics.mae.toFixed(2)} / ${metrics.maxAbsErr.toFixed(1)}`,
      color: "var(--text-primary)",
    },
    {
      label: "上升时间 tr / ess",
      value: `${
        metrics.riseTimeMs !== null ? `${Math.round(metrics.riseTimeMs)}ms` : "--"
      } · ${
        metrics.steadyStateErr !== null
          ? `${metrics.steadyStateErr.toFixed(2)}`
          : "--"
      }`,
      color: "var(--text-primary)",
    },
    {
      label: "IAE / ITAE 积分",
      value: `${metrics.iae.toFixed(2)} / ${metrics.itae.toFixed(2)}`,
      color: "var(--text-primary)",
    },
  ];

  return (
    <div className="flex flex-col h-full min-h-0 gap-2.5">
      <div className="flex items-center gap-1.5 pb-2 border-b border-[var(--border-subtle)] text-xs shrink-0">
        <span className="text-[11px] text-[var(--text-muted)] shrink-0">Ref</span>
        <CustomSelect
          value={String(refCh)}
          options={channelOptions}
          onChange={(v) => void setMetricsBinding(Number(v), actCh)}
          className="flex-1 min-w-0"
          menuWidthClass="w-32"
        />
        <span className="text-[11px] text-[var(--text-muted)] shrink-0">
          Actual
        </span>
        <CustomSelect
          value={String(actCh)}
          options={channelOptions}
          onChange={(v) => void setMetricsBinding(refCh, Number(v))}
          className="flex-1 min-w-0"
          menuWidthClass="w-32"
          align="right"
        />
        <button
          type="button"
          onClick={() => void resetMetricsStats()}
          title="重置当前误差与阶跃统计窗口"
          className="h-7 w-7 flex items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition shrink-0"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="grid grid-cols-2 gap-2 shrink-0">
        {cards.map((c) => (
          <div
            key={c.label}
            className="px-2.5 py-2 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)]/65 hover:border-[var(--border-strong)] transition"
          >
            <div className="text-[11px] text-[var(--text-muted)] truncate">
              {c.label}
            </div>
            <div
              className="text-[15px] leading-tight font-semibold font-num mt-1 truncate"
              style={{ color: c.color }}
            >
              {c.value}
            </div>
          </div>
        ))}
      </div>

      <div className="flex items-center justify-between shrink-0">
        <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
          调参快照对比
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={recordSnapshot}
            className="h-6 inline-flex items-center gap-1 px-2 rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-[11px] font-medium cursor-pointer transition"
          >
            <Camera className="w-3 h-3 text-[var(--text-secondary)]" />
            <span>记录快照</span>
          </button>
          {snapshots.length > 0 && (
            <button
              type="button"
              onClick={clearSnapshots}
              title="清空快照"
              className="h-6 w-6 flex items-center justify-center rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer transition"
            >
              <Trash2 className="w-3 h-3" />
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)]">
        <table className="w-full text-left border-collapse text-[11px] font-num">
          <thead className="sticky top-0 bg-[var(--bg-sidebar)] border-b border-[var(--border-subtle)] text-[var(--text-muted)]">
            <tr>
              <th className="py-1.5 px-2 font-medium"># 通道绑定</th>
              <th className="py-1.5 px-1.5 font-medium">%OS</th>
              <th className="py-1.5 px-1.5 font-medium">ts</th>
              <th className="py-1.5 px-1.5 font-medium">RMSE</th>
            </tr>
          </thead>
          <tbody>
            {snapshots.length === 0 ? (
              <tr>
                <td
                  colSpan={4}
                  className="py-4 px-2 text-center text-[var(--text-muted)]"
                >
                  运行后点击“记录快照”横向对比超调与误差
                </td>
              </tr>
            ) : (
              snapshots.map((s, idx) => (
                <tr
                  key={s.id}
                  className="border-b border-[var(--border-subtle)]/60 last:border-b-0 hover:bg-[var(--bg-elevated)]/60 transition"
                >
                  <td
                    className="py-1.5 px-2 max-w-[130px] truncate"
                    title={s.label}
                  >
                    <span className="text-[var(--text-muted)] mr-1">
                      #{snapshots.length - idx}
                    </span>
                    <span className="text-[var(--text-primary)]">{s.label}</span>
                  </td>
                  <td className="py-1.5 px-1.5">{s.overshoot}</td>
                  <td className="py-1.5 px-1.5">{s.settling}</td>
                  <td className="py-1.5 px-1.5 font-medium text-[var(--text-primary)]">
                    {s.rmse}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
