import React from 'react';

export interface SegmentedControlOption<T extends string> {
  value: T;
  label: string;
}

export interface SegmentedControlProps<T extends string> {
  options: Array<SegmentedControlOption<T>>;
  value: T;
  onChange: (v: T) => void;
  ariaLabel: string;
  size?: 'sm' | 'md';
  className?: string;
}

export function SegmentedControl<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  size = 'md',
  className = '',
}: SegmentedControlProps<T>): React.ReactElement {
  const count = Math.max(1, options.length);
  const rawIdx = options.findIndex((opt) => opt.value === value);
  const activeIdx = rawIdx >= 0 ? rawIdx : 0;

  const sizeClasses =
    size === 'sm' ? 'min-h-[32px] px-2.5 text-[12.5px]' : 'min-h-[36px] px-3 text-[13.5px]';

  return (
    <div
      role="group"
      aria-label={ariaLabel}
      style={{ gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))` }}
      className={`relative grid items-center rounded-[10px] bg-[var(--bg-subtle)] p-[3px] select-none ${className}`}
    >
      <span
        aria-hidden="true"
        style={{
          width: `calc((100% - 6px) / ${count})`,
          transform: `translate3d(calc(${activeIdx} * 100%), 0, 0)`,
        }}
        className="pointer-events-none absolute inset-y-[3px] left-[3px] rounded-[8px] bg-[var(--bg-elevated)] shadow-card transition-transform duration-[240ms] ease-[var(--ease-ios)]"
      />
      {options.map((option) => {
        const isActive = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={isActive}
            onClick={() => {
              if (!isActive) onChange(option.value);
            }}
            className={`relative z-10 flex items-center justify-center rounded-[8px] font-medium truncate transition-colors duration-150 ${sizeClasses} ${
              isActive
                ? 'text-[var(--text)]'
                : 'text-[var(--text-secondary)] hover:text-[var(--text)]'
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
