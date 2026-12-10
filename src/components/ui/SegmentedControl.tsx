import type { ReactNode } from "react";

interface SegmentedControlOption {
  id: string;
  label: ReactNode;
  disabled?: boolean;
  title?: string;
}

interface SegmentedControlProps {
  options: SegmentedControlOption[];
  value: string;
  onChange: (id: string) => void;
  className?: string;
  itemClassName?: string;
}

export default function SegmentedControl({
  options,
  value,
  onChange,
  className = "",
  itemClassName = "",
}: SegmentedControlProps) {
  const activeIndex = Math.max(
    0,
    options.findIndex((option) => option.id === value),
  );
  const gapPx = 2;
  const insetPx = 2;
  const optionCount = Math.max(1, options.length);

  return (
    <div
      className={`relative grid gap-0.5 rounded-full bg-[rgba(39,41,42,0.6)] p-0.5 ${className}`.trim()}
      style={{ gridTemplateColumns: `repeat(${optionCount}, minmax(0, 1fr))` }}
    >
      <div
        className="pointer-events-none absolute bottom-0.5 left-0.5 top-0.5 rounded-full bg-[#3c4043] transition-transform duration-300 ease-[cubic-bezier(0.2,0,0,1)]"
        style={{
          width: `calc((100% - ${insetPx * 2}px - ${(optionCount - 1) * gapPx}px) / ${optionCount})`,
          transform: `translateX(calc(${activeIndex * 100}% + ${activeIndex * gapPx}px))`,
        }}
      />

      {options.map((option) => {
        const selected = option.id === value;

        return (
          <button
            key={option.id}
            type="button"
            disabled={option.disabled}
            title={option.title}
            aria-pressed={selected}
            onClick={() => onChange(option.id)}
            className={`relative z-10 flex h-7 items-center justify-center gap-1.5 rounded-full border-none bg-transparent px-3 text-[12.5px] font-medium transition-colors duration-150 ${
              selected
                ? "text-[#f1f3f4]"
                : option.disabled
                  ? "cursor-default text-[rgba(218,220,224,0.3)]"
                  : "cursor-pointer text-[#bdc1c6] hover:bg-[rgba(218,220,224,0.05)] hover:text-[#f1f3f4]"
            } ${itemClassName}`.trim()}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
