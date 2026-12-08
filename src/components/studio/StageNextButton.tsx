import React from 'react';
import { ArrowRight } from 'lucide-react';
import StarBorder from '../reactbits/StarBorder/StarBorder';

interface StageNextButtonProps {
  label: string;
  disabled?: boolean;
  disabledReason?: string | null;
  paused?: boolean;
  onClick: () => void;
}

/**
 * Project wrapper around React Bits StarBorder for the single primary "Bước tiếp theo" CTA.
 */
export const StageNextButton: React.FC<StageNextButtonProps> = ({
  label,
  disabled = false,
  disabledReason,
  paused = false,
  onClick,
}) => {
  if (disabled) {
    return (
      <button
        type="button"
        disabled
        title={disabledReason ?? undefined}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-[#181c26] border border-slate-800 text-xs font-semibold text-slate-500 cursor-not-allowed whitespace-nowrap shrink-0"
      >
        <span>{label}</span>
        <ArrowRight className="w-3.5 h-3.5" />
      </button>
    );
  }

  return (
    <StarBorder
      as="button"
      type="button"
      onClick={onClick}
      color="#22d394"
      trailColor="#10b981"
      backgroundColor="#10b981"
      textColor="#03150e"
      borderColor="rgba(52, 211, 153, 0.55)"
      radius={6}
      duration={paused ? 9999 : 3.2}
      hover={paused ? 'none' : 'lap'}
      stars={1}
      glow={paused ? 0 : 0.45}
      className="!px-3.5 !py-1.5 !text-xs !font-semibold whitespace-nowrap shrink-0"
    >
      <span>{label}</span>
      <ArrowRight className="w-3.5 h-3.5" />
    </StarBorder>
  );
};
