import React from 'react';
import { AlertCircle, Check, Lock } from 'lucide-react';
import Stepper, { Step } from '../reactbits/Stepper/Stepper';
import {
  PIPELINE_STEPS,
  type PipelineStepId,
  type StepBadgeStatus,
  type StepGateResult,
} from '../../store/projectTypes';
import { StageNextButton } from './StageNextButton';

interface PipelineStepperBarProps {
  activeStep: PipelineStepId;
  gates: Record<PipelineStepId, StepGateResult>;
  inPlaytest: boolean;
  onSelectStep: (step: PipelineStepId) => void;
  onBlockedStepClick: (reason: string) => void;
}

const BADGE_META: Record<StepBadgeStatus, { label: string; cls: string }> = {
  empty: { label: 'Chưa làm', cls: 'bg-slate-800 text-slate-400 border-slate-700' },
  in_progress: { label: 'Đang làm', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/40' },
  valid: { label: 'Hợp lệ', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40' },
  error: { label: 'Có lỗi', cls: 'bg-red-500/15 text-red-300 border-red-500/50' },
  locked: { label: 'Đã khóa', cls: 'bg-slate-900 text-slate-500 border-slate-800' },
};

/**
 * 5-stage pipeline navigation bar wrapping React Bits Stepper with stage gating and guidance.
 */
export const PipelineStepperBar: React.FC<PipelineStepperBarProps> = ({
  activeStep,
  gates,
  inPlaytest,
  onSelectStep,
  onBlockedStepClick,
}) => {
  const activeIdx = Math.max(
    0,
    PIPELINE_STEPS.findIndex((s) => s.id === activeStep)
  );
  const currentStepMeta = PIPELINE_STEPS[activeIdx];
  const nextStepMeta = activeIdx < PIPELINE_STEPS.length - 1 ? PIPELINE_STEPS[activeIdx + 1] : null;
  const nextGate = nextStepMeta ? gates[nextStepMeta.id] : null;
  const activeGate = gates[currentStepMeta.id];

  return (
    <div className="shrink-0 bg-[#101318] border-b border-slate-800/90 px-4 py-1.5 flex items-center justify-between gap-4">
      <div className="flex-1 min-w-0">
        <Stepper
          step={activeIdx + 1}
          orientation="horizontal"
          transition="none"
          frame={false}
          showFooter={false}
          theme="dark"
          accentColor="#10b981"
          width="100%"
          className="!p-0"
          stepContainerClassName="!p-0"
          contentClassName="!hidden"
          style={{ '--stepper-inset': '0px' } as React.CSSProperties}
          renderStepIndicator={({ step }) => {
            const meta = PIPELINE_STEPS[step - 1];
            const gate = gates[meta.id];
            const isCurrent = meta.id === activeStep;
            const badge = BADGE_META[gate.badge];
            return (
              <button
                type="button"
                disabled={inPlaytest}
                title={gate.unlocked ? meta.guide : gate.reason ?? 'Bước đang bị khóa'}
                onClick={() => {
                  if (!gate.unlocked) {
                    onBlockedStepClick(gate.reason ?? 'Bước trước chưa hợp lệ.');
                    return;
                  }
                  onSelectStep(meta.id);
                }}
                className={`group flex items-center gap-1.5 px-2.5 py-1 rounded border text-xs transition-colors whitespace-nowrap ${
                  !gate.unlocked
                    ? 'bg-[#0d1015] border-slate-800/80 text-slate-500 cursor-not-allowed opacity-70'
                    : isCurrent
                      ? 'bg-emerald-500/15 border-emerald-500/60 text-emerald-200 font-semibold'
                      : 'bg-[#151922] border-slate-800 text-slate-300 hover:border-slate-700 hover:text-white'
                }`}
              >
                <span
                  className={`inline-flex items-center justify-center w-4 h-4 rounded-full text-[10px] font-mono-tabular ${
                    !gate.unlocked
                      ? 'bg-slate-800 text-slate-500'
                      : gate.badge === 'valid'
                        ? 'bg-emerald-500 text-slate-950'
                        : gate.badge === 'error'
                          ? 'bg-red-500 text-white'
                          : isCurrent
                            ? 'bg-emerald-400 text-slate-950'
                            : 'bg-slate-800 text-slate-300'
                  }`}
                >
                  {!gate.unlocked ? (
                    <Lock className="w-2.5 h-2.5" />
                  ) : gate.badge === 'valid' ? (
                    <Check className="w-2.5 h-2.5" />
                  ) : gate.badge === 'error' ? (
                    <AlertCircle className="w-2.5 h-2.5" />
                  ) : (
                    meta.order
                  )}
                </span>
                <span>{meta.shortLabel}</span>
                <span className={`text-[10px] px-1.5 py-0.2 rounded border ${badge.cls}`}>
                  {badge.label}
                </span>
              </button>
            );
          }}
        >
          {PIPELINE_STEPS.map((step) => (
            <Step key={step.id} />
          ))}
        </Stepper>
      </div>

      {/* 1-line guidance + single primary Next Step CTA */}
      <div className="flex items-center gap-3 shrink-0">
        <span className="hidden xl:inline text-[11px] text-slate-400 max-w-[340px] truncate">
          {!activeGate.unlocked && activeGate.reason ? activeGate.reason : currentStepMeta.guide}
        </span>

        {nextStepMeta && (
          <StageNextButton
            label={`Bước tiếp: ${nextStepMeta.shortLabel}`}
            disabled={inPlaytest || !nextGate?.unlocked}
            disabledReason={nextGate?.reason}
            paused={inPlaytest}
            onClick={() => {
              if (nextGate?.unlocked) onSelectStep(nextStepMeta.id);
              else if (nextGate?.reason) onBlockedStepClick(nextGate.reason);
            }}
          />
        )}
      </div>
    </div>
  );
};
