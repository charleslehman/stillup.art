import { FILTER_RANGES, type FilterRange } from '../types';

interface TimeFilterProps {
  value: FilterRange;
  onChange: (range: FilterRange) => void;
  spotCount: number;
}

export function TimeFilter({ value, onChange, spotCount }: TimeFilterProps) {
  return (
    <div
      className="inline-flex items-stretch bg-[#FAF9F6] border border-[#E2E2DF] rounded-[2px] shadow-[0_1px_2px_rgba(0,0,0,0.04)]"
      role="group"
      aria-label="Filter pieces by when they were logged"
    >
      <div className="inline-flex divide-x divide-[#E2E2DF]">
        {FILTER_RANGES.map((range) => {
          const isActive = range === value;
          return (
            <button
              key={range}
              type="button"
              onClick={() => onChange(range)}
              aria-pressed={isActive}
              className={`h-11 sm:h-9 min-w-[44px] px-2.5 sm:px-3 font-mono text-[12px] leading-none tracking-[0.06em] transition-colors cursor-pointer ${
                isActive
                  ? 'bg-[#111111] text-[#FAF9F6]'
                  : 'bg-[#FAF9F6] text-[#666666] hover:text-[#111111]'
              }`}
            >
              {range}
            </button>
          );
        })}
      </div>

      <div className="flex items-center px-2.5 sm:px-3 border-l border-[#E2E2DF] font-mono text-[12px] leading-none tracking-[0.04em] text-[#666666] tabular-nums select-none">
        <span>{spotCount}</span>
        <span className="ml-1 hidden sm:inline">
          {spotCount === 1 ? 'PIECE' : 'PIECES'}
        </span>
      </div>
    </div>
  );
}
