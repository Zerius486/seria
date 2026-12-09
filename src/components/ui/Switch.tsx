interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel?: string;
}

export function Switch({ checked, onChange, ariaLabel }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      onClick={() => onChange(!checked)}
      className="relative inline-flex h-[18px] w-8 shrink-0 items-center rounded-full border transition-colors duration-150 cursor-pointer"
      style={{
        backgroundColor: checked ? "var(--accent)" : "var(--bg-canvas)",
        borderColor: checked ? "var(--accent)" : "var(--border-strong)",
      }}
    >
      <span
        className="inline-block h-3 w-3 rounded-full shadow-sm transition-transform duration-150"
        style={{
          transform: checked ? "translateX(16px)" : "translateX(2px)",
          backgroundColor: checked ? "var(--accent-fg)" : "var(--text-muted)",
        }}
      />
    </button>
  );
}
