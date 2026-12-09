import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";

export interface SelectOption {
  value: string;
  label: string;
  description?: string;
  badge?: string;
}

interface CustomSelectProps {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  disabled?: boolean;
  className?: string;
  menuWidthClass?: string;
  align?: "left" | "right";
}

export function CustomSelect({
  value,
  options,
  onChange,
  disabled = false,
  className = "",
  menuWidthClass = "w-64",
  align = "left",
}: CustomSelectProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const selected = options.find((o) => o.value === value) ?? options[0];

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`relative ${className}`}>
      <button
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        className="w-full h-7 flex items-center justify-between gap-2 px-2.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-xs font-num text-[var(--text-primary)] transition disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
      >
        <span className="truncate">{selected?.label ?? value}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-[var(--text-muted)] shrink-0 transition-transform duration-150 ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && !disabled && (
        <div
          className={`absolute ${
            align === "right" ? "right-0" : "left-0"
          } mt-1.5 ${menuWidthClass} rounded-lg border border-[var(--border-strong)] bg-[var(--bg-card)] shadow-[var(--shadow-popover)] p-1 z-50 space-y-0.5 max-h-64 overflow-y-auto`}
        >
          {options.map((opt) => {
            const active = opt.value === value;
            return (
              <button
                key={opt.value}
                type="button"
                onClick={() => {
                  onChange(opt.value);
                  setOpen(false);
                }}
                className={`w-full flex items-start justify-between gap-2 px-2.5 py-1.5 rounded-md text-left transition cursor-pointer ${
                  active
                    ? "bg-[var(--bg-elevated)] text-[var(--text-primary)]"
                    : "hover:bg-[var(--bg-elevated)]/70 text-[var(--text-secondary)]"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-num font-medium truncate text-[var(--text-primary)]">
                      {opt.label}
                    </span>
                    {opt.badge && (
                      <span className="px-1 py-0.2 rounded text-[10px] font-num uppercase border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)]">
                        {opt.badge}
                      </span>
                    )}
                  </div>
                  {opt.description && (
                    <div className="text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                      {opt.description}
                    </div>
                  )}
                </div>
                {active && (
                  <Check className="w-3.5 h-3.5 text-[var(--text-primary)] shrink-0 mt-0.5" />
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
