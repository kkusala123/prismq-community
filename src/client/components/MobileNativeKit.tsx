import React from 'react';
import { Plus } from 'lucide-react';

export interface MobileSegmentItem<T extends string = string> {
  key: T;
  label: string;
}

export function KsbMobileSegmented<T extends string>({
  items,
  selectedKey,
  onSelect,
  className = '',
}: {
  items: MobileSegmentItem<T>[];
  selectedKey: T;
  onSelect: (key: T) => void;
  className?: string;
}) {
  return (
    <div
      className={`grid w-full max-w-full min-w-0 gap-0.5 overflow-hidden rounded-[12px] bg-[#E5E5EA]/75 p-[3px] dark:bg-[#1C1C1E] ${className}`}
      style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}
    >
      {items.map((item) => {
        const selected = item.key === selectedKey;
        return (
          <button
            key={item.key}
            type="button"
            onClick={() => onSelect(item.key)}
            className={`min-w-0 truncate rounded-[9px] px-1.5 py-2 text-[13px] transition ${
              selected
                ? 'bg-white font-semibold text-[#1C1C1E] shadow-[0_1px_2px_rgba(0,0,0,0.06)] dark:bg-[#2C2C2E] dark:text-white'
                : 'font-medium text-[#636366] dark:text-[#AEAEB2]'
            }`}
          >
            {item.label}
          </button>
        );
      })}
    </div>
  );
}

export const KsbMobileCard: React.FC<{
  children: React.ReactNode;
  className?: string;
  onClick?: () => void;
}> = ({ children, className = '', onClick }) => (
  <div
    onClick={onClick}
    className={`w-full max-w-full min-w-0 overflow-hidden rounded-[20px] bg-white p-[18px] dark:bg-[#1C1C1E] ${
      onClick ? 'cursor-pointer active:opacity-90' : ''
    } ${className}`}
  >
    {children}
  </div>
);

export type MobilePillTone =
  | 'brand'
  | 'brandSolid'
  | 'neutral'
  | 'success'
  | 'danger'
  | 'warning'
  | 'ai';

const PILL_TONES: Record<MobilePillTone, string> = {
  brand: 'bg-[#EAF3FF] text-[#0062CC] dark:bg-[#0A2540] dark:text-[#64B5FF]',
  brandSolid: 'bg-[#007AFF] text-white dark:bg-[#0A84FF]',
  neutral: 'bg-[#F2F2F7] text-[#636366] dark:bg-[#2C2C2E] dark:text-[#AEAEB2]',
  success: 'bg-[#EAF9EE] text-[#34C759] dark:bg-[#0D2E18] dark:text-[#30D158]',
  danger: 'bg-[#FFECEB] text-[#FF3B30] dark:bg-[#3A1210] dark:text-[#FF453A]',
  warning: 'bg-[#FFF4E5] text-[#FF9500] dark:bg-[#382406] dark:text-[#FF9F0A]',
  ai: 'bg-[#EFEEFC] text-[#5856D6] dark:bg-[#1E1D44] dark:text-[#5E5CE6]',
};

export const KsbMobilePill: React.FC<{
  children: React.ReactNode;
  tone?: MobilePillTone;
  className?: string;
}> = ({ children, tone = 'brand', className = '' }) => (
  <span
    className={`inline-flex max-w-full shrink-0 items-center truncate rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${PILL_TONES[tone]} ${className}`}
  >
    {children}
  </span>
);

export const KsbMobilePrimaryButton: React.FC<
  React.ButtonHTMLAttributes<HTMLButtonElement>
> = ({ className = '', children, ...rest }) => (
  <button
    type="button"
    className={`inline-flex h-[46px] min-w-0 max-w-full items-center justify-center gap-1.5 overflow-hidden text-ellipsis whitespace-nowrap rounded-[14px] bg-[#007AFF] px-3.5 text-[14px] font-semibold text-white transition active:opacity-85 disabled:opacity-40 dark:bg-[#0A84FF] ${className}`}
    {...rest}
  >
    {children}
  </button>
);

export const KsbMobileSecondaryButton: React.FC<
  React.ButtonHTMLAttributes<HTMLButtonElement>
> = ({ className = '', children, ...rest }) => (
  <button
    type="button"
    className={`inline-flex h-[44px] min-w-0 max-w-full items-center justify-center gap-1.5 overflow-hidden text-ellipsis whitespace-nowrap rounded-[14px] bg-[#F2F2F7] px-3 text-[13px] font-semibold text-[#007AFF] transition active:opacity-80 disabled:opacity-40 dark:bg-[#2C2C2E] dark:text-[#0A84FF] ${className}`}
    {...rest}
  >
    {children}
  </button>
);

export const KsbMobileFab: React.FC<{
  onClick: () => void;
  ariaLabel: string;
}> = ({ onClick, ariaLabel }) => (
  <button
    type="button"
    onClick={onClick}
    aria-label={ariaLabel}
    className="fixed right-5 bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] z-20 flex h-14 w-14 items-center justify-center rounded-full bg-[#007AFF] text-white shadow-[0_6px_20px_rgba(0,122,255,0.35)] transition active:scale-95 dark:bg-[#0A84FF] md:hidden"
  >
    <Plus className="h-6 w-6" />
  </button>
);

export const KsbMobileSkeletonCard: React.FC<{
  heightClass?: string;
  className?: string;
}> = ({ heightClass = 'h-[172px]', className = '' }) => (
  <div
    aria-hidden="true"
    className={`w-full max-w-full min-w-0 overflow-hidden rounded-[20px] bg-white p-[18px] dark:bg-[#1C1C1E] ${heightClass} ${className}`}
  >
    <div className="flex h-full flex-col justify-between">
      <div className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="h-5 w-16 animate-pulse rounded-full bg-[#F2F2F7] dark:bg-[#2C2C2E]" />
          <div className="h-4 w-12 animate-pulse rounded-full bg-[#F2F2F7] dark:bg-[#2C2C2E]" />
        </div>
        <div className="h-5 w-3/4 animate-pulse rounded-lg bg-[#F2F2F7] dark:bg-[#2C2C2E]" />
        <div className="h-3.5 w-1/2 animate-pulse rounded-lg bg-[#F2F2F7] dark:bg-[#2C2C2E]" />
      </div>
      <div className="flex items-center gap-2 pt-2">
        <div className="h-9 flex-1 animate-pulse rounded-[12px] bg-[#F2F2F7] dark:bg-[#2C2C2E]" />
        <div className="h-9 flex-1 animate-pulse rounded-[12px] bg-[#F2F2F7] dark:bg-[#2C2C2E]" />
      </div>
    </div>
  </div>
);
