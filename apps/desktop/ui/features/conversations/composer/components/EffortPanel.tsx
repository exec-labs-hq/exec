import { Icon } from '@astryxdesign/core/Icon';
import type { CSSProperties, Ref } from 'react';

import { ChevronRightGlyph } from '../../../../components/icons/index.js';
import type { HarnessModelEffort } from '../../../../../../../packages/core/src/harness-host/protocol.js';
import { modelEffortLabel } from '../model/model-effort.js';
import { EffortMeter } from './EffortMeter.js';

export interface EffortPanelProps {
  efforts: readonly HarnessModelEffort[];
  effort: string | null;
  onEffortChange: (effort: string) => void;
  modelName: string;
  /** Clicking the model's name goes on to the list of models. */
  onOpenModels?: () => void;
  ariaLabel?: string;
  panelRef?: Ref<HTMLDivElement>;
  style?: CSSProperties;
  /** Where the panel sits. The prompt box floats it over its trigger; the call pill places it in its own window. */
  className?: string;
}

/**
 * The effort popover's own content: the model's name and effort, and the meter. Where it is drawn
 * is the caller's: the prompt box floats it over its trigger, and the call pill, which has a window
 * of its own, draws this same panel there, so the two cannot drift apart.
 */
export function EffortPanel({
  efforts, effort, onEffortChange, modelName, onOpenModels, ariaLabel, panelRef, style, className = '',
}: EffortPanelProps): React.JSX.Element | null {
  if (efforts.length === 0) return null;
  const activeIndex = Math.max(0, efforts.findIndex((r) => r.id === effort));
  const currentRung = efforts[activeIndex] ?? efforts[0];
  const count = efforts.length;
  const label = currentRung ? modelEffortLabel(currentRung.id) : 'Effort';
  const isUltra = count > 1 && activeIndex === count - 1;
  const selectStepByIndex = (index: number): void => {
    const target = efforts[Math.max(0, Math.min(count - 1, index))];
    if (target && target.id !== effort) onEffortChange(target.id);
  };
  const heading = (
    <div className="flex min-w-0 items-center gap-1.5 truncate">
      <span className="truncate font-semibold text-foreground">{modelName}</span>
      <span
        key={currentRung?.id ?? label}
        className={
          'effort-label-in truncate '
          + (isUltra ? 'font-medium text-primary' : 'text-muted-foreground')
        }
      >
        {label}
      </span>
    </div>
  );
  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label={ariaLabel ?? 'Reasoning effort'}
      style={style}
      className={`w-[248px] overflow-y-auto rounded-card border border-border-strong bg-card p-3 shadow-floating outline-none select-none ${className}`}
    >
      {/* Popover Header: with another model to choose, clicking it switches to the Model Selector. */}
      {onOpenModels === undefined ? (
        <div className="px-1.5 py-1 type-caption">{heading}</div>
      ) : (
        <button
          type="button"
          onClick={onOpenModels}
          className="group flex w-full items-center justify-between rounded-compact-control px-1.5 py-1 text-left type-caption outline-none transition-colors duration-(--duration-fast) interactive-surface "
          title="Choose model"
        >
          {heading}
          <span className="shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5">
            <Icon icon={ChevronRightGlyph} size="xsm" color="inherit" />
          </span>
        </button>
      )}

      {/* Ascending bar meter: raising the effort reads as a level rising. */}
      <div className="mt-2.5 px-1.5">
        <EffortMeter
          efforts={efforts}
          activeIndex={activeIndex}
          onSelect={selectStepByIndex}
          label={ariaLabel ?? `Reasoning effort for ${modelName}`}
        />
      </div>
    </div>
  );
}
